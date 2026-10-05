/**
 * 19回目のレビュー対応のテスト。
 * 紛らわしい片付けの選択肢・否定の回答・コメント欄の片付けの宛先・手を引いた後の着手の時刻と更新日時・人間の着手の印を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, getTask, reviewTask, updateTask } from "../lib/tasks";
import { answerQuestion, answerViaCommentWithTask, askQuestion, questionsForTask } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r19a";
const AI2 = "ai:claude-code:r19b";
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};

test("片付けと紛らわしい選択肢(表記ゆれ・理由つき)は質問の受付で断り、正しい書き方を案内する", () => {
  const t = createTask({ title: "紛らわしい選択肢", status: "todo", assigneeType: "ai" }, "human");
  for (const o of ["Archiveする", "アーカイブする", "archive する", "Archive する(不要なので)", "archive"]) {
    assert.throws(() => askQuestion(t.id, "片付けますか?", [o, "続ける"], AI1), /「Archive する」とだけ/, o);
  }
  // 正しい書き方と、対象を書いた作業の選択肢は通す
  askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
});

test("「Archive する」を出した質問への「続ける(Archiveはしない)」には、片付けの印を付けない", () => {
  const t = createTask({ title: "否定の回答", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "続ける(Archiveはしない)", "human");
  const item = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.ok(item);
  assert.equal(item?.detail?.archiveRequested, undefined);
});

test("重ねた質問へのコメント欄の「Archive する」は、片付けを聞いた質問への回答にする", () => {
  const t = createTask({ title: "コメントの宛先", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "形式は yaml/json?", ["yaml", "json"], AI1);
  const archiveQ = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  const res = answerViaCommentWithTask(t.id, "Archive する", "human");
  assert.equal(res?.question.id, archiveQ.id);
  assert.equal(getTask(t.id)!.status, "archived");
});

test("片付け以外のコメントは、今までどおり最も古い質問への回答にする", () => {
  const t = createTask({ title: "コメントの宛先2", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const first = askQuestion(t.id, "形式は yaml/json?", ["yaml", "json"], AI1);
  askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  const res = answerViaCommentWithTask(t.id, "json で", "human");
  assert.equal(res?.question.id, first.id);
  assert.equal(questionsForTask(t.id).filter((q) => !q.answeredAt).length, 1);
});

test("差し戻しの後に別のセッションが claim して手を引いても、作業中に返していない指示を差し戻しの欄に残す", () => {
  const t = createTask({ title: "手を引いた後の差し戻し", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "認証ヘッダの例も入れて", "human");
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "例が無い", "human");
  claimTask(t.id, AI2);
  updateTask(t.id, { status: "todo" }, AI2);
  spreadLogs(t.id);
  const item = sessionView(AI2).buckets.rejected.find((i) => i.id === t.id);
  assert.deepEqual(item?.detail?.unansweredInstructions, ["認証ヘッダの例も入れて"]);
});

test("手を引いただけの更新は、更新日時と更新者を動かさない(名指しの24時間の起点をやり直さない)", () => {
  const t = createTask({ title: "手を引く更新日時", status: "todo", assigneeType: "ai", assigneeId: "claude-code:r19a" }, "human");
  claimTask(t.id, AI1);
  const before = getTask(t.id)!;
  updateTask(t.id, { status: "todo" }, AI1);
  const after = getTask(t.id)!;
  assert.equal(after.claimedBy, null);
  assert.equal(after.updatedAt, before.updatedAt);
  assert.equal(after.updatedBy, before.updatedBy);
});

test("人間が作業中にした印は、手伝いのAIのコメントで占有が延びても消えない", () => {
  const t = createTask({ title: "人間の着手の印", status: "todo" }, "human");
  claimTask(t.id, AI1);
  spreadLogs(t.id);
  updateTask(t.id, { status: "doing" }, "human");
  addComment(t.id, "途中経過です", AI1);
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.equal(item?.detail?.humanStarted, true);
});
