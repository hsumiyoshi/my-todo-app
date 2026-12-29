/**
 * 古い形式の DB(本番で動いている台帳)から起動した時の移行を確かめる。
 * 移行は本番の DB に一度だけ効くので、壊れても新しい DB のテストでは気づけない
 * (7回目のレビューで、移行の行をわざと壊しても全テストが通った)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import Database from "better-sqlite3";
import { tempDir } from "./tmpdir";

const dir = tempDir("todo-migration-");
const dbPath = path.join(dir, "old.db");
process.env.DATABASE_PATH = dbPath;

/** v64 時点の形: seq・占有・担当AI・繰り返しの列が無く、質問に前の置き場が無く、コメントに種類が無い */
function buildOldDb() {
  const old = new Database(dbPath);
  old.exec(`
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT,
      status TEXT NOT NULL DEFAULT 'inbox', due_date TEXT, scheduled_date TEXT,
      time_block_start TEXT, time_block_end TEXT, estimate_min INTEGER, actual_min INTEGER,
      project TEXT, tags TEXT, priority INTEGER, parent_id TEXT, acceptance TEXT, links TEXT,
      assignee_type TEXT NOT NULL DEFAULT 'human', waiting_for TEXT, sort_order REAL,
      created_by TEXT NOT NULL, updated_by TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT
    );
    CREATE TABLE activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, actor TEXT NOT NULL,
      action TEXT NOT NULL, detail TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, asked_by TEXT NOT NULL,
      text TEXT NOT NULL, options TEXT, answer TEXT, answered_by TEXT, answered_at TEXT,
      created_at TEXT NOT NULL
    );
    -- #1261 の前の、受付の費用の記録(誰が使ったかの source が無い)
    CREATE TABLE chat_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, conversation_id INTEGER, model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL,
      cache_write_tokens INTEGER NOT NULL, cost_usd REAL NOT NULL
    );
    -- #1754 の前の、今の詰まり(誰が決めたかの set_by と、訳の why が無い)
    CREATE TABLE chief_bottlenecks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, plan_key TEXT NOT NULL, plan_title TEXT NOT NULL, task_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', set_at TEXT NOT NULL, ended_at TEXT, quiet_at TEXT
    );
    INSERT INTO chief_bottlenecks (plan_key, plan_title, task_id, set_at) VALUES ('parent:x', '旧 計画', 't-old-1', '2026-12-01T00:00:00.000Z');
  `);
  old
    .prepare("INSERT INTO chat_usage (at, conversation_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd) VALUES (?, 1, 'claude-opus-5-5', 1, 1, 0, 0, 0.5)")
    .run("2026-12-01T00:00:00.000Z");
  const at = "2026-09-01T00:00:00.000Z";
  const task = old.prepare(
    "INSERT INTO tasks (id, title, status, assignee_type, created_by, updated_by, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  );
  task.run("t-old-1", "旧 次にやる", "next", "human", "human", "human", at, at, null);
  task.run("t-old-2", "旧 AI 完了", "done", "ai", "ai:claude-code:x", "ai:claude-code:x", at, at, at);
  task.run("t-old-3", "旧 いつか", "someday", "human", "human", "human", at, at, null);
  const log = old.prepare("INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)");
  const comment = (text: string, actor = "human") => log.run("t-old-1", actor, "comment", JSON.stringify({ text }), at);
  comment("📝 週次レビューで「このまま」と判断");
  comment("🔓 担当AI ai:x が24時間着手しなかったため、共有プールに戻した", "system");
  comment("💬 回答: (取り下げ) 状態を手で todo に変えたため、未回答の質問1件を閉じた");
  comment("🔙 差し戻し: 数字が違う");
  comment("✅ 完了報告\n直した", "ai:claude-code:x");
  comment("💬 回答: Aで\n(質問: どちら?)");
  comment("📅 来週の打ち合わせまでに資料を見ておいて");
  comment("ふつうの指示");
  log.run("t-old-2", "ai:claude-code:x", "status_change", JSON.stringify({ from: "doing", to: "done" }), at);
  old.prepare("INSERT INTO questions (task_id, asked_by, text, created_at) VALUES (?, ?, ?, ?)").run(
    "t-old-1",
    "ai:claude-code:x",
    "どちら?",
    at
  );
  old.close();
}

test("古い形式の DB を開くと、列・状態・コメントの種類が今の形に揃う", async () => {
  buildOldDb();
  const { getDb } = await import("../lib/db");
  const { getTask, createTask } = await import("../lib/tasks");
  const db = getDb();

  // 旧ステータスの読み替え
  assert.equal(getTask("t-old-1")!.status, "todo");
  assert.equal(getTask("t-old-3")!.status, "backlog");
  // 追加した列: seq は挿入順、完了者は履歴から復元、旧 AI 委任は現場セッションの担当
  assert.deepEqual(
    ["t-old-1", "t-old-2", "t-old-3"].map((id) => getTask(id)!.seq),
    [1, 2, 3]
  );
  // 選ぶ前のAIの完了(検収の記録なし)は、報告待ち(作業中 + 報告の印)に移す(#459)
  assert.equal(getTask("t-old-2")!.status, "doing");
  assert.equal(getTask("t-old-2")!.reportedBy, "ai:claude-code:x");
  assert.equal(getTask("t-old-2")!.completedBy, null);
  assert.equal(getTask("t-old-2")!.claimedBy, null);
  assert.equal(getTask("t-old-2")!.assigneeId, "claude-code:haruki");
  // 番号の払い出しは既存の続きから
  assert.equal(createTask({ title: "移行後の新規" }, "human").seq, 4);

  // 質問の前の置き場の列
  const sqlite = (db as unknown as { $client: Database.Database }).$client;
  const qcols = (sqlite.prepare("PRAGMA table_info(questions)").all() as { name: string }[]).map((c) => c.name);
  assert.ok(qcols.includes("prev_status") && qcols.includes("prev_waiting_for"));

  // 受付の費用の記録に source(#1261)。前の行は受付(chat)の物
  const usage = sqlite.prepare("SELECT source FROM chat_usage").all() as { source: string }[];
  assert.deepEqual(usage, [{ source: "chat" }]);

  // 今の詰まりの、決めた人と訳(#1754)。前の行は、人間が決めた物
  const neck = sqlite.prepare("SELECT set_by, why, status FROM chief_bottlenecks").all();
  assert.deepEqual(neck, [{ set_by: "human", why: null, status: "active" }]);

  // 最後に動いた(#1831)は、履歴から埋める。最後の記録が同じ時刻なら後の物、履歴の無いタスクは作った時刻
  const moved = (id: string) => sqlite.prepare("SELECT moved_at AS at, moved_by AS by, moved_what AS what FROM tasks WHERE id = ?").get(id);
  const at = "2026-09-01T00:00:00.000Z";
  assert.deepEqual(moved("t-old-1"), { at, by: "human", what: "コメント" });
  assert.deepEqual(moved("t-old-2"), { at, by: "ai:claude-code:x", what: "完了" });
  assert.deepEqual(moved("t-old-3"), { at, by: "human", what: "作成" });

  // コメントの種類: 本文の接頭辞から一度だけ付ける。人間の 📅 で始まる指示は会話のまま
  const kinds = (
    sqlite
      .prepare("SELECT json_extract(detail, '$.text') AS text, json_extract(detail, '$.kind') AS kind FROM activity_log WHERE action = 'comment' ORDER BY id")
      .all() as { text: string; kind: string | null }[]
  ).map((r) => [r.text.slice(0, 8), r.kind]);
  assert.deepEqual(kinds, [
    ["📝 週次レビュ", "note"],
    ["🔓 担当AI ", "note"],
    ["💬 回答: (", "withdraw"],
    ["🔙 差し戻し:", "reject"],
    ["✅ 完了報告\n直", "report"],
    ["💬 回答: A", "answer"],
    ["📅 来週の打ち", null],
    ["ふつうの指示", null],
  ]);
});

test("移行は一度きり: 開き直しても、後から書いた種類なしのコメントを塗り替えない", async () => {
  const { getDb } = await import("../lib/db");
  const sqlite = (getDb() as unknown as { $client: Database.Database }).$client;
  sqlite
    .prepare("INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)")
    .run("t-old-1", "human", "comment", JSON.stringify({ text: "📝 週次レビューで、という言葉を含む普通のメモ" }), new Date().toISOString());
  // 別の接続で開き直す(再起動に相当)
  const g = globalThis as unknown as { __todoDb?: unknown };
  delete g.__todoDb;
  const reopened = (await import("../lib/db")).getDb() as unknown as { $client: Database.Database };
  const last = reopened.$client
    .prepare("SELECT json_extract(detail, '$.kind') AS kind FROM activity_log WHERE action = 'comment' ORDER BY id DESC LIMIT 1")
    .get() as { kind: string | null };
  assert.equal(last.kind, null);
});
