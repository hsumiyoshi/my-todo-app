import type { MoneySettings } from "./money";

/**
 * 家計アプリ(my-kakei)の /api/lifeplan から、お金の見通しの下書きを作る(#495)。
 * 下書きは画面に出すだけで、人が確かめて「残す」を押すまでデータベースに書かない。
 * 鍵は KAKEI_LIFEPLAN_TOKEN、行き先は KAKEI_URL。どちらも本番の秘密に置く
 */
export interface KakeiDraft {
  asOf: string;
  /** 直近12か月の範囲(YYYY-MM) */
  from: string;
  to: string;
  balances: MoneySettings["balances"];
  /** 直近12か月の収入(運用益を除く) */
  income: number;
  /** 直近12か月の支出(返済を除く。今の教育費も入る) */
  living: number;
}

const yen = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
const ym = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}$/.test(v) ? v : null);

/** 家計アプリの返事を確かめて下書きにする。形が違えば null。残高はマイナスなら0に寄せる */
export function kakeiDraft(raw: unknown): KakeiDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const b = (r.balances ?? null) as Record<string, unknown> | null;
  const l = (r.last12 ?? null) as Record<string, unknown> | null;
  if (!b || !l || typeof r.asOf !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.asOf)) return null;
  const cash = yen(b.cash);
  const reserves = yen(b.reserves);
  const investments = yen(b.investments);
  const loans = yen(b.loans);
  const income = yen(l.income);
  const expense = yen(l.expense);
  const from = ym(l.from);
  const to = ym(l.to);
  if (cash === null || reserves === null || investments === null || loans === null || income === null || expense === null || !from || !to) return null;
  const pos = (n: number) => Math.max(0, n);
  return {
    asOf: r.asOf,
    from,
    to,
    balances: { cash: pos(cash), reserves: pos(reserves), investments: pos(investments), loans: pos(loans) },
    income: pos(income),
    living: pos(expense),
  };
}

export type KakeiResult = { ok: true; draft: KakeiDraft } | { ok: false; status: number; error: string };

/** テストだけが、家計アプリへの問い合わせを差し替える */
let kakeiFetch: typeof fetch | null = null;
export function setKakeiFetch(f: typeof fetch | null) {
  kakeiFetch = f;
}

export type KakeiDetailResult = { ok: true; data: unknown } | { ok: false; error: string };

/**
 * 受付のチャット(#1162)が、家計アプリの /api/chat-read から明細を読む。読むだけ。
 * 鍵と行き先はライフプランと同じ。家計アプリを出し直す前は口が無く、ログインの画面へ送られるので、
 * 送り先を追わずに「口がまだ無い」と答える
 */
export async function fetchKakeiDetail(params: Record<string, string | undefined>, env: Record<string, string | undefined> = process.env): Promise<KakeiDetailResult> {
  const base = env.KAKEI_URL?.trim().replace(/\/+$/, "");
  const token = env.KAKEI_LIFEPLAN_TOKEN?.trim();
  if (!base || !token) return { ok: false, error: "家計アプリへのつなぎ先が、まだ設定されていません" };
  if (!/^https?:\/\//.test(base)) return { ok: false, error: "家計アプリのつなぎ先が読めません" };
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, v);
  let res: Response;
  try {
    res = await (kakeiFetch ?? fetch)(`${base}/api/chat-read?${q}`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, error: "家計アプリに届きませんでした。少し待って、もう一度読んでください" };
  }
  if (res.status === 404 || (res.status >= 300 && res.status < 400)) return { ok: false, error: "家計アプリに、明細を読む口がまだありません(家計アプリを出し直すと読めます)" };
  if (res.status === 401 || res.status === 403) return { ok: false, error: "家計アプリが鍵を断りました。鍵の設定を確かめてください" };
  if (res.status === 429) return { ok: false, error: "家計アプリが待つように言っています。しばらくしてから読んでください" };
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (res.status === 400) return { ok: false, error: typeof body?.error === "string" ? body.error : "問いの形が違います" };
  if (!res.ok) return { ok: false, error: `家計アプリが答えませんでした(${res.status})` };
  if (!body || typeof body !== "object") return { ok: false, error: "家計アプリの返事の形が読めません" };
  return { ok: true, data: body };
}

/** 家計アプリに聞く。8秒で諦める。鍵や行き先が無ければ 503 */
export async function fetchKakeiDraft(env: Record<string, string | undefined> = process.env, fetchFn: typeof fetch = fetch): Promise<KakeiResult> {
  const base = env.KAKEI_URL?.trim().replace(/\/+$/, "");
  const token = env.KAKEI_LIFEPLAN_TOKEN?.trim();
  if (!base || !token) return { ok: false, status: 503, error: "家計アプリへのつなぎ先が、まだ設定されていません" };
  if (!/^https?:\/\//.test(base)) return { ok: false, status: 503, error: "家計アプリのつなぎ先が読めません" };
  let res: Response;
  try {
    res = await fetchFn(`${base}/api/lifeplan`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, status: 502, error: "家計アプリに届きませんでした。少し待って、もう一度押してください" };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, status: 502, error: "家計アプリが鍵を断りました。鍵の設定を確かめてください" };
  if (res.status === 429) return { ok: false, status: 502, error: "家計アプリが待つように言っています。しばらくしてから押してください" };
  if (!res.ok) return { ok: false, status: 502, error: `家計アプリが答えませんでした(${res.status})` };
  const draft = kakeiDraft(await res.json().catch(() => null));
  if (!draft) return { ok: false, status: 502, error: "家計アプリの返事の形が読めません" };
  return { ok: true, draft };
}
