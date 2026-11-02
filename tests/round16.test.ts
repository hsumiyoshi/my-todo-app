/**
 * 16回目のレビュー対応のテスト。
 * 回答で戻した占有が回答を隠さないこと、差し戻しの前の指摘、人間が引き取った差し戻し、
 * 「Archive する」の行き止まり、名指しの日課の「来た」の数え方を固定する
 */
import "./setup";
import { reportAndApprove } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, questions, tasks } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, getTask, reviewTask, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};

test("人間の Todo を claim して質問したAIに、回答が届く(戻した占有で受け取り済みに見せない)", () => {
  const t = createTask({ title: "人間の Todo", status: "todo" }, "human");
  claimTask(t.id, AI1);
  answerQuestion(askQuestion(t.id, "?", undefined, AI1).id, "A", "human");
  const item = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.ok(item, "回答の欄に出る");
});

test("差し戻しの直前に書いた指摘も、差し戻しの欄に添える", () => {
  const t = createTask({ title: "指摘", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  addComment(t.id, "見出しの色が違う", "human");
  reviewTask(t.id, "reject", "コメント参照", "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.rejected.find((i) => i.id === t.id);
  assert.equal(item?.detail?.humanComment, "見出しの色が違う");
});

test("人間担当の差し戻しを人間が自分で作業中にしたら、完了したAIのやり直しに出さない", () => {
  const t = createTask({ title: "人間が引き取る", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "やり直し", "human");
  assert.ok(sessionView(AI1).buckets.rejected.some((i) => i.id === t.id));
  updateTask(t.id, { status: "doing" }, "human");
  spreadLogs(t.id);
  assert.ok(!sessionView(AI1).buckets.rejected.some((i) => i.id === t.id));
});

test("重ねた質問の1問目に「Archive する」と答えたら、残りの質問を取り下げて Archive する", () => {
  const t = createTask({ title: "重ねた質問", status: "todo", assigneeType: "ai" }, "human");
  const q1 = askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "続けるなら色は?", ["赤", "青"], AI1);
  answerQuestion(q1.id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
  const open = getDb().select().from(questions).where(and(eq(questions.taskId, t.id), isNull(questions.answeredAt))).all();
  assert.equal(open.length, 0);
});

test("名指しの日課で、戻した後に名指しのセッションが来て完了したら「来た」と数え、次回分の名指しを残す", () => {
  const db = getDb();
  const release = (id: string) =>
    db.insert(activityLog).values({ taskId: id, actor: "system", action: "release", detail: JSON.stringify({ releasedAssignee: "claude-code:alpha" }), createdAt: new Date().toISOString() }).run();
  const first = createTask({ title: "遅れて来る日課", status: "todo", assigneeType: "ai", assigneeId: "claude-code:alpha", recur: "day" }, "human");
  release(first.id);
  updateTask(first.id, { assigneeId: "" }, "system");
  updateTask(first.id, { status: "doing" }, AI1);
  reportAndApprove(first.id, AI1, "遅れたがやった");
  const second = db.select().from(tasks).where(eq(tasks.recurFrom, first.id)).get()!;
  release(second.id);
  updateTask(second.id, { assigneeId: "" }, "system");
  updateTask(second.id, { status: "done" }, "human");
  const third = db.select().from(tasks).where(eq(tasks.recurFrom, second.id)).get()!;
  assert.equal(third.assigneeId, "claude-code:alpha");
});

test("作業中の項目に添える発言は着手より後だけ。着手前の古いメモは出さない", () => {
  const t = createTask({ title: "古いメモ", status: "todo", assigneeType: "ai" }, "human");
  addComment(t.id, "古いメモ1", "human");
  addComment(t.id, "古いメモ2", "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "作業中の指示", "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.equal(item?.detail?.humanComment, "作業中の指示");
  assert.equal(item?.detail?.humanComments, undefined);
});

test("20件を超えた連投は、省いた件数を添える", () => {
  const t = createTask({ title: "大量の連投", status: "todo", assigneeType: "ai" }, "human");
  for (let i = 1; i <= 22; i++) addComment(t.id, `指示${i}`, "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.needsResponse.find((i) => i.id === t.id);
  assert.equal((item?.detail?.comments as string[]).length, 20);
  assert.equal(item?.detail?.omittedComments, 2);
});

test("作業中にして受け取った古い回答は、次の回答と一緒に並べない", () => {
  const t = createTask({ title: "回答2回", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "1問目", undefined, AI1).id, "答え1", "human");
  updateTask(t.id, { status: "doing" }, AI1);
  answerQuestion(askQuestion(t.id, "2問目", undefined, AI1).id, "答え2", "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.ok(item);
  assert.equal(item.detail?.answers, undefined, JSON.stringify(item.detail));
});

test("人間がAI担当の日課を自分で完了しても、自動承認はしない(AIの完了だけ)", () => {
  const t = createTask({ title: "AIの日課を人間が", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  assert.notEqual(getTask(t.id)?.reviewedBy, "policy:auto");
});

test("着手より前に人間が書き換えた欄は、作業中の書き換えとして知らせない", () => {
  const t = createTask({ title: "着手前の書き換え", status: "todo", assigneeType: "ai", acceptance: "A" }, "human");
  updateTask(t.id, { acceptance: "A と B" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.equal(item?.detail?.changedFields, undefined);
  assert.equal(completeTask(t.id, "やった", AI1)?.humanChangedFields, undefined);
});
