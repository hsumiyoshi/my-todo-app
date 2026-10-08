/**
 * 13回目に QA が考えた壊し方(r13-mutants.mjs)のうち、素通りした物を塞ぐテスト。
 * 12回目に足した判定(占有の切れ目・取り下げの戻し・返信待ちの印・待ち相手の空白・削除の後始末・記録)の
 * 「許す側」と「境界」を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, questions, tasks } from "../lib/schema";
import {
  addComment, claimTask, completeTask, createTask, deleteTask, getTask, releaseStaleAssignments, updateTask, ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const backdate = (id: string, f: Partial<{ updatedAt: string; claimedAt: string; createdAt: string }>) =>
  getDb().update(tasks).set(f).where(eq(tasks.id, id)).run();
const backdateLogs = (id: string, at: string) =>
  getDb().update(activityLog).set({ createdAt: at }).where(eq(activityLog.taskId, id)).run();
const logsOf = (id: string, action: string) =>
  getDb().select().from(activityLog).where(and(eq(activityLog.taskId, id), eq(activityLog.action, action))).all();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

test("Q1 占有切れ: 人間が Todo から作業中へ動かした物は、AIの占有が切れても作業中のまま", () => {
  const t = createTask({ title: "人間が動かした", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  backdate(t.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  assert.equal(getTask(t.id)?.status, "doing");
  assert.equal(getTask(t.id)?.claimedBy, null);
});

test("Q2 読み落とし: 自動で Todo に戻された後、claim せずに完了しても前の作業中の指示を知らせる", () => {
  const t = createTask({ title: "戻された後の完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  backdateLogs(t.id, ago(40));
  addComment(t.id, "ログも見て", "human");
  getDb().update(activityLog).set({ createdAt: ago(35) }).where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "comment"))).run();
  backdate(t.id, { claimedAt: ago(40), updatedAt: ago(40) });
  releaseStaleAssignments();
  assert.equal(getTask(t.id)?.status, "todo");
  assert.equal(completeTask(t.id, "やった", AI1)?.unreadHumanComment, "ログも見て");
});

test("Q3 取り下げ: 人間の作業中へ戻す時は、占有も着手(claim)の記録も残さない", () => {
  const t = createTask({ title: "人間が作業中", status: "doing" }, "human");
  askQuestion(t.id, "?", undefined, AI1);
  const back = updateTask(t.id, { status: "doing" }, AI1)!;
  assert.equal(back.status, "doing");
  assert.equal(back.claimedBy, null);
  assert.equal(logsOf(t.id, "claim").length, 0);
});

test("Q4 取り下げ: 質問中に担当がAIへ変わった物は、AI担当の規則どおり Todo で再開する", () => {
  const t = createTask({ title: "途中でAI担当に", status: "doing" }, "human");
  askQuestion(t.id, "?", undefined, AI1);
  updateTask(t.id, { assigneeType: "ai" }, "human");
  assert.equal(updateTask(t.id, { status: "todo" }, AI1)?.status, "todo");
});

test("Q5 更新者: 占有中のAIが欄を変えたら、更新者と更新日時を動かす(占有の延長だけの時は動かさない)", () => {
  const t = createTask({ title: "占有中の編集", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const old = ago(1);
  backdate(t.id, { updatedAt: old, updatedBy: "human" } as never);
  const edited = updateTask(t.id, { description: "途中経過" }, AI1)!;
  assert.equal(edited.updatedBy, AI1);
  assert.ok(edited.updatedAt > old);
  backdate(t.id, { updatedAt: old });
  const renewed = updateTask(t.id, { status: "doing" }, AI1)!;
  assert.equal(renewed.updatedAt, old);
});

test("Q6 返信待ちの印: 占有の無い作業中には着手できる印を付け、Inbox・Backlog には付けない。検収待ちの印は完了だけ", () => {
  const doing = createTask({ title: "人間が作業中にした委任", status: "doing", assigneeType: "ai" }, "human");
  addComment(doing.id, "進めて", "human");
  const inbox = createTask({ title: "Inbox の委任", status: "inbox", assigneeType: "ai" }, "human");
  addComment(inbox.id, "どう思う?", "human");
  const backlog = createTask({ title: "Backlog の委任", status: "backlog", assigneeType: "ai" }, "human");
  addComment(backlog.id, "これも", "human");
  const todo = createTask({ title: "Todo の委任", status: "todo", assigneeType: "ai" }, "human");
  addComment(todo.id, "着手して", "human");
  const nr = sessionView(AI1).buckets.needsResponse;
  const find = (id: string) => nr.find((i) => i.id === id)?.detail;
  assert.equal(find(doing.id)?.canStart, true);
  assert.equal(find(todo.id)?.canStart, true);
  assert.equal(find(inbox.id)?.canStart, false);
  assert.equal(find(backlog.id)?.canStart, false);
  assert.equal(find(todo.id)?.awaitingReview, undefined);
  assert.equal(find(doing.id)?.awaitingReview, undefined);
});

test("Q7 他者待ちの相手: 空白だけの相手は起票でも更新でも断る", () => {
  throwsWith(() => createTask({ title: "空白の相手", status: "waiting_ext", waitingFor: "   ", assigneeType: "ai" }, AI1), /waitingFor/);
  const t = createTask({ title: "自作", status: "todo", assigneeType: "ai" }, AI1);
  throwsWith(() => updateTask(t.id, { status: "waiting_ext", waitingFor: " \n " }, AI1), /waitingFor/);
});

test("Q8 他者待ちの相手: 人間の他者待ちに、同じ状態を送り直しても断らない。相手の無い他者待ちは作れない", () => {
  // 24回目: 他者待ちは「Todo + 待ち相手」で持つので、相手の無い他者待ちは起票でも断る
  assert.throws(() => createTask({ title: "相手なし", status: "waiting_ext", assigneeType: "ai" }, "human"), /waitingFor/);
  const t = createTask({ title: "人間の他者待ち", status: "waiting_ext", waitingFor: "A社", assigneeType: "ai" }, "human");
  assert.equal(updateTask(t.id, { status: "waiting_ext", description: "memo" }, AI1)?.description, "memo");
  assert.equal(getTask(t.id)!.waitingFor, "A社");
});

test("Q9 削除: 回答済みの質問の回答は、削除で上書きしない", () => {
  const t = createTask({ title: "回答のある自作", status: "todo", assigneeType: "ai" }, AI1);
  const q = askQuestion(t.id, "AかBか", undefined, AI1);
  answerQuestion(q.id, "A", "human");
  // 人間の回答が付いても、AI自身の起票で人間の更新記録が無ければ消せる…ではなく回答は人間の手なので人間が消す
  deleteTask(t.id, "human");
  const row = getDb().select().from(questions).where(eq(questions.id, q.id)).get()!;
  assert.equal(row.answer, "A");
  assert.equal(row.answeredBy, "human");
});

test("Q10 記録: 他者待ちから Todo へ戻して待ち相手が消えた時は、更新の記録に残す", () => {
  const t = createTask({ title: "相手付き", status: "waiting_ext", waitingFor: "A社" }, "human");
  updateTask(t.id, { status: "todo" }, "human");
  const ups = logsOf(t.id, "update");
  assert.equal(ups.length, 1);
  assert.match(ups[0].detail ?? "", /"waitingFor":null/);
});

test("Q11 質問: 選択肢は1つ200文字まで", () => {
  const t = createTask({ title: "x", status: "todo", assigneeType: "ai" }, AI1);
  throwsWith(() => askQuestion(t.id, "?", ["あ".repeat(201)], AI1), /options/);
  assert.ok(askQuestion(t.id, "?", ["あ".repeat(200)], AI1).id);
});

test("Q12 claim: 占有の宣言では更新者・更新日時を動かさない(人間の最終更新が消えない)", () => {
  const t = createTask({ title: "x", status: "todo", assigneeType: "ai" }, "human");
  const old = ago(1);
  backdate(t.id, { updatedAt: old });
  claimTask(t.id, AI1);
  assert.equal(getTask(t.id)?.updatedBy, "human");
  assert.equal(getTask(t.id)?.updatedAt, old);
});
