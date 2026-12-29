/**
 * 声の聞き取り(#1825)に使った費用。OpenAI の分は、Claude の分(lib/chat/cost.ts)とは別に数え、別の上限で止める
 */
import { sql } from "drizzle-orm";
import { monthStart } from "../chat/cost";
import { getDb } from "../db";

/** 聞き取りの料金(ドル/分)。2026-12-29 に OpenAI の料金表で確かめた(gpt-transcribe) */
export const HEAR_USD_PER_MIN = 0.0045;
/** 1回の聞き取りで使いうる額。これを足して上限を越えるなら、止める(いちばん長い1回より大きくする) */
export const HEAR_RESERVE_USD = 0.05;

/** OpenAI の月の上限(ドル)。人間が20ドルと決めた。SPEECH_MONTHLY_CAP_USD で変えられる */
export function speechMonthlyCap(): number {
  const v = Number(process.env.SPEECH_MONTHLY_CAP_USD);
  return Number.isFinite(v) && v > 0 ? v : 20;
}

export function recordSpeech(r: { at: string; kind: "hear"; model: string; seconds: number; usd: number }): void {
  getDb().run(sql`INSERT INTO speech_usage (at, kind, model, seconds, cost_usd) VALUES (${r.at}, ${r.kind}, ${r.model}, ${r.seconds}, ${r.usd})`);
}

export interface SpeechSpend {
  usd: number;
  cap: number;
  /** 上限に近く、新しい聞き取りを断る */
  stopped: boolean;
}

export function speechSpend(now = new Date()): SpeechSpend {
  const usd = getDb().get<{ usd: number | null }>(sql`SELECT sum(cost_usd) AS usd FROM speech_usage WHERE at >= ${monthStart(now).toISOString()}`)?.usd ?? 0;
  const cap = speechMonthlyCap();
  return { usd, cap, stopped: usd + HEAR_RESERVE_USD > cap };
}
