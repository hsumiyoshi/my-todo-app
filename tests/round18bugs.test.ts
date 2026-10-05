/**
 * 18回目のQAが見つけた台帳のバグの再現テスト。HEAD(7c6ff3d)ではすべて失敗する。直したら通る
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, getTask, revertStatus, reviewTask, silentHumanTurn, updateTask } from "../lib/tasks";
import { answerQuestion, answerViaCommentWithTask, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const spreadLogs = (id: string) => {
  const base = Date.now() - 600_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 1000).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};
const bucketOf = (me: string, id: string) => {
  const b = sessionView(me).buckets;
  for (const k of Object.keys(b) as (keyof typeof b)[]) {
    const it = b[k].find((v) => v.id === id);
    if (it) return { bucket: k, detail: it.detail ?? {} };
  }
  return null;
};

test("B1 選択肢「archive」(フォルダ名)は片付けと紛らわしいので断り、対象を書いた選択肢ならタスクを Archive しない", () => {
  const t = createTask({ title: "ログの移動", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  // 19回目から、片付けと紛らわしい選択肢は質問の受付で断る
  assert.throws(() => askQuestion(t.id, "ログはどのフォルダに移しますか?", ["archive", "tmp"], AI1), /紛らわしい/);
  const q = askQuestion(t.id, "ログはどのフォルダに移しますか?", ["ログを archive フォルダへ移す", "tmp"], AI1);
  answerQuestion(q.id, "ログを archive フォルダへ移す", "human");
  assert.notEqual(getTask(t.id)?.status, "archived");
});

test("B2 コメント欄の「Archive する」で重ねた質問ごと片付けて戻しても、片付けの取り消しの印を付ける", () => {
  const t = createTask({ title: "2問の片付け", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "続けるなら対象は?", undefined, AI1);
  answerViaCommentWithTask(t.id, "Archive する", "human");
  revertStatus(t.id, "human", "archived");
  assert.equal(silentHumanTurn(t.id).archiveReverted, true);
});

test("B3 回答の後に作業を再開して重ねて質問した物を人間が取り下げても、古い回答を回答済みに出し直さない", () => {
  const t = createTask({ title: "古い回答", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  answerQuestion(askQuestion(t.id, "形式は?", undefined, AI1).id, "CSV", "human");
  spreadLogs(t.id);
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "区切りは?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  assert.notEqual(bucketOf(AI1, t.id)?.bucket, "answered");
});

test("B4 取り下げの後にAIが作業して完了した物の差し戻しに、古い取り下げの印を添えない", () => {
  const t = createTask({ title: "古い取り下げ", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "形式は?", undefined, AI1);
  updateTask(t.id, { status: "doing" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "取り下げを確認。CSV で進めます", AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "列名が違う", "human");
  spreadLogs(t.id);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "rejected");
  assert.equal(it?.detail.withdrawnQuestion, undefined);
});

test("B5 status=todo で手放した後の人間の書き換えを、次のセッションの「着手後の書き換え」に数えない", () => {
  const t = createTask({ title: "手放した後の書き換え", status: "todo", assigneeType: "ai", acceptance: "A" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  updateTask(t.id, { acceptance: "B" }, "human");
  claimTask(t.id, AI2);
  updateTask(t.id, { status: "doing" }, AI2);
  spreadLogs(t.id);
  assert.equal(bucketOf(AI2, t.id)?.detail.changedFields, undefined);
});
