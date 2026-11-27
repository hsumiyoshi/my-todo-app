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

/**
 * #891: ページの入口にするための欄。前の行は空のまま残る(状態は「使える」)。
 * open_when=いつ開くか / state=いまの状態 / phase=使える・準備中・しまった / page_updated_on=ページを最後に直した日 /
 * shelf=棚(並べる見出し) / task_id=関係するタスク
 */
const ADDED = [
  ["open_when", "TEXT"],
  ["state", "TEXT"],
  ["phase", "TEXT NOT NULL DEFAULT 'live'"],
  ["page_updated_on", "TEXT"],
  ["shelf", "TEXT"],
  ["task_id", "TEXT"],
] as const;

export function setupBookmarks(sqlite: Database.Database) {
  sqlite.exec(BOOKMARKS_SQL);
  const cols = sqlite.prepare("PRAGMA table_info(bookmarks)").all() as { name: string }[];
  for (const [name, type] of ADDED) if (!cols.some((c) => c.name === name)) sqlite.exec(`ALTER TABLE bookmarks ADD COLUMN ${name} ${type}`);
}
