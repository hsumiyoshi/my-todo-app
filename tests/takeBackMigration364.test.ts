/**
 * #364 の移行: 台帳が回答で担当を戻すようになる前に「自分でやる」と答えた物(#363 など)を、起動の時に一度だけ人間担当に戻す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";

const AT = "2026-10-27T13:00:00.000Z";
const ANSWERED = "2026-10-27T13:13:00.000Z";

test("移行: 最新の回答が「自分でやる」で、AI 担当のまま残った物だけを戻す", () => {
  const db = getDb();
  const task = (id: string, status = "todo") =>
    db.run(sql`INSERT INTO tasks (id, title, status, assignee_type, assignee_id, claimed_by, claimed_at, created_by, updated_by, created_at, updated_at)
      VALUES (${id}, ${id}, ${status}, 'ai', 'claude-code:haruki', 'ai:claude-code:haruki', ${AT}, 'human', 'human', ${AT}, ${AT})`);
  const question = (taskId: string, options: string[], answer: string, answeredAt = ANSWERED) =>
    db.run(sql`INSERT INTO questions (task_id, asked_by, text, options, answer, answered_by, answered_at, created_at)
      VALUES (${taskId}, 'ai:claude-code:haruki', '担当を戻しますか', ${JSON.stringify(options)}, ${answer}, 'human', ${answeredAt}, ${AT})`);
  const OPTS = ["自分でやる（担当を戻す）", "下書きを直してほしい", "Archive する"];

  task("m-take");
  question("m-take", OPTS, "自分でやる（担当を戻す）");
  task("m-doing", "doing");
  question("m-doing", ["自分でやる", "続ける"], "自分でやる");
  task("m-other");
  question("m-other", OPTS, "下書きを直してほしい");
  task("m-content");
  question("m-content", ["案A", "案B"], "自分でやる");
  // 後で別の質問に答えた(最新の回答は「自分でやる」でない)
  task("m-later");
  question("m-later", OPTS, "自分でやる");
  question("m-later", ["案A", "案B"], "案A", "2026-10-27T14:00:00.000Z");
  // 回答の後に、人間が自分で担当を AI にし直した
  task("m-human");
  question("m-human", OPTS, "自分でやる");
  db.run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES ('m-human', 'human', 'update', '{"assigneeType":"ai"}', '2026-10-27T13:20:00.000Z')`);
  task("m-done", "done");
  question("m-done", OPTS, "自分でやる");

  // 移行の印を消して、起動し直す
  db.run(sql`DELETE FROM meta WHERE key = 'take_back_answers_v364'`);
  (globalThis as unknown as { __todoDb?: unknown }).__todoDb = undefined;
  const again = getDb();
  const row = (id: string) =>
    again.get<{ assignee_type: string; assignee_id: string | null; claimed_by: string | null; status: string }>(
      sql`SELECT assignee_type, assignee_id, claimed_by, status FROM tasks WHERE id = ${id}`
    )!;
  assert.deepEqual(row("m-take"), { assignee_type: "human", assignee_id: null, claimed_by: null, status: "todo" });
  assert.deepEqual(row("m-doing"), { assignee_type: "human", assignee_id: null, claimed_by: null, status: "todo" }, "AIの作業中は Todo へ");
  for (const id of ["m-other", "m-content", "m-later", "m-human", "m-done"]) assert.equal(row(id).assignee_type, "ai", id);
  const log = again.get<{ actor: string; detail: string }>(sql`SELECT actor, detail FROM activity_log WHERE task_id = 'm-take' ORDER BY id DESC LIMIT 1`)!;
  assert.equal(log.actor, "system");
  assert.match(log.detail, /take_back_v364/);
  // 一度きり: 印が付いた後は、同じ形の物が増えても触らない
  task("m-next");
  question("m-next", OPTS, "自分でやる");
  (globalThis as unknown as { __todoDb?: unknown }).__todoDb = undefined;
  assert.equal(
    getDb().get<{ assignee_type: string }>(sql`SELECT assignee_type FROM tasks WHERE id = 'm-next'`)!.assignee_type,
    "ai"
  );
});
