import { sql } from "drizzle-orm";
import { getDb } from "./db";

/**
 * 週次レビューの最初に、自分の言葉で書く答え(#380)。
 * 届いた物に応えるだけの日が続くと、問いの立て方をAIに預けたままになる。タスクやAIの報告を見る前に、3つの問いに自分で答える。
 * 週ごとに1件(週の頭は日曜。画面のカレンダーと同じ)。人間の画面だけが読み書きし、AIの鍵・MCP・書き出しからは読めない
 */

/** 3つの問いの答え。問いの文は画面(components/WeeklyThink.tsx)が持つ */
export const REFLECTION_FIELDS = ["concern", "wish", "letGo"] as const;
export type ReflectionField = (typeof REFLECTION_FIELDS)[number];
export type ReflectionAnswers = Record<ReflectionField, string>;
/** 1つの答えの長さの上限 */
export const REFLECTION_MAX = 1000;

export interface Reflection extends ReflectionAnswers {
  week: string;
  updatedAt: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** その日を含む週の頭(日曜)。YYYY-MM-DD */
export function reflectionWeek(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}

/**
 * 書き込む週を決める。画面が読んだ週(week)が今週か先週なら、その週に書く。
 * 土曜の夜に書き始めて日曜になってから送っても、書き始めた週に残す
 */
export function targetWeek(requested: unknown, today: string): string {
  const current = reflectionWeek(today);
  if (typeof requested !== "string" || !DATE_RE.test(requested)) return current;
  const previous = reflectionWeek(addDays(current, -1));
  return requested === current || requested === previous ? requested : current;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 送られた答えを確かめる。文字列でない物や長すぎる物があれば null(黙って切ると、書いた分が消える) */
export function cleanAnswers(raw: unknown): ReflectionAnswers | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const out = {} as ReflectionAnswers;
  for (const k of REFLECTION_FIELDS) {
    const v = r[k] ?? "";
    if (typeof v !== "string" || v.length > REFLECTION_MAX) return null;
    out[k] = v.trim();
  }
  return out;
}

type Row = { week: string; concern: string; wish: string; let_go: string; updated_at: string };
const toReflection = (r: Row): Reflection => ({ week: r.week, concern: r.concern, wish: r.wish, letGo: r.let_go, updatedAt: r.updated_at });

/** その週の答えを残す。3つとも空なら、その週の答えを消す(空の記録を残さない) */
export function saveReflection(week: string, answers: ReflectionAnswers, now = new Date()): Reflection | null {
  const db = getDb();
  if (REFLECTION_FIELDS.every((k) => answers[k] === "")) {
    db.run(sql`DELETE FROM reflections WHERE week = ${week}`);
    return null;
  }
  const at = now.toISOString();
  db.run(sql`INSERT INTO reflections (week, concern, wish, let_go, created_at, updated_at)
    VALUES (${week}, ${answers.concern}, ${answers.wish}, ${answers.letGo}, ${at}, ${at})
    ON CONFLICT(week) DO UPDATE SET concern = excluded.concern, wish = excluded.wish, let_go = excluded.let_go, updated_at = excluded.updated_at`);
  return { week, ...answers, updatedAt: at };
}

/** 今週の答えと、その前に書いた一番新しい答え(前回) */
export function reflectionsFor(today: string): { week: string; current: Reflection | null; previous: Reflection | null } {
  const db = getDb();
  const week = reflectionWeek(today);
  const current = db.get<Row>(sql`SELECT week, concern, wish, let_go, updated_at FROM reflections WHERE week = ${week}`);
  const previous = db.get<Row>(sql`SELECT week, concern, wish, let_go, updated_at FROM reflections WHERE week < ${week} ORDER BY week DESC LIMIT 1`);
  return { week, current: current ? toReflection(current) : null, previous: previous ? toReflection(previous) : null };
}
