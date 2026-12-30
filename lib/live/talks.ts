/**
 * 声の会話(#1825)の1回分。話の要約を受け取った時か、何かを変えた時に1行でき、秘書の窓にカードが1枚出る。
 * 要約は、話し相手の AI が書いて送る(音と、話した言葉の全文は受け取らない)。読むのは、人間と秘書だけ
 */
import { sql } from "drizzle-orm";
import { hasSecret } from "../clone/chiefRules";
import { leadSoon } from "../chat/leadSoon";
import { getDb } from "../db";
import { ValidationError } from "../tasks";
import { ABOUT_MAX, ABOUT_PIECE, LIVE_HOURS, SUMMARY_LINE, SUMMARY_LINES, SUMMARY_TOTAL, TALK_GAP_MIN, type TalkArgs, talkKey, talkStart } from "./rules";

export interface TalkRow {
  id: number;
  key: string;
  actor: string;
  started_at: string;
  created_at: string;
  conversation_id: number;
  summary: string | null;
  /** 話の要約。AboutPiece の並び(JSON) */
  about: string | null;
  /** 最後に、要約か、変えた物が届いた時刻 */
  last_at: string | null;
  /** 最後に要約が届いた時刻と、秘書が仕切った所まで(#1837。lib/live/lead.ts) */
  told_at: string | null;
  led_at: string | null;
  led: string | null;
}
export interface TalkSummary {
  decided: string[];
  ideas: string[];
  next: string[];
}
export interface AboutPiece {
  at: string;
  lines: string[];
}
export const EMPTY_SUMMARY: TalkSummary = { decided: [], ideas: [], next: [] };

const LAST_START = "live.last_start";

/**
 * live_start が呼ばれた時刻と、呼んだ AI の名前だけを残す(新しい1回分)。
 * まとめが出ない時に、「道具が見えていなかった」のか「始めたのに終わりを残さなかった」のかを見分ける(Claude アプリは、道具の一覧を古いまま持つ事がある)
 */
export function noteStart(actor: string, now = new Date()): void {
  const value = JSON.stringify({ at: now.toISOString(), actor });
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${LAST_START}, ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}

/** この AI が、TALK_GAP_MIN 分のうちに live_start を呼んだか。呼んだ時に、声で話す決まりを渡してある */
export function startedWithin(actor: string, now: Date): boolean {
  const raw = getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${LAST_START}`)?.value;
  const start = raw ? (JSON.parse(raw) as { at: string; actor: string }) : null;
  const age = now.getTime() - Date.parse(start?.at ?? "");
  return start?.actor === actor && age >= 0 && age <= TALK_GAP_MIN * 60_000;
}

/** 作業のセッション(Claude Code)。声では話さないので、声で決める道具は使わせない */
const WORKER = /^ai:claude-code:/;
const notWorker = (actor: string) => {
  if (WORKER.test(actor)) throw new ValidationError("live_do・live_yes・live_end は、声の会話だけで使います。作業のセッションは update_task や add_comment を使ってください");
};

/**
 * この会話の行。無ければ作り、今開いている秘書の窓の話に置く(開いている話が無ければ作る)。
 * 声の会話の間に、窓の話が新しくなっていたら、カードも新しい話へ移す(閉じた話に残すと、画面から消える)
 */
function place(key: string, actor: string, start: Date, now: Date): TalkRow {
  const db = getDb();
  const had = db.get<TalkRow>(sql`SELECT * FROM live_talks WHERE key = ${key} AND actor = ${actor}`);
  const at = now.toISOString();
  const open = db.get<{ id: number }>(sql`SELECT id FROM chat_conversations WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1`);
  const convId = open?.id ?? db.get<{ id: number }>(sql`INSERT INTO chat_conversations (started_at, last_at) VALUES (${at}, ${at}) RETURNING id`)!.id;
  const createdAt = had?.conversation_id === convId ? had.created_at : at;
  if (had) return db.get<TalkRow>(sql`UPDATE live_talks SET conversation_id = ${convId}, created_at = ${createdAt}, last_at = ${at} WHERE id = ${had.id} RETURNING *`)!;
  return db.get<TalkRow>(sql`INSERT INTO live_talks (key, actor, started_at, created_at, conversation_id, last_at)
    VALUES (${key}, ${actor}, ${start.toISOString()}, ${at}, ${convId}, ${at}) RETURNING *`)!;
}

const TALK_WRONG = `talk が違うか、始めてから${LIVE_HOURS}時間を過ぎています。live_start をもう一度呼び、返った talk を使ってください`;

/** live_start が返した印の会話 */
export function talkFor(key: string, actor: string, now: Date): TalkRow {
  notWorker(actor);
  const start = talkStart(key, now);
  if (!start) throw new ValidationError(TALK_WRONG);
  return place(key, actor, start, now);
}

/** この AI との、今の声の会話。最後に何かを残した会話か、最後に始めた会話のうち、新しい方。どちらも TALK_GAP_MIN 分より前なら null */
function nowTalk(actor: string, now: Date): { key: string; start: Date } | null {
  const db = getDb();
  const near = (at: string | undefined) => {
    const age = now.getTime() - Date.parse(at ?? "");
    return age >= 0 && age <= TALK_GAP_MIN * 60_000;
  };
  const last = db.get<TalkRow>(sql`SELECT * FROM live_talks WHERE actor = ${actor} ORDER BY coalesce(last_at, created_at) DESC, id DESC LIMIT 1`);
  const lastAt = last ? (last.last_at ?? last.created_at) : "";
  const raw = db.get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${LAST_START}`)?.value;
  const start = raw ? (JSON.parse(raw) as { at: string; actor: string }) : null;
  if (start?.actor === actor && start.at > lastAt && near(start.at)) return { key: talkKey(new Date(start.at)), start: new Date(start.at) };
  return last && near(lastAt) ? { key: last.key, start: new Date(last.started_at) } : null;
}

