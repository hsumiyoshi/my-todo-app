/**
 * 13回目のレビュー対応のテスト。
 * 12回目の判定は台帳の中では効いていた。AIに届く形(届け先・再開の印)と、差し戻しの扱いの抜けを固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import {
  addComment,
  claimTask,
  completeTask,
  createTask,
  deleteTask,
  getTask,
  listNeedsResponse,
  reviewTask,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
function spreadLogs(id: string) {
  const rows = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all().sort((a, b) => a.id - b.id);
  rows.forEach((r, i) => getDb().update(activityLog).set({ createdAt: ago(5 - i / 60) }).where(eq(activityLog.id, r.id)).run());
}

test("人間担当を手伝うAIが質問しても、回答の後は質問したAIの占有で作業中へ戻る", () => {
  const t = createTask({ title: "人間の Todo を手伝う", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  const q = askQuestion(t.id, "どちら?", undefined, AI1);
  answerQuestion(q.id, "A", "human");
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.claimedBy, AI1);
  // 取り下げでも同じ
  const u = createTask({ title: "取り下げ", status: "todo" }, "human");
  claimTask(u.id, AI1);
  updateTask(u.id, { status: "doing" }, AI1);
  askQuestion(u.id, "?", undefined, AI1);
  const back = updateTask(u.id, { status: "todo" }, AI1)!;
  assert.equal(back.status, "doing");
  assert.equal(back.claimedBy, AI1);
  assert.ok(sessionView(AI1).buckets.inProgress.some((i) => i.id === u.id));
  // 人間が自分で作業中にしていた物は、従来どおり占有を付けない
  const h = createTask({ title: "人間が作業中", status: "doing" }, "human");
  const hq = askQuestion(h.id, "?", undefined, AI1);
  answerQuestion(hq.id, "はい", "human");
  assert.equal(getTask(h.id)?.claimedBy, null);
});

test("差し戻しは人間の判断として数え、差し戻された自作を Backlog・人間担当へ逃がせない", () => {
  const t = createTask({ title: "自作", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "違う", "human");
  throwsWith(() => updateTask(t.id, { status: "backlog", scheduledDate: day(30) }, AI1), /動かせません/);
  assert.ok(sessionView(AI1).buckets.rejected.some((i) => i.id === t.id));
});

test("名指しの委任には、名指し以外のセッションは質問できない。質問者には回答が届く", () => {
  const t = createTask({ title: "B の名指し", status: "todo", assigneeType: "ai", assigneeId: "claude-code:beta" }, "human");
  throwsWith(() => askQuestion(t.id, "?", undefined, AI1), /名指し/);
  // 共有プールの委任に A が質問し、その後 B を名指しにしても、回答は A に届く
  const u = createTask({ title: "後から名指し", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(u.id, "?", undefined, AI1);
  updateTask(u.id, { assigneeId: "claude-code:beta" }, "human");
  answerQuestion(q.id, "はい", "human");
  assert.ok(sessionView(AI1).buckets.answered.some((i) => i.id === u.id));
});

test("検収待ちの完了への確認は、完了したセッションにだけ届く(人間担当の完了でも)", () => {
  const t = createTask({ title: "共有の完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  addComment(t.id, "2点目は?", "human");
  assert.ok(sessionView(AI1).buckets.needsResponse.some((i) => i.id === t.id));
  assert.ok(!sessionView(AI2).buckets.needsResponse.some((i) => i.id === t.id));

  const h = createTask({ title: "人間担当をAIが完了", status: "todo" }, "human");
  claimTask(h.id, AI1);
  updateTask(h.id, { status: "doing" }, AI1);
  completeTask(h.id, "やった", AI1);
  addComment(h.id, "どこを直した?", "human");
  assert.ok(listNeedsResponse().some((n) => n.task.id === h.id));
  assert.ok(sessionView(AI1).buckets.needsResponse.some((i) => i.id === h.id));
});

test("案内: 自作の Inbox・他者待ちから着手しようとしたら、自分で Todo へ出す方法を返す", () => {
  const t = createTask({ title: "自作の Inbox", assigneeType: "ai" }, AI1);
  throwsWith(() => updateTask(t.id, { status: "doing" }, AI1), /自分の起票なので/);
  const h = createTask({ title: "人間の Inbox", assigneeType: "ai" }, "human");
  throwsWith(() => updateTask(h.id, { status: "doing" }, AI1), /人間が Todo に出す/);
});

test("削除: 自作タスクに人間が質問の回答をしただけなら、AIは消せる", () => {
  const t = createTask({ title: "自作", status: "todo", assigneeType: "ai" }, AI1);
  const q = askQuestion(t.id, "要る?", undefined, AI1);
  answerQuestion(q.id, "要らない", "human");
  spreadLogs(t.id);
  assert.equal(deleteTask(t.id, AI1), true);
  // 人間がコメントした物は従来どおり消せない
  const u = createTask({ title: "自作", status: "todo", assigneeType: "ai" }, AI1);
  addComment(u.id, "残して", "human");
  throwsWith(() => deleteTask(u.id, AI1), /削除できる/);
});
