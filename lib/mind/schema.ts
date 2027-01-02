import type Database from "better-sqlite3";

/**
 * 枝の地図の写し(#1923)の表。本物の地図は my-todo の外の、本人だけのページにある。声の会話の AI が読み書きするために、写しを持つ。
 * タスクのデータベースとは別の区画で、物は lib/mind にまとめる(計画の「頭の地図」lib/mindMap.ts とは別の物)
 *
 * - mind_maps: 地図1枚。rev は、枝か頭(top)を1つ変えるたびに1ふえる
 * - mind_nodes: 枝1本。body はページの持つ欄の JSON(知らない欄も捨てない)。r は、最後に変わった時の rev
 * - mind_edits: 声で直した1回分。戻す・やり直すのに使う(地図ごとに新しい方から20回分)
 * - mind_devs: ページを開いた端末ごとの、いま開いている地図と、選んでいる枝の番号
 */
const MIND_SQL = `
CREATE TABLE IF NOT EXISTS mind_maps (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  top TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mind_nodes (
  map_id TEXT NOT NULL,
  id TEXT NOT NULL,
  u INTEGER NOT NULL,
  r INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (map_id, id)
);
CREATE INDEX IF NOT EXISTS idx_mind_nodes_r ON mind_nodes(map_id, r);
CREATE TABLE IF NOT EXISTS mind_edits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  map_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  key TEXT NOT NULL,
  said TEXT NOT NULL,
  text TEXT NOT NULL,
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  undone INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_mind_edits_map ON mind_edits(map_id, id);
CREATE TABLE IF NOT EXISTS mind_devs (
  dev TEXT PRIMARY KEY,
  cur TEXT,
  sel INTEGER,
  at INTEGER NOT NULL
);
`;

export const setupMind = (sqlite: Database.Database) => void sqlite.exec(MIND_SQL);
