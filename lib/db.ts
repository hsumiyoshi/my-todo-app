import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

/**
 * 練習帳のデータベース。1日1行(days)に、問い・調子・「なぜ」・返りを持つ。
 * 録音は recordings に BLOB で持つ(バックアップをファイル1つに保つため)。
 * 要点(points)は、間隔をあけて言い直すための物。いつ出すかはセッションが決める
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS prefs (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS days (
  -- 日本の日付 YYYY-MM-DD
  date TEXT PRIMARY KEY,
  -- 今日の問い。セッションが前の晩までに用意する
  question TEXT NOT NULL,
  -- 材料の種類(work 仕事の専門 / book 名著 / news ニュース / other)
  material TEXT NOT NULL,
  -- 出典(URL や書名)
  source TEXT,
  -- 言い直す要点。要点そのものは画面に出さず、手がかり(何についての要点か)だけ出す
  recall_point_id INTEGER REFERENCES points(id),
  recall_cue TEXT,
  -- 調子(good / normal / tired)。tired の日は言い直しだけで終わる
  condition TEXT CHECK (condition IN ('good','normal','tired')),
  -- ready 問いが届いた → waiting_why 答えを送った → why_ready 「なぜ」が届いた
  --   → waiting_feedback 答えを送った → done 返りが届いた
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','waiting_why','why_ready','waiting_feedback','done')),
  why TEXT,
  -- 返り(JSON)。要点1行・日本語の指摘(3点まで)・使えた技法・話し方の数字・書き起こし
  feedback TEXT,
  prepared_at TEXT NOT NULL,
  answered_at TEXT,
  why_at TEXT,
  why_answered_at TEXT,
  feedback_at TEXT
);

CREATE TABLE IF NOT EXISTS recordings (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL REFERENCES days(date) ON DELETE CASCADE,
  -- recall 前の要点の言い直し / answer 今日の問いへの答え / why 「なぜ」への答え
  kind TEXT NOT NULL CHECK (kind IN ('recall','answer','why')),
  mime TEXT NOT NULL,
  duration_ms INTEGER,
  bytes INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL,
  -- 録り直すと置き換わる
  UNIQUE (date, kind)
);

CREATE TABLE IF NOT EXISTS points (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  -- 何についての要点か(言い直す時に画面に出す手がかり)
  cue TEXT NOT NULL,
  source_date TEXT NOT NULL,
  -- 次に言い直す日。セッションが返りを書く時に決める
  due TEXT NOT NULL,
  reviews INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS points_due ON points (due);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (db) return db;
  const file = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "renshu.db");
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  return db;
}

/** テスト用: 開いているデータベースを閉じて、次に開き直す */
export function resetDbForTests() {
  db?.close();
  db = null;
}
