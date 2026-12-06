import type Database from "better-sqlite3";

/**
 * 今日の3つ(#730)の表。1日の記録と、今週・今年の目標。
 * 人間の画面だけが読み書きする(週次レビューの答えと同じ。AI の鍵では読めない)。
 * 決まり(案の作り方・夜の行き先・先週の結果)は lib/todayThree.ts、読み書きは lib/three/store.ts
 */
export const THREE_SQL = `
-- 1日の記録。日付は朝4時で区切る(0時を過ぎても、4時までは前の日。lib/todayThree.ts の dayOf)
CREATE TABLE IF NOT EXISTS day_plans (
  date TEXT PRIMARY KEY,
  picks TEXT NOT NULL DEFAULT '[]',
  decided_at TEXT,
  closed_at TEXT,
  dumps TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
-- 今週・今年の目標。テーマごとに1つ。週は日曜の日付(#1164。前は月曜)、年は "2026"
CREATE TABLE IF NOT EXISTS goals (
  kind TEXT NOT NULL,
  period TEXT NOT NULL,
  category TEXT NOT NULL,
  text TEXT NOT NULL,
  task_id TEXT,
  plan TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, period, category)
);
`;

export function setupThree(sqlite: Database.Database) {
  sqlite.exec(THREE_SQL);
  // #1164: 今週の目標の週を、月曜始まりから日曜始まりに変えた。月曜の日付で残した目標を、その前の日曜へ移す
  // (月曜〜日曜の週の目標は、ほぼ重なる日曜〜土曜の週の目標になる)。日曜の物は動かないので、何度動かしても同じ
  sqlite.exec(`UPDATE OR IGNORE goals SET period = date(period, '-1 day') WHERE kind = 'week' AND strftime('%w', period) = '1'`);
}
