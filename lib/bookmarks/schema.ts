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
  // #1018: state_at=いまの状態(state)を最後に書いた時刻 / entrance=棚の入口(1 で棚の先頭に置く)
  ["state_at", "TEXT"],
  ["entrance", "INTEGER NOT NULL DEFAULT 0"],
  // #1936: menu=アプリのメニューに出す時の名前(空なら出さない)
  ["menu", "TEXT"],
] as const;

export function setupBookmarks(sqlite: Database.Database) {
  sqlite.exec(BOOKMARKS_SQL);
  const cols = sqlite.prepare("PRAGMA table_info(bookmarks)").all() as { name: string }[];
  for (const [name, type] of ADDED) if (!cols.some((c) => c.name === name)) sqlite.exec(`ALTER TABLE bookmarks ADD COLUMN ${name} ${type}`);
  // 欄を足した時だけ、前から有る状態の時刻を、その行を最後に直した時刻で埋める(状態を書いた時刻の、いちばん近い控え)。
  // 空のままだと、何日も書き直していない状態に、古い印が付かない
  if (!cols.some((c) => c.name === "state_at")) sqlite.exec("UPDATE bookmarks SET state_at = updated_at WHERE state IS NOT NULL");
}
