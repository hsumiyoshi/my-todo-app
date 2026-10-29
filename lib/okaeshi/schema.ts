import type Database from "better-sqlite3";

/**
 * お返し帳(#382)の表。my-todo の中の区画で、タスクの台帳とは別に持つ。
 * 後で単体のアプリに切り出せるよう、この区画の物は lib/okaeshi・app/okaeshi・app/api/okaeshi にまとめる
 */
export const OKAESHI_SQL = `
CREATE TABLE IF NOT EXISTS okaeshi_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'received',
  date TEXT NOT NULL,
  person TEXT NOT NULL,
  what TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'item',
  occasion TEXT,
  return_state TEXT,
  return_what TEXT,
  returned_on TEXT,
  memo TEXT,
  amount INTEGER,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_okaeshi_date ON okaeshi_records(date);
CREATE INDEX IF NOT EXISTS idx_okaeshi_person ON okaeshi_records(person);
`;

/** 表を作り、後から足した欄を足す(v164 の表には amount が無い) */
export function setupOkaeshi(sqlite: Database.Database) {
  sqlite.exec(OKAESHI_SQL);
  const cols = sqlite.prepare("PRAGMA table_info(okaeshi_records)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "amount")) sqlite.exec("ALTER TABLE okaeshi_records ADD COLUMN amount INTEGER");
}
