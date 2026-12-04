import type Database from "better-sqlite3";

/**
 * もの・こと・人(#893)の表。人間の暮らしの「項目」(人・生き物・習慣・学び・物・決め事など)と、
 * 項目とタスクの結び付き、タスクにしないでやった事の記録を持つ。
 * タスクの台帳とは別に持ち、この区画の物は lib/items・app/items・app/api/items にまとめる
 */
export const ITEMS_SQL = `
CREATE TABLE IF NOT EXISTS life_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category TEXT,
  kind TEXT,
  what TEXT,
  want TEXT,
  measure TEXT,
  now TEXT,
  interval_days INTEGER,
  relation TEXT,
  next_move TEXT,
  refs TEXT NOT NULL DEFAULT '[]',
  dates TEXT NOT NULL DEFAULT '[]',
  fields TEXT NOT NULL DEFAULT '[]',
  plan TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'active',
  rest_until TEXT,
  skip_date TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS item_links (
  task_id TEXT PRIMARY KEY,
  item_id INTEGER NOT NULL,
  linked_at TEXT NOT NULL,
  linked_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_item_links_item ON item_links(item_id);
CREATE TABLE IF NOT EXISTS item_marks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL,
  on_date TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_item_marks_item ON item_marks(item_id, on_date);
`;

export function setupItems(sqlite: Database.Database) {
  sqlite.exec(ITEMS_SQL);
  // 関わり方(#1092)は後から足した欄。前からある表には足す
  const cols = sqlite.prepare("PRAGMA table_info(life_items)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "relation")) sqlite.exec("ALTER TABLE life_items ADD COLUMN relation TEXT");
}
