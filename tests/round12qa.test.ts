/**
 * 12回目に QA が考えた壊し方(29個中16個が素通り)を塞ぐテスト。QA が書いた物を取り込み、
 * 12回目の直し(質問中の他者待ち・質問中の削除・値の変わらない更新・占有の切れ目)のテストを足した
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, questions, tasks } from "../lib/schema";
import {
  addComment, claimTask, completeTask, createTask, deleteTask, getTask, reviewTask, updateTask, ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion, listOpenQuestions } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const backdateLogs = (id: string, at: string) =>
  getDb().update(activityLog).set({ createdAt: at }).where(eq(activityLog.taskId, id)).run();
const logsOf = (id: string, action: string) =>
  getDb().select().from(activityLog).where(and(eq(activityLog.taskId, id), eq(activityLog.action, action))).all();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

test("S1 担当: 人間が名指しだけ変えたAIの起票の担当は、AIが変えられない", () => {
  const t = createTask({ title: "x", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(t.id, { assigneeId: "claude-code:beta" }, "human");
  throwsWith(() => updateTask(t.id, { assigneeId: "" }, AI1), /担当/);
});

test("S2 欄の持ち主: 人間の更新の本文に欄の名前が含まれるだけでは人間の欄にしない", () => {
  const t = createTask({ title: "x", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(t.id, { description: 'title と "acceptance": を直す' }, "human");
  assert.equal(updateTask(t.id, { title: "y", acceptance: "ok" }, AI1)?.title, "y");
});

test("S3 置き場: 人間の Backlog に同じ置き場を送り直しても拒否しない(再送)", () => {
  const t = createTask({ title: "x", status: "backlog", assigneeType: "ai" }, "human");
  assert.equal(updateTask(t.id, { status: "backlog", description: "memo" }, AI1)?.status, "backlog");
});

test("S4 他者待ち: 既にある待ち相手は数える", () => {
  const t = createTask({ title: "x", status: "inbox", assigneeType: "ai", waitingFor: "CI" }, AI1);
  assert.equal(updateTask(t.id, { status: "waiting_ext" }, AI1)?.waitingFor, "CI");
});

test("S5 完了: 人間が Archive にした(取り下げた)他のセッションの報告も戻せない", () => {
  const t = createTask({ title: "x", status: "doing", assigneeType: "ai" }, AI1);
  completeTask(t.id, "ok", AI1);
  updateTask(t.id, { status: "archived" }, "human");
  throwsWith(() => updateTask(t.id, { status: "todo" }, AI2), /戻せません/);
});

test("S6 完了: 他のセッションの完了に同じ状態を送り直しても拒否しない", () => {
  const t = createTask({ title: "x", status: "doing", assigneeType: "ai" }, AI1);
  completeTask(t.id, "ok", AI1);
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(updateTask(t.id, { status: "done", description: "memo" }, AI2)?.status, "done");
});

test("S7 取り下げ: Inbox からの質問を取り下げたら Inbox へ戻す", () => {
  const t = createTask({ title: "x", status: "inbox", assigneeType: "ai" }, AI1);
  askQuestion(t.id, "q", undefined, AI1);
  assert.equal(updateTask(t.id, { status: "todo" }, AI1)?.status, "inbox");
});

test("S8 再 claim: 切れた占有の取り直しは記録し、今回の着手にする", () => {
  const t = createTask({ title: "x", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  backdateLogs(t.id, ago(30));
  getDb().update(tasks).set({ claimedAt: ago(30) }).where(eq(tasks.id, t.id)).run();
  addComment(t.id, "前の作業への指示", "human");
  getDb().update(activityLog).set({ createdAt: ago(1) }).where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "comment"))).run();
  claimTask(t.id, AI1);
  assert.equal(logsOf(t.id, "claim").length, 2);
  // 12回目は、占有が切れるほど間の空いた claim を区切りにして、切れる前の指示を数えなかった。
  // 22回目から、どのAIも返していない指示は数える(着手前・手放した後に書いた指示が読まれないまま自動承認された)
  assert.equal(completeTask(t.id, "やった", AI1)?.unreadHumanComment, "前の作業への指示");
});

test("S9 読み落とし: 人間が Todo へ戻した後に claim せず完了しても、前の着手からの指示を知らせる", () => {
  const t = createTask({ title: "x", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  backdateLogs(t.id, ago(3));
  addComment(t.id, "注意して", "human");
  getDb().update(activityLog).set({ createdAt: ago(2) }).where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "comment"))).run();
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(completeTask(t.id, "やった", AI1)?.unreadHumanComment, "注意して");
});

test("S10 読み落とし: AIが返した後の古い人間の指示は数えない", () => {
  const t = createTask({ title: "x", status: "doing", assigneeType: "ai" }, AI1);
  backdateLogs(t.id, ago(2));
  addComment(t.id, "指示", "human");
  addComment(t.id, "了解", AI1);
  assert.equal(completeTask(t.id, "やった", AI1)?.unreadHumanComment, undefined);
});

test("S11 差し戻し: 共有プールのAI担当の差し戻しは、完了していないセッションにも出す", () => {
  const t = createTask({ title: "x", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "ok", AI1);
  reviewTask(t.id, "reject", "no", "human");
  assert.ok(sessionView(AI2).buckets.rejected.some((i) => i.id === t.id));
});

test("S12 回答: 長い質問の引用は200字に抑え、19,000字の回答を通す", () => {
  const t = createTask({ title: "x", status: "todo", assigneeType: "ai" }, AI1);
  const q = askQuestion(t.id, "あ".repeat(5_000), undefined, AI1);
  assert.ok(answerQuestion(q.id, "い".repeat(19_000), "human").question.answeredAt);
});

test("S13 待ち相手: 途中に「質問:」を含む相手は回答後も戻す", () => {
  const t = createTask({ title: "x", status: "waiting_ext", waitingFor: "A社(質問: 仕様)", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "q", undefined, AI1);
  answerQuestion(q.id, "a", "human");
  assert.equal(getTask(t.id)?.waitingFor, "A社(質問: 仕様)");
});

test("S14 記録: 同じタグを送り直しても更新の記録を残さない", () => {
  const t = createTask({ title: "x", status: "todo", tags: ["a", "b"] }, "human");
  updateTask(t.id, { tags: ["a", "b"] }, "human");
  assert.equal(logsOf(t.id, "update").length, 0);
});

test("S15 記録: 欄を消した更新は記録する", () => {
  const t = createTask({ title: "x", status: "todo", description: "d", priority: 1 }, "human");
  updateTask(t.id, { description: "", priority: null } as never, "human");
  assert.equal(logsOf(t.id, "update").length, 1);
  assert.match(logsOf(t.id, "update")[0].detail ?? "", /"description":null/);
});

/* ===== 12回目に QA が見つけた不具合 ===== */

