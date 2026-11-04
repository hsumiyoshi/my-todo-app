import type Database from "better-sqlite3";

/**
 * ライフプラン(#493)の表。my-todo の中の区画で、タスクの台帳とは別に持つ。
 * 家族の生年月と10年ごとのメモ、お金の見通しの設定(#495)、棚卸しの答え(#494)は、人間の画面だけが読む(lib/lifeplan/http.ts)。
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
-- お金の見通しの設定(#495)。key = 'settings' の1行に JSON で持つ。家計の明細は入れない
CREATE TABLE IF NOT EXISTS life_money (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

/** 棚卸し(#494)の表。問い(人間が貼る)・答え(年×人×問い)・1週間の時間の使い方(年×人) */
export const REVIEW_SQL = `
CREATE TABLE IF NOT EXISTS life_review_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  retired INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS life_review_answers (
  year INTEGER NOT NULL,
  person_id INTEGER NOT NULL,
  question_id INTEGER NOT NULL,
  answer TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (year, person_id, question_id)
);
CREATE TABLE IF NOT EXISTS life_time_use (
  year INTEGER NOT NULL,
  person_id INTEGER NOT NULL,
  hours TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (year, person_id)
);
`;

export function setupLifeplan(sqlite: Database.Database) {
  sqlite.exec(LIFEPLAN_SQL);
  sqlite.exec(REVIEW_SQL);
}
