import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { markHumanActed } from "./humanSeen";
import { KNOWN_PAGES, pageOf, pagePath } from "./pagePath";

/**
 * 画面の行き来の記録(#359)。どの画面をどれだけ開き、どこからどこへ移ったかを残し、導線と使い勝手を直す材料にする。
 * 入れるのは画面の道(タスクの番号とタグの名前は伏せる。lib/pagePath.ts)・時刻・滞在の長さ・端末の別・通知から開いたかだけ。
 * タスクの中身は入れない。開発のAIは MCP の get_usage_log で読む
 */

/** 残す日数。1日100件・1件150字ほどで、180日で 3MB ほど */
export const PAGE_LOG_KEEP_DAYS = 180;
/** 1回に受け取る件数 */
const PER_POST = 50;
/** 長すぎる滞在は数えない(開いたまま置いた時間は、使った時間ではない) */
const MAX_STAY_MS = 2 * 3600_000;

/**
 * 記録の種類。
 * - view: 画面を開いた。from が無ければ、アプリを開いた(または長く離れて戻った)最初の画面
 * - modal: 一覧の上でタスクを開いた(道は /tasks/:id、from は開いた画面)
 * - leave: アプリを離れた(滞在の長さだけを残す)
 */
export const PAGE_EVENT_KINDS = ["view", "modal", "leave"] as const;
export type PageEventKind = (typeof PAGE_EVENT_KINDS)[number];

export interface PageEvent {
  at: string;
  kind: PageEventKind;
  path: string;
  from: string | null;
  stayMs: number | null;
  /** 通知から開いた時の通知の種類(push-daily-digest など。lib/push.ts の pushSource) */
  src: string | null;
  device: "phone" | "pc";
  /** ホーム画面アプリで開いたか */
  app: boolean;
  /** 1回の利用の印(端末が作る乱数。30分離れると替わる) */
  sid: string;
}

/** 1件を確かめる。読めない物は null */
export function cleanPageEvent(raw: unknown, now = new Date()): PageEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const at = typeof r.at === "string" ? Date.parse(r.at) : NaN;
  // 端末の時計のずれは許すが、1週間より前・5分より先の時刻は捨てる
  if (!Number.isFinite(at) || at < now.getTime() - 7 * 86400_000 || at > now.getTime() + 5 * 60_000) return null;
  if (!(PAGE_EVENT_KINDS as readonly unknown[]).includes(r.kind)) return null;
  if (typeof r.path !== "string" || r.path.length > 300) return null;
  if (typeof r.sid !== "string" || !/^[a-z0-9]{6,16}$/.test(r.sid)) return null;
  const from = typeof r.from === "string" && r.from.length <= 300 ? pagePath(r.from) : null;
  const stay = typeof r.stayMs === "number" && Number.isFinite(r.stayMs) && r.stayMs >= 0 && r.stayMs <= MAX_STAY_MS ? Math.round(r.stayMs) : null;
  return {
    at: new Date(at).toISOString(),
    kind: r.kind as PageEventKind,
    path: pagePath(r.path),
    from,
    stayMs: stay,
    src: typeof r.src === "string" && /^push-[a-z0-9_-]{1,40}$/.test(r.src) ? r.src : null,
    device: r.device === "phone" ? "phone" : "pc",
    app: r.app === true,
    sid: r.sid,
  };
}

/** 受け取った記録を足し、PAGE_LOG_KEEP_DAYS より古い物を消す。足した件数を返す */
export function appendPageLog(entries: unknown, now = new Date()): number {
  if (!Array.isArray(entries)) return 0;
  const fresh = entries
    .slice(-PER_POST)
    .map((e) => cleanPageEvent(e, now))
    .filter((e): e is PageEvent => e !== null);
  const db = getDb();
  db.run(sql`DELETE FROM page_views WHERE at < ${new Date(now.getTime() - PAGE_LOG_KEEP_DAYS * 86400_000).toISOString()}`);
  for (const e of fresh) {
    db.run(sql`INSERT INTO page_views (at, kind, path, from_path, stay_ms, src, device, app, sid)
      VALUES (${e.at}, ${e.kind}, ${e.path}, ${e.from}, ${e.stayMs}, ${e.src}, ${e.device}, ${e.app ? 1 : 0}, ${e.sid})`);
  }
  // 画面の移動とタスクを開いた事は、画面で何かをした時刻として覚える(#646 の「見ている最中か」に使う)。
  // アプリを離れた記録(leave)は数えない。離れた事は、見た事ではない
  const acted = lastActedMs(fresh);
  if (acted !== null) markHumanActed(acted, now.getTime());
  return fresh.length;
}

/** 人間が画面で何かをした、と言える記録の種類。アプリを離れた記録(leave)は入れない */
export const ACTED_KINDS: readonly PageEventKind[] = ["view", "modal"];

/** 記録の中で、人間が画面で何かをした、いちばん新しい時刻(無ければ null) */
export function lastActedMs(events: Pick<PageEvent, "at" | "kind">[]): number | null {
  let best: number | null = null;
  for (const e of events) {
    if (!ACTED_KINDS.includes(e.kind)) continue;
    const ms = Date.parse(e.at);
    if (best === null || ms > best) best = ms;
  }
  return best;
}

