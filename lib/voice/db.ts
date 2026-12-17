import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrateLegacyOmi } from "./omiConversation";

/**
 * 聞き取り(#398)のデータベース。会話の全文を、タスクの台帳(todo.db)とは別のファイル(voice.db)に置く。
 * 全文には金額や番号も入りうる。タスクの台帳に金額を置かない決まりを守るため、ファイルごと分けた(人間が「専用のDBまたはテーブル」と選んだ)
 * Omi が作った要約(#813)も、会話の中身なので同じファイルに置く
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
CREATE TABLE IF NOT EXISTS voice_digests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  text TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_digest_period ON voice_digests(kind, period_start);
CREATE TABLE IF NOT EXISTS voice_omi_summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  omi_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  title TEXT,
  overview TEXT,
  emoji TEXT,
  category TEXT,
  action_items TEXT,
  events TEXT,
  apps TEXT,
  received_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_omi_id ON voice_omi_summaries(omi_id);
CREATE INDEX IF NOT EXISTS idx_voice_omi_time ON voice_omi_summaries(started_at, finished_at);
CREATE TABLE IF NOT EXISTS voice_omi_deleted (
  omi_id TEXT PRIMARY KEY,
  deleted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS voice_handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  area TEXT NOT NULL,
  text TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_handoff_day ON voice_handoffs(day, area);
CREATE TABLE IF NOT EXISTS voice_deleted_spans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  deleted_at TEXT NOT NULL
);
`;

/**
 * 後から足した列。作り済みの voice.db にも足す
 * - keep・note_ids: #398 の利活用
 * - omi_id・source・merged_into・omi_text・created_at: #1131。Omi の会話1つを1件にする(lib/voice/omiConversation.ts)
 *   source は live(話すそばの文字起こしで作った下書き)か omi(Omi の会話)。merged_into は、下書きを取り込んだ Omi の会話。
 *   omi_text は全文の出どころ(1: Omi の全文 / 0: まだ無い・下書きから移した文 / -1: Omi に全文が無かった)。
 *   created_at は、こちらに届いた時刻(始まりの時刻は録った時刻なので、後から届いた会話の新着を数えるのに使う)
 */
const ADDED_COLUMNS: [string, string][] = [
  ["keep", "INTEGER NOT NULL DEFAULT 0"],
  ["note_ids", "TEXT"],
  ["omi_id", "TEXT"],
  ["source", "TEXT NOT NULL DEFAULT 'live'"],
  ["merged_into", "INTEGER"],
  ["omi_text", "INTEGER NOT NULL DEFAULT 0"],
  ["created_at", "TEXT"],
];

function addColumns(sqlite: Database.Database) {
  const have = new Set((sqlite.prepare("PRAGMA table_info(voice_conversations)").all() as { name: string }[]).map((c) => c.name));
  for (const [name, type] of ADDED_COLUMNS) {
    if (!have.has(name)) sqlite.exec(`ALTER TABLE voice_conversations ADD COLUMN ${name} ${type}`);
  }
  // 列を足した後でないと作れない索引
  sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_conv_omi ON voice_conversations(omi_id) WHERE omi_id IS NOT NULL");
}

export type VoiceDb = BetterSQLite3Database<Record<string, never>> & { $client: Database.Database };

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
    // 書けたと返した物は、その場でボリュームに届ける(#1500。理由は lib/db.ts)
    sqlite.pragma("synchronous = FULL");
    // 読み込み置き場は 1MB、WAL は 1MB まで縮める(lib/db.ts と同じ理由。#457)
    sqlite.pragma("cache_size = -1000");
    sqlite.pragma("journal_size_limit = 1048576");
    sqlite.exec(VOICE_SQL);
    addColumns(sqlite);
    const db = drizzle(sqlite);
    // 前の作り(#813)で残した Omi の要約を、Omi の会話の1件に直す(1回だけ。#1131)
    migrateLegacyOmi(db);
    g.__voiceDb = db;
  }
  return g.__voiceDb;
}

/** 止める時に、開いていれば閉じる(#1500。lib/shutdown.ts が呼ぶ) */
export function closeVoiceDb(): void {
  const db = g.__voiceDb;
  if (!db) return;
  g.__voiceDb = undefined;
  db.$client.close();
}
