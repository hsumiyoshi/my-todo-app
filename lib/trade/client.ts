import { boardFrom, dealsFrom, equityFrom, notesFrom, parseCsv, reviewsFrom, summaryFrom, tradesFrom, weekReviews } from "./model";

/**
 * 二人三脚のサーバーを読む(#892)。アプリのサーバーが、人間がページを開くたびに読み、人間の画面にだけ渡す。
 * - 鍵は「見る鍵」(DUO_VIEW_KEY。読むだけ)。値は人間が設定に入れる。画面にもデータベースにも出さない
 * - 読んだ物はデータベースに残さない。同じ物を続けて読まないよう、この計算機の上に少しだけ持つ(TTL。#1100)
 *   ページを1回開くと5回読む(口座・推移・約定・見解・会議)。上限が1分に6回なので、ゆっくり変わる物は長めに持つ
 *   (口座 30秒・約定 2分・推移と見解と会議 5分・盤面 2分)。前は口座のほかを60秒にしていて、1〜2分の内に開き直すと上限に当たった
 * - サーバーは1台で小さいので、全部の道を合わせて1分に6回までにする(事業AI の勧め。#894)
 * - 遅い時は諦める(口座の様子は30秒、ほかは20秒。#1176)
 * - 二人三脚のサーバーは、使わない間は休んでいて、起きるまで10〜40秒かかる(#1176。12/7 に鍵なしで測った。
 *   休んでいた時は11秒と38秒、起きた後は0.2〜0.6秒)。前は10秒で諦めていたので、開いた時に売買の記録と相場の様子が
 *   「10秒で答えませんでした」になった。休んでいた事が分かる失敗(起きる途中の 503・時間切れ)には waking を付け、
 *   画面が少し待って1回だけ読み直す
 */

export const DEFAULT_BASE = "https://my-trade-little-overbrook-3439.fly.dev";
/** 全部の道を合わせて、1分に読む回数の上限 */
export const LIMIT_PER_MIN = 6;

/** 道ごとに持っておく長さ(ミリ秒。#1100) */
export const TTL = {
  /** 口座の様子・持っている物(動きが速い) */
  state: 30_000,
  /** 約定(売買の記録)。売買が閉じると増える */
  deals: 120_000,
  /** 有効証拠金の推移。1時間ごとの点なので、5分は古くならない */
  equity: 300_000,
  /** AI の見解・週のまとめ。書かれるのは売買の後と週の終わり */
  reviews: 300_000,
  /** 会議の情報。1日に数回 */
  notes: 300_000,
  board: 120_000,
} as const;

export class TradeError extends Error {
  constructor(
    public status: number,
    message: string,
    /** 上限の時に、読み直せるまでの秒数(#1100。画面が、この後に自動で読み直す) */
    public retryAfter?: number,
    /** 休んでいたサーバーが起きる途中だった見込み(#1176。画面が、少し待って1回だけ読み直す) */
    public waking = false
  ) {
    super(message);
  }
}

/** 読む先と鍵。鍵が無ければ null(ページは「まだつないでいない」と出す)。https だけ(試しの 127.0.0.1 は除く) */
export function tradeConfig(env: Record<string, string | undefined> = process.env): { base: string; key: string } | null {
  const key = env.DUO_VIEW_KEY?.trim();
  if (!key) return null;
  const base = (env.DUO_BASE_URL?.trim() || DEFAULT_BASE).replace(/\/+$/, "");
  try {
    const u = new URL(base);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && ["127.0.0.1", "localhost"].includes(u.hostname))) return null;
  } catch {
    return null;
  }
  return { base, key };
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
let fetcher: Fetcher = (url, init) => fetch(url, init);
/** テストで、外へ読みに行く所を差し替える */
export function setTradeFetch(f: Fetcher | null) {
  fetcher = f ?? ((url, init) => fetch(url, init));
}

type Hit = { at: number; text: string };
const cache = new Map<string, Hit>();
/** 1分の間に外へ読みに行った時刻 */
let calls: number[] = [];
/** 鍵が合わなかった時刻(続けて打ち直さない。サーバーの決まり) */
let deniedAt = 0;

export function resetTradeCache() {
  cache.clear();
  calls = [];
  deniedAt = 0;
}

