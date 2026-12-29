/**
 * 声の会話(#1825)の1回分。何かを変えた時か、終わりのまとめを残した時に1行でき、秘書の窓にカードが1枚出る。
 * 聞いただけの会話は残さない。音も、話した言葉の全文も受け取らない
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";
import { LIVE_HOURS, SUMMARY_LINE, SUMMARY_LINES, talkStart } from "./rules";

export interface TalkRow {
  id: number;
  key: string;
  actor: string;
  started_at: string;
  created_at: string;
  conversation_id: number;
  summary: string | null;
}
export interface TalkSummary {
  decided: string[];
  ideas: string[];
  next: string[];
}
export const EMPTY_SUMMARY: TalkSummary = { decided: [], ideas: [], next: [] };

/**
 * live_start が呼ばれた時刻と、呼んだ AI の名前だけを残す(新しい1回分)。会話の中身は残さない。
 * まとめが出ない時に、「道具が見えていなかった」のか「始めたのに終わりを残さなかった」のかを見分ける(Claude アプリは、道具の一覧を古いまま持つ事がある)
 */
export function noteStart(actor: string, now = new Date()): void {
  const value = JSON.stringify({ at: now.toISOString(), actor });
  getDb().run(sql`INSERT INTO meta (key, value) VALUES ('live.last_start', ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}

/** 作業のセッション(Claude Code)。声では話さないので、声で決める道具は使わせない */
const WORKER = /^ai:claude-code:/;

/**
 * この会話の行。無ければ作り、今開いている秘書の窓の話に置く(開いている話が無ければ作る)。
 * 声の会話の間に、窓の話が新しくなっていたら、カードも新しい話へ移す(閉じた話に残すと、画面から消える)
 */
export function talkFor(key: string, actor: string, now: Date): TalkRow {
  if (WORKER.test(actor)) throw new ValidationError("live_do と live_end は、声の会話だけで使います。作業のセッションは update_task や add_comment を使ってください");
  const start = talkStart(key, now);
  if (!start) throw new ValidationError(`talk が違うか、始めてから${LIVE_HOURS}時間を過ぎています。live_start をもう一度呼び、返った talk を使ってください`);
  const db = getDb();
  const had = db.get<TalkRow>(sql`SELECT * FROM live_talks WHERE key = ${key} AND actor = ${actor}`);
  const at = now.toISOString();
  const open = db.get<{ id: number }>(sql`SELECT id FROM chat_conversations WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1`);
  const convId = open?.id ?? db.get<{ id: number }>(sql`INSERT INTO chat_conversations (started_at, last_at) VALUES (${at}, ${at}) RETURNING id`)!.id;
  if (had?.conversation_id === convId) return had;
  if (had) return db.get<TalkRow>(sql`UPDATE live_talks SET conversation_id = ${convId}, created_at = ${at} WHERE id = ${had.id} RETURNING *`)!;
  return db.get<TalkRow>(sql`INSERT INTO live_talks (key, actor, started_at, created_at, conversation_id)
    VALUES (${key}, ${actor}, ${start.toISOString()}, ${at}, ${convId}) RETURNING *`)!;
}

export const summaryOf = (r: Pick<TalkRow, "summary">): TalkSummary => (r.summary ? (JSON.parse(r.summary) as TalkSummary) : EMPTY_SUMMARY);

function lines(raw: string[] | undefined, name: string): string[] {
  const list = (raw ?? []).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (list.length > SUMMARY_LINES) throw new ValidationError(`${name}は${SUMMARY_LINES}つまでです`);
  const long = list.find((s) => s.length > SUMMARY_LINE);
  if (long) throw new ValidationError(`${name}は1つ${SUMMARY_LINE}字までです: ${long.slice(0, 20)}…`);
  return list;
}

/** 終わりのまとめを残す。同じ会話で呼び直すと、書き直す */
export function endTalk(key: string, actor: string, raw: Partial<TalkSummary>, now = new Date()): string {
  const s: TalkSummary = { decided: lines(raw.decided, "decided"), ideas: lines(raw.ideas, "ideas"), next: lines(raw.next, "next") };
  if (!s.decided.length && !s.ideas.length && !s.next.length) {
    if (!talkStart(key, now)) throw new ValidationError("talk が違います。live_start が返した talk を使ってください");
    return "残す物は無いので、書きませんでした";
  }
  return getDb().transaction(() => {
    const talk = talkFor(key, actor, now);
    getDb().run(sql`UPDATE live_talks SET summary = ${JSON.stringify(s)} WHERE id = ${talk.id}`);
    return "まとめを、秘書の窓に残しました";
  });
}
