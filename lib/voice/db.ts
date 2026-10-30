import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

/**
 * 聞き取り(#398)のデータベース。会話の全文を、タスクの台帳(todo.db)とは別のファイル(voice.db)に置く。
 * 全文には金額や番号も入りうる。タスクの台帳に金額を置かない決まりを守るため、ファイルごと分けた(人間が「専用のDBまたはテーブル」と選んだ)
 */

export const VOICE_SQL = `
CREATE TABLE IF NOT EXISTS voice_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state TEXT NOT NULL DEFAULT 'open',
  started_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  chars INTEGER NOT NULL DEFAULT 0,
  title TEXT,
  summary TEXT,
  task_ids TEXT,
  processed_by TEXT,
  processed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_voice_conv_state ON voice_conversations(state);
CREATE TABLE IF NOT EXISTS voice_segments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  omi_id TEXT,
  text TEXT NOT NULL,
  speaker TEXT,
  is_user INTEGER NOT NULL DEFAULT 0,
  start_sec REAL,
  end_sec REAL,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_voice_seg_conv ON voice_segments(conversation_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_seg_omi ON voice_segments(omi_id) WHERE omi_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS voice_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

type VoiceDb = BetterSQLite3Database<Record<string, never>>;

const g = globalThis as unknown as { __voiceDb?: VoiceDb };

/** 置き場所: VOICE_DATABASE_PATH、無ければタスクの台帳と同じフォルダの voice.db */
export function voiceDbPath(): string {
  if (process.env.VOICE_DATABASE_PATH) return process.env.VOICE_DATABASE_PATH;
  const todo = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "todo.db");
  return path.join(path.dirname(todo), "voice.db");
}

export function getVoiceDb(): VoiceDb {
  if (!g.__voiceDb) {
    const p = voiceDbPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const sqlite = new Database(p);
    sqlite.pragma("journal_mode = WAL");
    sqlite.exec(VOICE_SQL);
    g.__voiceDb = drizzle(sqlite);
  }
  return g.__voiceDb;
}
