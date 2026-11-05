import type Database from "better-sqlite3";

/**
 * ブックマーク(#518)の表。資料のリンクを、タスクが終わった後もいつでも開けるように置く。
 * タスクの台帳とは別に持ち、この区画の物は lib/bookmarks・app/bookmarks・app/api/bookmarks にまとめる
 */
export const BOOKMARKS_SQL = `
CREATE TABLE IF NOT EXISTS bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_url ON bookmarks(url);
`;

export function setupBookmarks(sqlite: Database.Database) {
  sqlite.exec(BOOKMARKS_SQL);
}
