import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { LifeplanInputError } from "./store";
import { TIME_KEYS, TIME_LABEL, WEEK_HOURS, type ReviewQuestion, type ReviewYear, type TimeKey, type TimeUse } from "./reviewModel";

export { reviewPeople, timeTotal, TIME_KEYS, TIME_LABEL, WEEK_HOURS, type ReviewQuestion, type ReviewYear, type TimeKey, type TimeUse } from "./reviewModel";

/**
 * ライフプランの棚卸し(#494)。年に1回、同じ問いに答え、前の年の自分と比べる。1週間の時間の使い方も年ごとに残す。
 * 問いの文は人間が画面で貼る(開発AIは問いの元の文を読まない)。答えは人間の画面だけが読む(lib/lifeplan/http.ts)
 */

export const QUESTION_MAX = 300;
export const QUESTIONS_MAX = 30;
export const ANSWER_MAX = 4000;

const qRow = (r: { id: number; text: string; retired: number }): ReviewQuestion => ({ id: r.id, text: r.text, retired: r.retired === 1 });

/** 今の問い(外した物を除く)を並び順に */
export function listQuestions(): ReviewQuestion[] {
  return getDb().all<{ id: number; text: string; retired: number }>(sql`SELECT id, text, retired FROM life_review_questions WHERE retired = 0 ORDER BY sort, id`).map(qRow);
}

function cleanText(v: unknown): string {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (!t) throw new LifeplanInputError("空の問いがあります。消すときは「外す」を押してください");
  if (t.length > QUESTION_MAX) throw new LifeplanInputError(`問いは${QUESTION_MAX}文字までにしてください`);
  return t;
}

/**
 * 問いの並びを丸ごと残す。id のある物は文と順を直し、無い物は足す。並びに無い今の問いは外す(消さない)。
 * 外した問いの id を並びに入れると、戻す
 */
export function saveQuestions(raw: unknown, now: string): ReviewQuestion[] {
  if (!Array.isArray(raw)) throw new LifeplanInputError("問いの並びが読めません");
  if (raw.length > QUESTIONS_MAX) throw new LifeplanInputError(`問いは${QUESTIONS_MAX}問までにしてください`);
  const items = raw.map((v) => {
    const o = (v && typeof v === "object" ? v : {}) as { id?: unknown; text?: unknown };
    const id = o.id === undefined || o.id === null ? null : Number(o.id);
    if (id !== null && !Number.isInteger(id)) throw new LifeplanInputError("問いの番号が読めません");
    return { id, text: cleanText(o.text) };
  });
  const ids = items.flatMap((i) => (i.id === null ? [] : [i.id]));
  if (new Set(ids).size !== ids.length) throw new LifeplanInputError("同じ問いが2回あります");
  const db = getDb();
  const known = new Set(db.all<{ id: number }>(sql`SELECT id FROM life_review_questions`).map((r) => r.id));
  for (const id of ids) if (!known.has(id)) throw new LifeplanInputError("見つからない問いがあります。画面を開き直してください");
  db.transaction(() => {
    db.run(sql`UPDATE life_review_questions SET retired = 1, updated_at = ${now} WHERE retired = 0`);
    items.forEach((it, i) => {
      if (it.id === null) db.run(sql`INSERT INTO life_review_questions (text, sort, retired, created_at, updated_at) VALUES (${it.text}, ${i}, 0, ${now}, ${now})`);
      else db.run(sql`UPDATE life_review_questions SET text = ${it.text}, sort = ${i}, retired = 0, updated_at = ${now} WHERE id = ${it.id}`);
    });
  });
  return listQuestions();
}

function cleanYear(v: unknown): number {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 1900 || y > 2200) throw new LifeplanInputError("年が読めません");
  return y;
}

/** 答える人を確かめる(本人と配偶者だけ) */
function cleanPersonId(v: unknown): number {
  const id = Number(v);
  const r = Number.isInteger(id) ? getDb().get<{ relation: string }>(sql`SELECT relation FROM life_people WHERE id = ${id}`) : undefined;
  if (!r) throw new LifeplanInputError("答える人が見つかりません。画面を開き直してください");
  if (r.relation !== "本人" && r.relation !== "配偶者") throw new LifeplanInputError("棚卸しは本人と配偶者が答えます");
  return id;
}

