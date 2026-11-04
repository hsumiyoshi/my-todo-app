import type Database from "better-sqlite3";

/**
 * ライフプラン(#493)の表。my-todo の中の区画で、タスクの台帳とは別に持つ。
 * 家族の生年月と10年ごとのメモは、人間の画面だけが読む(lib/lifeplan/http.ts)。
 * タスクの書き出し(/api/export)には入れない。暗号化したバックアップ(/api/backup)は台帳ごと写すので、そこには入る
 */
export const LIFEPLAN_SQL = `
CREATE TABLE IF NOT EXISTS life_people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  relation TEXT NOT NULL,
  birth_ym TEXT NOT NULL,
  birth_day INTEGER,
  sex TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS life_notes (
  decade INTEGER PRIMARY KEY,
  note TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export function setupLifeplan(sqlite: Database.Database) {
  sqlite.exec(LIFEPLAN_SQL);
}
