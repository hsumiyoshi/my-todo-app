import type Database from "better-sqlite3";

/**
 * 言葉の表(#766)。どの AI も同じ意味で言葉を使うための表。
 * kb は、どの表の言葉か: "common"(共通。TODO アプリと AI の仕事の言葉)か、AI のセッション名(claude-code:haruki など。その AI の持ち場の言葉)。
 * status は approved(人間が承認した・人間が書いた)か draft(AI の案。人間が承認するまで、AI には届かない)。
 * 直す案(すでにある言葉の書き換え)は、replaces_id に直す先の言葉を持つ。
 * タスクの台帳とは別に持ち、この区画の物は lib/glossary・app/glossary・app/api/glossary にまとめる
 */
export const GLOSSARY_SQL = `
CREATE TABLE IF NOT EXISTS glossary_terms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kb TEXT NOT NULL,
  term TEXT NOT NULL,
  means TEXT NOT NULL,
  not_means TEXT,
  example TEXT,
  former TEXT,
  status TEXT NOT NULL,
  replaces_id INTEGER,
  reason TEXT,
  proposed_by TEXT,
  proposed_at TEXT,
  approved_by TEXT,
  approved_at TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_glossary_approved ON glossary_terms(kb, term) WHERE status = 'approved';
CREATE INDEX IF NOT EXISTS idx_glossary_status ON glossary_terms(status);
`;

export function setupGlossary(sqlite: Database.Database) {
  sqlite.exec(GLOSSARY_SQL);
}