/** 答えを書く。空にすると消す */
export function setAnswer(raw: unknown, now: string): void {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const year = cleanYear(r.year);
  const personId = cleanPersonId(r.personId);
  const qid = Number(r.questionId);
  if (!Number.isInteger(qid) || !getDb().get(sql`SELECT id FROM life_review_questions WHERE id = ${qid}`)) throw new LifeplanInputError("問いが見つかりません。画面を開き直してください");
  const answer = typeof r.answer === "string" ? r.answer.trim() : "";
  if (answer.length > ANSWER_MAX) throw new LifeplanInputError(`答えは${ANSWER_MAX}文字までにしてください`);
  if (!answer) {
    getDb().run(sql`DELETE FROM life_review_answers WHERE year = ${year} AND person_id = ${personId} AND question_id = ${qid}`);
    return;
  }
  getDb().run(sql`INSERT INTO life_review_answers (year, person_id, question_id, answer, updated_at) VALUES (${year}, ${personId}, ${qid}, ${answer}, ${now})
    ON CONFLICT(year, person_id, question_id) DO UPDATE SET answer = excluded.answer, updated_at = excluded.updated_at`);
}

/** 時間の使い方を確かめる。空の欄は持たない。0.5時間刻みまで(小数1桁に丸める) */
export function cleanTimeUse(raw: unknown): TimeUse {
  if (!raw || typeof raw !== "object") throw new LifeplanInputError("時間の使い方が読めません");
  const r = raw as Record<string, unknown>;
  const out: TimeUse = {};
  for (const [k, v] of Object.entries(r)) {
    if (!(TIME_KEYS as readonly string[]).includes(k)) throw new LifeplanInputError("時間の分け方が読めません");
    if (v === null || v === undefined || v === "") continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > WEEK_HOURS) throw new LifeplanInputError(`${TIME_LABEL[k as TimeKey]}は0〜${WEEK_HOURS}時間で書いてください`);
    out[k as TimeKey] = Math.round(n * 10) / 10;
  }
  return out;
}

/** 1週間の時間の使い方を書く。全部空なら消す */
export function setTimeUse(raw: unknown, now: string): TimeUse {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const year = cleanYear(r.year);
  const personId = cleanPersonId(r.personId);
  const hours = cleanTimeUse(r.hours);
  if (Object.keys(hours).length === 0) {
    getDb().run(sql`DELETE FROM life_time_use WHERE year = ${year} AND person_id = ${personId}`);
    return hours;
  }
  getDb().run(sql`INSERT INTO life_time_use (year, person_id, hours, updated_at) VALUES (${year}, ${personId}, ${JSON.stringify(hours)}, ${now})
    ON CONFLICT(year, person_id) DO UPDATE SET hours = excluded.hours, updated_at = excluded.updated_at`);
  return hours;
}

function answersOf(year: number): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const r of getDb().all<{ person_id: number; question_id: number; answer: string }>(sql`SELECT person_id, question_id, answer FROM life_review_answers WHERE year = ${year}`)) {
    (out[String(r.person_id)] ??= {})[String(r.question_id)] = r.answer;
  }
  return out;
}

function timeOf(year: number): Record<string, TimeUse> {
  const out: Record<string, TimeUse> = {};
  for (const r of getDb().all<{ person_id: number; hours: string }>(sql`SELECT person_id, hours FROM life_time_use WHERE year = ${year}`)) {
    try {
      out[String(r.person_id)] = cleanTimeUse(JSON.parse(r.hours));
    } catch {
      // 読めない行は出さない(書き直せば戻る)
    }
  }
  return out;
}

/** ある年の棚卸し。前の年の答えと時間を並べるために一緒に返す */
export function getReview(rawYear: unknown): ReviewYear {
  const year = cleanYear(rawYear);
  const answers = answersOf(year);
  const prev = answersOf(year - 1);
  const answered = new Set([...Object.values(answers), ...Object.values(prev)].flatMap((m) => Object.keys(m).map(Number)));
  const retired = getDb()
    .all<{ id: number; text: string; retired: number }>(sql`SELECT id, text, retired FROM life_review_questions WHERE retired = 1 ORDER BY sort, id`)
    .filter((q) => answered.has(q.id))
    .map(qRow);
  return { year, questions: [...listQuestions(), ...retired], answers, prev, time: timeOf(year), prevTime: timeOf(year - 1) };
}

/** 家族を外した時に、その人の答えと時間も消す */
export function deleteReviewOf(personId: number): void {
  getDb().run(sql`DELETE FROM life_review_answers WHERE person_id = ${personId}`);
  getDb().run(sql`DELETE FROM life_time_use WHERE person_id = ${personId}`);
}
