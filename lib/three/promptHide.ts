/**
 * 「今週の目標を選ぶ」の欄を閉じた印(#1496 の A)。
 *
 * 前は「決めた」「あとで」を押した端末(localStorage)にだけ残していた。そのため、押していない端末では
 * 毎日22時まで選ぶ欄が出続け、スマホと Web で今週の目標の見え方が食い違った。人間は直し方 A
 * (データベースに残し、どの端末で押しても全部の端末で閉じる)を選んだ。
 *
 * - 決めた: その週(日曜〜土曜。#1164)の間、閉じる。週の始めの日で残す
 * - あとで: その日(朝4時の区切り)の間だけ、閉じる
 * - 置き場は meta の表(1つの印に1行)。押した時刻を値にする
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";
import { goalWeekOf } from "../todayThree";

export type PromptHideScope = "week" | "today";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const weekKey = (date: string) => `three.week_done.${goalWeekOf(date)}`;
const laterKey = (date: string) => `three.later.${date}`;

const has = (key: string) => getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${key}`) !== undefined;

/** 選ぶ欄を閉じた印を残す。scope は week(決めた)か today(あとで)。date はその画面の日付 */
export function hideWeekPrompt(scope: unknown, date: unknown, now = new Date()): { scope: PromptHideScope; date: string } {
  if (scope !== "week" && scope !== "today") throw new ValidationError("scope は week か today で送ってください");
  if (typeof date !== "string" || !DAY_RE.test(date) || Number.isNaN(new Date(`${date}T00:00:00`).getTime())) {
    throw new ValidationError("date は YYYY-MM-DD で送ってください");
  }
  const key = scope === "week" ? weekKey(date) : laterKey(date);
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${key}, ${now.toISOString()}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return { scope, date };
}

/** その日に、選ぶ欄を閉じているか(その週に「決めた」を押した・その日に「あとで」を押した) */
export function weekPromptHidden(date: string): boolean {
  return has(weekKey(date)) || has(laterKey(date));
}
