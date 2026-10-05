/**
 * 22回目のQAで見つけたバグの再現テスト。d86650f ではすべて失敗し、BUG-1・2 は 53ef76f でも失敗していた。今はすべて通る
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { addComment, archiveRequestPending, claimTask, completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r22a";
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};
const ask = (id: string) => askQuestion(id, "もう不要では?", ["Archive する", "続ける"], AI1);

test("BUG-1a 差し戻し中の委任への「アーカイブして」は、差し戻しの欄でも聞き直しの印を付ける", () => {
  const t = createTask({ title: "1a", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "やり直して", "human");
  updateTask(t.id, { status: "doing" }, AI1);
  answerQuestion(ask(t.id).id, "アーカイブして", "human");
  spreadLogs(t.id);
  assert.equal(archiveRequestPending(t.id), true);
  const it = sessionView(AI1).buckets.rejected.find((v) => v.id === t.id);
  assert.ok(it, "差し戻しの欄に出る");
  assert.equal(it.detail?.archiveRequested, true);
});

test("BUG-1b 人間の作業中を手伝うAIへの「アーカイブして」は、作業中の欄でも聞き直しの印を付ける", () => {
  const t = createTask({ title: "1b", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  answerQuestion(ask(t.id).id, "アーカイブして", "human");
  spreadLogs(t.id);
  assert.equal(archiveRequestPending(t.id), true);
  const it = sessionView(AI1).buckets.inProgress.find((v) => v.id === t.id);
  assert.ok(it, "作業中の欄に出る(占有が戻る)");
  assert.equal(it.detail?.archiveRequested, true);
});

test("BUG-2 重ねた質問の残りをAIが取り下げても、先に答えた「アーカイブして」の印は消さない", () => {
  const t = createTask({ title: "2", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const q1 = ask(t.id);
  askQuestion(t.id, "形式は?", ["CSV", "JSON"], AI1);
  answerQuestion(q1.id, "アーカイブして", "human");
  spreadLogs(t.id);
  updateTask(t.id, { status: "todo" }, AI1);
  assert.equal(archiveRequestPending(t.id), true);
});

test("BUG-3 回答の後に重ねて片付けを頼むコメントでは、聞き直しの印を外さない", () => {
  const t = createTask({ title: "3", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(ask(t.id).id, "アーカイブして", "human");
  spreadLogs(t.id);
  addComment(t.id, "アーカイブしてください。もう要りません", "human");
  assert.equal(archiveRequestPending(t.id), true);
});