test("質問中に他者待ちへ移す時も、待ち相手が要る(「質問: …」は相手に数えない)", () => {
  const t = createTask({ title: "自作", status: "todo", assigneeType: "ai" }, AI1);
  askQuestion(t.id, "どちら?", undefined, AI1);
  throwsWith(() => updateTask(t.id, { status: "waiting_ext" }, AI1), /waitingFor/);
  assert.equal(updateTask(t.id, { status: "waiting_ext", waitingFor: "CI" }, AI1)?.waitingFor, "CI");
});

test("他のセッションが質問中のタスクは、起票したAIでも削除できない。削除で残った自分の質問は閉じる", () => {
  const t = createTask({ title: "AI2 の起票", status: "todo", assigneeType: "ai", assigneeId: "" }, AI2);
  askQuestion(t.id, "?", undefined, AI1);
  throwsWith(() => deleteTask(t.id, AI2), /削除できません/);
  const own = createTask({ title: "自分の質問だけ", status: "todo", assigneeType: "ai" }, AI2);
  askQuestion(own.id, "?", undefined, AI2);
  assert.equal(deleteTask(own.id, AI2), true);
  assert.ok(!listOpenQuestions().some((q) => q.taskId === own.id));
});

test("値の変わらない更新では、更新者・更新日時も動かさない(回答の受け取り済みに見せない)", () => {
  const t = createTask({ title: "同じ値", status: "todo", assigneeType: "ai", priority: 2 }, "human");
  const before = getTask(t.id)!;
  const after = updateTask(t.id, { priority: 2 }, AI1)!;
  assert.equal(after.updatedBy, before.updatedBy);
  assert.equal(after.updatedAt, before.updatedAt);
});

test("人間が片付けた(完了の記録なしで Archive した)タスクの拒否は、人間の物と伝える", () => {
  const t = createTask({ title: "片付け", status: "todo" }, "human");
  updateTask(t.id, { status: "archived" }, "human");
  throwsWith(() => updateTask(t.id, { status: "todo" }, AI1), /人間が完了・片付けた/);
});

test("記録: 一緒に送った値の変わらない欄(タグ・優先度)は、更新の記録に載せない", () => {
  const t = createTask({ title: "x", status: "todo", tags: ["a"], priority: 2 }, "human");
  updateTask(t.id, { title: "y", tags: ["a"], priority: 2 }, "human");
  const ups = logsOf(t.id, "update");
  assert.equal(ups.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(ups[0].detail ?? "{}")), ["title"]);
});

test("削除: 残った自分の質問は回答済み(取り下げ)として閉じる", () => {
  const t = createTask({ title: "自分の質問", status: "todo", assigneeType: "ai" }, AI1);
  askQuestion(t.id, "?", undefined, AI1);
  deleteTask(t.id, AI1);
  const rows = getDb().select().from(questions).where(eq(questions.taskId, t.id)).all();
  assert.equal(rows.length, 1);
  assert.ok(rows[0].answeredAt);
});