/** 1つの道を読む。持っている物が新しければ、それを返す。上限を越える時は、古い物があれば古い物を返す */
async function read(path: string, ttlMs: number, timeoutMs: number, now = Date.now()): Promise<{ text: string; at: number; stale: boolean }> {
  const cfg = tradeConfig();
  if (!cfg) throw new TradeError(503, "まだつないでいません(見る鍵が設定に入っていません)");
  const hit = cache.get(path);
  if (hit && now - hit.at < ttlMs) return { text: hit.text, at: hit.at, stale: false };
  if (now - deniedAt < 60_000) throw new TradeError(502, "見る鍵が合いませんでした。設定の鍵を確かめてください(1分たつまで読み直しません)");
  calls = calls.filter((t) => now - t < 60_000);
  if (calls.length >= LIMIT_PER_MIN) {
    if (hit) return { text: hit.text, at: hit.at, stale: true };
    // いちばん古い1回が1分の外へ出れば、また読める(#1100。画面はその頃に自動で読み直す)
    const wait = Math.max(1, Math.ceil((Math.min(...calls) + 60_000 - now) / 1000));
    throw new TradeError(429, `サーバーを読む回数が上限です(1分に${LIMIT_PER_MIN}回まで)。${wait}秒ほどで読み直せます`, wait);
  }
  calls.push(now);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetcher(`${cfg.base}${path}`, { headers: { Authorization: `Bearer ${cfg.key}` }, signal: ctl.signal, cache: "no-store" });
  } catch {
    if (hit) return { text: hit.text, at: hit.at, stale: true };
    throw new TradeError(504, `サーバーが${timeoutMs / 1000}秒で答えませんでした。休んでいたサーバーが起きる途中かもしれません`, undefined, true);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) {
    deniedAt = now;
    throw new TradeError(502, "見る鍵が合いませんでした。設定の鍵を確かめてください");
  }
  if (res.status === 404) throw new TradeError(502, "サーバーに見る道がまだ有りません(サーバーの出し直しを待っています)");
  // 休んでいたサーバーが起ききる前に、つなぎの所が 503 を返す(#1176)
  if (res.status === 503 && !hit) throw new TradeError(503, "サーバーが起きる途中でした(使わない間は休んでいます)", undefined, true);
  if (!res.ok) {
    if (hit) return { text: hit.text, at: hit.at, stale: true };
    throw new TradeError(502, `サーバーが失敗を返しました(${res.status})`);
  }
  const text = await res.text();
  cache.set(path, { text, at: now });
  return { text, at: now, stale: false };
}

const json = (t: string): unknown => {
  try {
    return JSON.parse(t);
  } catch {
    throw new TradeError(502, "サーバーの返事が読めませんでした");
  }
};

/** 何日前の日(UTC)を、道の from に使う書き方にする */
const daysAgo = (days: number, now: number) => new Date(now - days * 86_400_000).toISOString().slice(0, 10);

export interface Read<T> {
  data: T;
  /** 読んだ時刻(ミリ秒) */
  at: number;
  /** 上限や失敗のため、前に読んだ物を返した */
  stale: boolean;
}
const pack = <T>(data: T, parts: { at: number; stale: boolean }[]): Read<T> => ({ data, at: Math.min(...parts.map((p) => p.at)), stale: parts.some((p) => p.stale) });

/** 口座の様子・持っている物・置いてある注文・損の線までの残り・知らせ */
export async function readSummary(now = Date.now()) {
  // ページを開くと最初に読む道。休んでいたサーバーを起こすので、長めに待つ(#1176)
  const r = await read("/v/state", TTL.state, 30_000, now);
  return pack(summaryFrom(json(r.text)), [r]);
}

/** 有効証拠金の推移(1時間ごとに間引く) */
export async function readEquity(days = 30, now = Date.now()) {
  const r = await read(`/v/equity?from=${daysAgo(days, now)}&every=60`, TTL.equity, 20_000, now);
  return pack(equityFrom(parseCsv(r.text)), [r]);
}

/** 売買の記録(約定をまとめた物)と、AI の見解・週のまとめ */
export async function readTrades(days = 90, now = Date.now()) {
  // 約定と見解は、同時に読みに行く(#1072。順に読むと、待ち時間が2本分になる)
  const [d, v] = await Promise.all([read(`/v/deals?from=${daysAgo(days, now).replace(/-/g, ".")}`, TTL.deals, 20_000, now), read("/v/reviews", TTL.reviews, 20_000, now)]);
  const reviews = reviewsFrom(json(v.text));
  return pack({ trades: tradesFrom(dealsFrom(parseCsv(d.text)), reviews), weeks: weekReviews(reviews) }, [d, v]);
}

/** 会議の情報(18銘柄の直近の動きと理由・これからの材料・上と下の見方) */
export async function readNotes(now = Date.now()) {
  const r = await read("/v/notes", TTL.notes, 20_000, now);
  return pack(notesFrom(json(r.text)), [r]);
}

/** 盤面の数字(押した時だけ読む。重いので) */
export async function readBoard(now = Date.now()) {
  const r = await read("/v/board", TTL.board, 20_000, now);
  return pack(boardFrom(json(r.text)), [r]);
}
