import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

/**
 * 記録庫(#406)のデータベース。位置・決済・アプリ利用・健康・閲覧の記録を、タスクの台帳(todo.db)とは別のファイル(lifelog.db)に置く。
 * どれも私的な記録なので、聞き取り(voice.db)と同じくファイルごと分け、人間の画面だけが読む
 */

export const LIFELOG_SQL = `
CREATE TABLE IF NOT EXISTS lifelog_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  data TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lifelog_dedupe ON lifelog_events(dedupe_key);
CREATE INDEX IF NOT EXISTS idx_lifelog_day ON lifelog_events(day, at);
-- 週の集計は種類と時刻で引く(#457。日の索引では引けず、表を全部読んでいた)
CREATE INDEX IF NOT EXISTS idx_lifelog_kind ON lifelog_events(kind, at);
CREATE TABLE IF NOT EXISTS lifelog_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- 日ごとの天気(#497)。lat・lon は約10kmに丸めた、天気のサービスに聞いた位置。final = 1 は聞き直さない
CREATE TABLE IF NOT EXISTS lifelog_weather (
  day TEXT PRIMARY KEY,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  code INTEGER NOT NULL,
  tmax REAL,
  tmin REAL,
  precip REAL,
  final INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL
);
`;

type LifelogDb = BetterSQLite3Database<Record<string, never>> & { $client: Database.Database };

const g = globalThis as unknown as { __lifelogDb?: LifelogDb };

/** 置き場所: LIFELOG_DATABASE_PATH、無ければタスクの台帳と同じフォルダの lifelog.db */
export function lifelogDbPath(): string {
  if (process.env.LIFELOG_DATABASE_PATH) return process.env.LIFELOG_DATABASE_PATH;
  const todo = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "todo.db");
  return path.join(path.dirname(todo), "lifelog.db");
}

export function getLifelogDb(): LifelogDb {
  if (!g.__lifelogDb) {
    const p = lifelogDbPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const sqlite = new Database(p);
    sqlite.pragma("journal_mode = WAL");
    // 書けたと返した物は、その場でボリュームに届ける(#1500。理由は lib/db.ts)
    sqlite.pragma("synchronous = FULL");
    // 読み込み置き場は 1MB、WAL は 1MB まで縮める(lib/db.ts と同じ理由。#457)
    sqlite.pragma("cache_size = -1000");
    sqlite.pragma("journal_size_limit = 1048576");
    sqlite.exec(LIFELOG_SQL);
    g.__lifelogDb = drizzle(sqlite);
  }
  return g.__lifelogDb;
}

/** 止める時に、開いていれば閉じる(#1500。lib/shutdown.ts が呼ぶ) */
export function closeLifelogDb(): void {
  const db = g.__lifelogDb;
  if (!db) return;
  g.__lifelogDb = undefined;
  db.$client.close();
}
