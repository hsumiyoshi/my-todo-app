import type Database from "better-sqlite3";

/**
 * AIのおすすめ(#401)の表。AIが出したリマインド・提案と、人間の答えを残す。
 * この区画の物は lib/suggest・app/suggest・app/api/suggestions にまとめる
 */
export const SUGGEST_SQL = `
CREATE TABLE IF NOT EXISTS suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch TEXT NOT NULL,
  kind TEXT NOT NULL,
  task_id TEXT,
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  step TEXT,
  state TEXT NOT NULL DEFAULT 'open',
  created_task_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  answered_at TEXT,
  notified_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_suggestions_state ON suggestions(state);
CREATE INDEX IF NOT EXISTS idx_suggestions_created ON suggestions(created_at);
`;

export function setupSuggest(sqlite: Database.Database) {
  sqlite.exec(SUGGEST_SQL);
}