type DbEvent = { at: string; kind: PageEventKind; path: string; from_path: string | null; stay_ms: number | null; src: string | null; device: "phone" | "pc"; app: number; sid: string };
const toEvent = (r: DbEvent): PageEvent => ({ at: r.at, kind: r.kind, path: r.path, from: r.from_path, stayMs: r.stay_ms, src: r.src, device: r.device, app: r.app === 1, sid: r.sid });

function eventsSince(since: Date): PageEvent[] {
  return getDb()
    .all<DbEvent>(sql`SELECT at, kind, path, from_path, stay_ms, src, device, app, sid FROM page_views WHERE at >= ${since.toISOString()} ORDER BY at, id`)
    .map(toEvent);
}

/** ISO の時刻を、サーバーの土地の日付(YYYY-MM-DD)にする。本番は TZ=Asia/Tokyo */
const localDate = (iso: string) => new Date(iso).toLocaleDateString("sv-SE");

export interface UsageSummary {
  days: number;
  from: string;
  to: string;
  totals: {
    /** 画面を開いた回数 */
    views: number;
    /** アプリを開いた回数(30分以上離れて戻った時も1回) */
    visits: number;
    /** 開いた日の数 */
    activeDays: number;
    /** 一覧の上でタスクを開いた回数 */
    modals: number;
  };
  byDay: { date: string; visits: number; views: number }[];
  /** 画面ごとの開いた回数と、平均の滞在(秒)。多い順 */
  pages: { path: string; views: number; avgStaySec: number | null; phone: number; pc: number }[];
  /** アプリを開いた最初の画面 */
  entrances: { path: string; count: number }[];
  /** 画面から画面への移り。多い順に20件 */
  transitions: { from: string; to: string; count: number }[];
  /** タスクを開いた画面 */
  modalsFrom: { path: string; count: number }[];
  /** 通知から開いた回数(通知の種類ごと) */
  pushOpens: { src: string; count: number }[];
  /** 期間の中で一度も開いていない画面 */
  unused: string[];
}

const countBy = <T>(list: T[], key: (x: T) => string | null) => {
  const m = new Map<string, number>();
  for (const x of list) {
    const k = key(x);
    if (k !== null) m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
};

/** 直近 days 日(今日を含む)の使われ方をまとめる */
export function usageSummary(days = 28, now = new Date()): UsageSummary {
  const today = localDate(now.toISOString());
  const start = new Date(`${today}T00:00:00`);
  start.setDate(start.getDate() - (days - 1));
  const events = eventsSince(start);
  const views = events.filter((e) => e.kind === "view");
  const modals = events.filter((e) => e.kind === "modal");

  const byDay = new Map<string, { date: string; visits: number; views: number }>();
  for (let d = new Date(start); localDate(d.toISOString()) <= today; d.setDate(d.getDate() + 1)) {
    const date = localDate(d.toISOString());
    byDay.set(date, { date, visits: 0, views: 0 });
  }
  for (const e of views) {
    const day = byDay.get(localDate(e.at));
    if (!day) continue;
    day.views++;
    if (!e.from) day.visits++;
  }

  // 滞在は、次の画面へ移った時(view の from と stayMs)と、アプリを離れた時(leave)に分かる
  const stay = new Map<string, { sum: number; n: number }>();
  const addStay = (path: string, ms: number | null) => {
    if (ms === null) return;
    const s = stay.get(path) ?? { sum: 0, n: 0 };
    s.sum += ms;
    s.n++;
    stay.set(path, s);
  };
  for (const e of events) {
    if (e.kind === "view" && e.from) addStay(e.from, e.stayMs);
    if (e.kind === "leave") addStay(e.path, e.stayMs);
  }
  const phone = new Map(countBy(views, (e) => (e.device === "phone" ? e.path : null)));
  const pages = countBy(views, (e) => e.path).map(([path, n]) => {
    const s = stay.get(path);
    return { path, views: n, avgStaySec: s && s.n ? Math.round(s.sum / s.n / 1000) : null, phone: phone.get(path) ?? 0, pc: n - (phone.get(path) ?? 0) };
  });
  const opened = new Set(views.map((e) => pageOf(e.path)));
  return {
    days,
    from: localDate(start.toISOString()),
    to: today,
    totals: {
      views: views.length,
      visits: views.filter((e) => !e.from).length,
      activeDays: new Set(events.map((e) => localDate(e.at))).size,
      modals: modals.length,
    },
    byDay: [...byDay.values()],
    pages,
    entrances: countBy(views, (e) => (e.from ? null : e.path)).map(([path, count]) => ({ path, count })),
    transitions: countBy(views, (e) => (e.from ? `${e.from}\u0000${e.path}` : null))
      .slice(0, 20)
      .map(([k, count]) => {
        const [from, to] = k.split("\u0000");
        return { from, to, count };
      }),
    modalsFrom: countBy(modals, (e) => e.from).map(([path, count]) => ({ path, count })),
    pushOpens: countBy(views, (e) => e.src).map(([src, count]) => ({ src, count })),
    unused: KNOWN_PAGES.filter((p) => !opened.has(p) && !(p === "/tasks/:id" && modals.length > 0)),
  };
}

/** 新しい方から limit 件の記録(古い順に並べて返す) */
export function recentPageEvents(limit = 50): PageEvent[] {
  return getDb()
    .all<DbEvent>(sql`SELECT at, kind, path, from_path, stay_ms, src, device, app, sid FROM page_views ORDER BY id DESC LIMIT ${limit}`)
    .reverse()
    .map(toEvent);
}
