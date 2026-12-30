/**
 * 受付のチャット(#1156)の費用。Claude API を1回呼ぶごとに、使った量から費用(ドル)を出して残す。
 * 月の合計が上限に近づいたら、新しい話しかけを断る(人間は月200ドルまで使ってよいと決めた。12/6 の質問561)。
 *
 * 料金は 2026-12 の表(1M トークンあたりのドル)。キャッシュへの書き込みは5分の物で、入力の1.25倍。
 * 拒まれた時に代わりに答えるモデル(fallbacks)の分は、そのモデルの料金で数える。
 * 知らないモデルは、表の中で一番高い料金で数える(少なく数えて上限を越えないように)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";

export interface Price {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const PRICES: Record<string, Price> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};
const UNKNOWN_PRICE: Price = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 };

/** モデル名の料金。日付の付いた名前(後ろに -2026… が付く)も、頭が一番長く合う物で引く */
export function priceOf(model: string | null | undefined): Price {
  const m = model ?? "";
  const key = Object.keys(PRICES)
    .filter((k) => m === k || m.startsWith(`${k}-2`))
    .sort((a, b) => b.length - a.length)[0];
  return key ? PRICES[key] : UNKNOWN_PRICE;
}

/** 1回分の使った量(API の usage の形) */
export interface UsageLike {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  /** 代わりのモデルが動いた時など、試した回ごとの量。あればこちらが正しい(上の量は返事を作った回だけ) */
  iterations?: ({ model?: string | null; input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | null)[] | null;
}

export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

function costOne(p: Price, t: Tokens): number {
  return (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite) / 1_000_000;
}

const tokensOf = (u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): Tokens => ({
  input: u.input_tokens ?? 0,
  output: u.output_tokens ?? 0,
  cacheRead: u.cache_read_input_tokens ?? 0,
  cacheWrite: u.cache_creation_input_tokens ?? 0,
});

/**
 * 1回の呼び出しの費用と量。iterations があれば、回ごとにそのモデルの料金で足す
 * (モデル名の無い回は、頼んだモデル)。無ければ、返事を作ったモデルの料金で上の量を数える
 */
export function costOf(usage: UsageLike, requested: string, served: string | null): { usd: number; tokens: Tokens } {
  const its = (usage.iterations ?? []).filter((x): x is NonNullable<typeof x> => !!x);
  if (its.length > 0) {
    const tokens: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let usd = 0;
    for (const it of its) {
      const t = tokensOf(it);
      usd += costOne(priceOf(it.model ?? requested), t);
      tokens.input += t.input;
      tokens.output += t.output;
      tokens.cacheRead += t.cacheRead;
      tokens.cacheWrite += t.cacheWrite;
    }
    return { usd, tokens };
  }
  const tokens = tokensOf(usage);
  return { usd: costOne(priceOf(served ?? requested), tokens), tokens };
}

/** 月の上限(ドル)。CHAT_MONTHLY_CAP_USD で変えられる(既定200) */
export function monthlyCap(): number {
  const v = Number(process.env.CHAT_MONTHLY_CAP_USD);
  return Number.isFinite(v) && v > 0 ? v : 200;
}

/**
 * クローン(#1261)だけの月の上限(ドル)。CLONE_MONTHLY_CAP_USD で変えられる(既定50)。
 * 受付と合わせた月の上限(monthlyCap)の中に置く。クローンの回(表を見直す・ふり返り・下書き・答え)を合わせて数える
 */
export function cloneMonthlyCap(): number {
  const v = Number(process.env.CLONE_MONTHLY_CAP_USD);
  return Number.isFinite(v) && v > 0 ? v : 50;
}

/** 頼み事(#1826)を整える費用の、月の上限(ドル)。人間が5ドルと決めた。FAVOR_MONTHLY_CAP_USD で変えられる。monthlyCap の中に置く */
export function favorMonthlyCap(): number {
  const v = Number(process.env.FAVOR_MONTHLY_CAP_USD);
  return Number.isFinite(v) && v > 0 ? v : 5;
}

/** 1回の話しかけで使いうる量の見込み。月の合計にこれを足して上限を越えるなら、話しかけを断る */
export const TURN_RESERVE_USD = 2;

/** その月の1日0時(サーバーの時刻帯。本番は日本時間) */
export function monthStart(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

/** 誰が使ったか(#1261)。chat = 受付、clone = クローン、favor = 頼み事(#1826)、lead = 声の会話を仕切る番(#1837)。月の上限は全部を合わせて数える */
export type UsageSource = "chat" | "clone" | "favor" | "lead";

export function recordUsage(r: { at: string; conversationId: number | null; model: string; tokens: Tokens; usd: number; source?: UsageSource }): void {
  getDb().run(sql`INSERT INTO chat_usage (at, conversation_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, source)
    VALUES (${r.at}, ${r.conversationId}, ${r.model}, ${r.tokens.input}, ${r.tokens.output}, ${r.tokens.cacheRead}, ${r.tokens.cacheWrite}, ${r.usd}, ${r.source ?? "chat"})`);
}

/** その時刻から後に、その使い手が使った額(ドル) */
export function spendSince(source: UsageSource, fromIso: string): number {
  return getDb().get<{ usd: number | null }>(sql`SELECT sum(cost_usd) AS usd FROM chat_usage WHERE source = ${source} AND at >= ${fromIso}`)?.usd ?? 0;
}

export interface Spend {
  /** その月に使った額(ドル) */
  usd: number;
  cap: number;
  /** 上限に近く、新しい話しかけを断る */
  stopped: boolean;
  /** その月の呼び出しの回数 */
  calls: number;
}

export function monthSpend(now = new Date()): Spend {
  const from = monthStart(now).toISOString();
  const row = getDb().get<{ usd: number | null; n: number }>(sql`SELECT sum(cost_usd) AS usd, count(*) AS n FROM chat_usage WHERE at >= ${from}`);
  const usd = row?.usd ?? 0;
  const cap = monthlyCap();
  return { usd, cap, stopped: usd + TURN_RESERVE_USD > cap, calls: row?.n ?? 0 };
}