/** この AI と、今、声で話しているか(#1848)。見るだけで、会話の行は作らない */
export const inTalk = (actor: string, now = new Date()): boolean => nowTalk(actor, now) !== null;

/** 印の無い書き込みを、どの会話に入れるか。話している会話が無ければ、新しい会話にする */
export function talkNow(actor: string, now: Date): TalkRow {
  notWorker(actor);
  const t = nowTalk(actor, now) ?? { key: talkKey(now), start: now };
  return place(t.key, actor, t.start, now);
}

export const summaryOf = (r: Pick<TalkRow, "summary">): TalkSummary => (r.summary ? (JSON.parse(r.summary) as TalkSummary) : EMPTY_SUMMARY);
/** 話の要約。1行に1つの話題で、届いた順 */
export const aboutOf = (r: Pick<TalkRow, "about">): AboutPiece[] => (r.about ? (JSON.parse(r.about) as AboutPiece[]) : []);
export const aboutLines = (r: Pick<TalkRow, "about">): string[] => aboutOf(r).flatMap((p) => p.lines);

/** その日(YYYY-MM-DD)に始まった会話。古い順 */
export function talksOn(day: string): TalkRow[] {
  const from = new Date(`${day}T00:00:00`);
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  return getDb().all<TalkRow>(sql`SELECT * FROM live_talks WHERE started_at >= ${from.toISOString()} AND started_at < ${to.toISOString()} ORDER BY started_at, id`);
}

const SECRET_LINE = "(パスワードか番号らしき物があったので、この1行は残していません)";
/** パスワード・カードの番号・口座の番号は、データベースに残さない */
const safe = (s: string) => (hasSecret(s) ? SECRET_LINE : s);

function lines(raw: string[] | undefined, name: string): string[] {
  const list = (raw ?? []).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (list.length > SUMMARY_LINES) throw new ValidationError(`${name}は${SUMMARY_LINES}つまでです`);
  const long = list.find((s) => s.length > SUMMARY_LINE);
  if (long) throw new ValidationError(`${name}は1つ${SUMMARY_LINE}字までです: ${long.slice(0, 20)}…`);
  return list.map(safe);
}

/** 前に届いた物に足す。同じ文は1回だけ。多すぎたら、新しい方を残す */
const join = (had: string[], add: string[]) => [...had, ...add.filter((l) => !had.includes(l))].slice(-SUMMARY_TOTAL);

/**
 * 話の要約と、決まった事・思いつき・次の一歩を受け取る。会話の間に何回でも呼べて、前に届いた物の後ろに足す
 * (声の会話は、終わりを言わずに切れる事が多い。終わりの1回だけに頼ると、何も届かない)
 */
export function endTalk(raw: Partial<TalkArgs>, actor: string, now = new Date()): string {
  notWorker(actor);
  const given = (raw.about ?? "").trim();
  if (given.length > ABOUT_PIECE) throw new ValidationError(`要約は1回${ABOUT_PIECE}字までです。話題ごとに1〜2文へ縮めて、もう一度渡してください`);
  const about = given.split("\n").map((l) => l.replace(/^\s*[-・*]\s*/, "").trim()).filter(Boolean).map(safe);
  const s: TalkSummary = { decided: lines(raw.decided, "decided"), ideas: lines(raw.ideas, "ideas"), next: lines(raw.next, "next") };
  if (raw.talk !== undefined && !talkStart(raw.talk, now)) throw new ValidationError(TALK_WRONG);
  if (!about.length && !s.decided.length && !s.ideas.length && !s.next.length) return "残す物は無いので、書きませんでした";
  getDb().transaction(() => {
    const talk = raw.talk === undefined ? talkNow(actor, now) : talkFor(raw.talk, actor, now);
    const was = summaryOf(talk);
    const sum: TalkSummary = { decided: join(was.decided, s.decided), ideas: join(was.ideas, s.ideas), next: join(was.next, s.next) };
    const pieces = aboutOf(talk);
    const had = new Set(pieces.flatMap((p) => p.lines));
    const fresh = about.filter((l) => !had.has(l));
    if (fresh.length) pieces.push({ at: now.toISOString(), lines: fresh });
    if (pieces.flatMap((p) => p.lines).join("").length > ABOUT_MAX) throw new ValidationError("この会話の要約は、いっぱいです。新しい会話で続けてください");
    // 前に届いた物と同じ文だけなら、仕切る物は増えていない
    const more = fresh.length > 0 || JSON.stringify(sum) !== JSON.stringify(was);
    getDb().run(sql`UPDATE live_talks SET summary = ${JSON.stringify(sum)}, about = ${pieces.length ? JSON.stringify(pieces) : null}, told_at = ${more ? now.toISOString() : talk.told_at} WHERE id = ${talk.id}`);
  });
  leadSoon();
  return "秘書に渡しました。話が止まると、秘書がタスクに照らして、窓にまとめと案を並べます。この後の話も、一段落するたびに、続きの要約だけを渡してください";
}
