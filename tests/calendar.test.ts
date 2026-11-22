/**
 * 週・月のカレンダー(view=calendar)の母集合を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTask, listTasks, updateTask } from "../lib/tasks";

test("期間内のタイムブロック・予定日・締切のどれかがあるタスクを出し、期間外と Archive は出さない", () => {
  const block = createTask({ title: "cal-block", status: "todo", timeBlockStart: "2031-03-03T09:00:00", timeBlockEnd: "2031-03-03T10:00:00" }, "human");
  const sched = createTask({ title: "cal-sched", status: "backlog", scheduledDate: "2031-03-05" }, "human");
  const due = createTask({ title: "cal-due", status: "todo", dueDate: "2031-03-09" }, "human");
  const outside = createTask({ title: "cal-outside", status: "todo", scheduledDate: "2031-03-10" }, "human");
  const archived = createTask({ title: "cal-archived", status: "todo", scheduledDate: "2031-03-04" }, "human");
  updateTask(archived.id, { status: "archived" }, "human");
  const done = createTask({ title: "cal-done", status: "todo", timeBlockStart: "2031-03-09T23:30:00" }, "human");
  updateTask(done.id, { status: "done" }, "human");

  const ids = listTasks({ view: "calendar", from: "2031-03-03", to: "2031-03-09" }).map((t) => t.id);
  assert.ok(ids.includes(block.id), "タイムブロック");
  assert.ok(ids.includes(sched.id), "予定日");
  assert.ok(ids.includes(due.id), "締切");
  assert.ok(ids.includes(done.id), "期間の最終日の夜のタイムブロック・完了も記録として出す");
  assert.ok(!ids.includes(outside.id), "期間外");
  assert.ok(!ids.includes(archived.id), "Archive");
});

test("31回目: 期間の印の物は、始まりと終わりが表示の外でも、表示の日をまたげば出す。印の無い物と、外れた物は出さない", () => {
  const covering = createTask({ title: "cal-span-cover", status: "todo", scheduledDate: "2031-04-01", dueDate: "2031-04-20", span: true }, "human");
  const plain = createTask({ title: "cal-plain-cover", status: "todo", scheduledDate: "2031-04-01", dueDate: "2031-04-20" }, "human");
  const before = createTask({ title: "cal-span-before", status: "todo", scheduledDate: "2031-04-01", dueDate: "2031-04-06", span: true }, "human");
  const after = createTask({ title: "cal-span-after", status: "todo", scheduledDate: "2031-04-14", dueDate: "2031-04-20", span: true }, "human");
  const ids = listTasks({ view: "calendar", from: "2031-04-07", to: "2031-04-13" }).map((t) => t.id);
  assert.ok(ids.includes(covering.id), "週をまるごと覆う期間の物");
  assert.ok(!ids.includes(plain.id), "期間の印の無い物は、今までどおり日付が週に入る時だけ");
  assert.ok(!ids.includes(before.id), "週の前に終わる期間");
  assert.ok(!ids.includes(after.id), "週の後に始まる期間");
});
