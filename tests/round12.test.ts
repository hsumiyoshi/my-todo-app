/**
 * 12回目のレビュー対応のテスト。
 * 11回目の「人間の置き場」の判定が、回答・差し戻しの自動の移動でAIの自作タスクまで人間の物にしていた。
 * 届け先と着手の時刻の抜けも固定する
 */
import { placeOf } from "../lib/place";
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment,
  claimTask,
  completeTask,
  createTask,
  getTask,
  listNeedsResponse,
  releaseStaleAssignments,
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
const today = () => day(0);
const backdate = (id: string, f: Partial<{ updatedAt: string; claimedAt: string; createdAt: string }>) =>
  getDb().update(tasks).set(f).where(eq(tasks.id, id)).run();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
function spreadLogs(id: string) {
  const rows = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all().sort((a, b) => a.id - b.id);
  rows.forEach((r, i) => getDb().update(activityLog).set({ createdAt: ago(5 - i / 60) }).where(eq(activityLog.id, r.id)).run());
}

test("回答の自動の移動では、AIの自作タスクを人間の物にしない(差し戻しは人間の判断)", () => {
  const t = createTask({ title: "CI 待ち", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(t.id, { status: "waiting_ext", waitingFor: "CI" }, AI1);
  const q = askQuestion(t.id, "待ち続ける?", undefined, AI1);
  answerQuestion(q.id, "Todo に出して", "human");
  assert.equal(placeOf(getTask(t.id)!), "waiting_ext");
  // 回答で戻った後も、自分の起票なので自分で Todo へ出せる
  assert.equal(updateTask(t.id, { status: "todo" }, AI1)?.status, "todo");

  const r = createTask({ title: "自作の差し戻し", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(r.id, { status: "doing" }, AI1);
  completeTask(r.id, "やった", AI1);
  reviewTask(r.id, "reject", "違う", "human");
  // 差し戻しは人間の判断として数える(13回目から)。差し戻された自作を Backlog へ逃がせない。やり直しはできる
  throwsWith(() => updateTask(r.id, { status: "backlog", scheduledDate: day(3) }, AI1), /動かせません/);
  assert.equal(updateTask(r.id, { status: "doing" }, AI1)?.status, "doing");

  // 人間が手で動かした時は、従来どおり人間の物
  const h = createTask({ title: "人間が動かした", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(h.id, { status: "backlog" }, "human");
  throwsWith(() => updateTask(h.id, { status: "todo" }, AI1), /動かせません/);
});

test("差し戻し: 先送り中のAIの完了は、今日に寄せてやり直しの欄に出す", () => {
  const t = createTask({ title: "来週の委任", status: "todo", assigneeType: "ai", scheduledDate: day(5) }, "human");
  updateTask(t.id, { scheduledDate: today() }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  updateTask(t.id, { scheduledDate: day(5) }, "human");
  completeTask(t.id, "早めにやった", AI1);
  reviewTask(t.id, "reject", "違う", "human");
  assert.equal(getTask(t.id)?.scheduledDate, today());
  assert.ok(sessionView(AI1).buckets.rejected.some((i) => i.id === t.id));
});

test("読み落とし: 質問と回答をはさんだ同じ作業の中の補足も知らせる", () => {
  const t = createTask({ title: "回答の後の補足", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const q = askQuestion(t.id, "どちら?", undefined, AI1);
  answerQuestion(q.id, "A", "human");
  addComment(t.id, "それとテストも足して", "human");
  updateTask(t.id, { status: "doing" }, AI1);
  spreadLogs(t.id);
  assert.equal(completeTask(t.id, "Aでやった", AI1)?.unreadHumanComment, "それとテストも足して");
});

test("起票: assigneeId を空文字で明示したら名指しなし(共有プール)。省略したら起票者", () => {
  const pool = createTask({ title: "共有プールへ", status: "todo", assigneeType: "ai", assigneeId: "" }, AI1);
  assert.equal(pool.assigneeId, null);
  assert.ok(sessionView(AI2).buckets.delegatedTodo.some((i) => i.id === pool.id));
  const mine = createTask({ title: "自分の分", status: "todo", assigneeType: "ai" }, AI1);
  assert.equal(mine.assigneeId, "claude-code:alpha");
});

test("取り下げ: 人間担当の作業中への質問を取り下げると、作業中へ戻し、AIの占有は付けない", () => {
  const t = createTask({ title: "人間が作業中", status: "doing" }, "human");
  askQuestion(t.id, "?", undefined, AI1);
  const back = updateTask(t.id, { status: "todo" }, AI1)!;
  assert.equal(back.status, "doing");
  assert.equal(back.claimedBy, null);
});

test("検収待ちの完了への人間の確認は、返信待ちに出す(承認後は出さない)", () => {
  const t = createTask({ title: "報告への質問", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  addComment(t.id, "2点目はどういう意味?", "human");
  assert.ok(listNeedsResponse().some((n) => n.task.id === t.id));
  const item = sessionView(AI1).buckets.needsResponse.find((i) => i.id === t.id);
  assert.equal(item?.detail?.awaitingReview, true);
  assert.equal(item?.detail?.canStart, false);
  reviewTask(t.id, "approve", undefined, "human");
  addComment(t.id, "ありがとう", "human");
  assert.ok(!listNeedsResponse().some((n) => n.task.id === t.id));
});

test("占有切れ: AIが作業中にした人間担当は Todo へ戻す。人間が作業中にした物は残す", () => {
  const t = createTask({ title: "AIが始めた", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  backdate(t.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  assert.equal(getTask(t.id)?.status, "todo");
  assert.equal(getTask(t.id)?.claimedBy, null);

  const h = createTask({ title: "人間が始めた", status: "doing" }, "human");
  claimTask(h.id, AI1);
  backdate(h.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  assert.equal(getTask(h.id)?.status, "doing");
});

test("案内: 自作タスクの claim 拒否は自分で Todo へ出す方法を、人間の完了は人間の物と伝える。状態名は日本語", () => {
  const own = createTask({ title: "自作の Backlog", status: "backlog", assigneeType: "ai" }, AI1);
  throwsWith(() => claimTask(own.id, AI1), /update_task で status=todo/);
  const done = createTask({ title: "人間の完了", status: "todo" }, "human");
  updateTask(done.id, { status: "done" }, "human");
  throwsWith(() => updateTask(done.id, { status: "todo" }, AI1), /人間が完了/);
  const d = createTask({ title: "完了後", status: "todo", assigneeType: "ai" }, "human");
  updateTask(d.id, { status: "doing" }, AI1);
  completeTask(d.id, "やった", AI1);
  throwsWith(() => askQuestion(d.id, "?", undefined, AI1), /報告済み/);
});

test("返信待ち: 他者待ちのAI委任へのコメントは、着手できない印を付ける", () => {
  const t = createTask({ title: "返事待ちの委任", status: "waiting_ext", waitingFor: "ベンダー", assigneeType: "ai" }, "human");
  addComment(t.id, "催促しておいて", "human");
  const item = sessionView(AI1).buckets.needsResponse.find((i) => i.id === t.id);
  assert.equal(item?.detail?.canStart, false);
});

test("起票: AIは相手の無い他者待ちを起票できない", () => {
  throwsWith(() => createTask({ title: "相手なし", status: "waiting_ext", assigneeType: "ai" }, AI1), /waitingFor/);
  assert.ok(createTask({ title: "相手あり", status: "waiting_ext", waitingFor: "CI", assigneeType: "ai" }, AI1));
});
