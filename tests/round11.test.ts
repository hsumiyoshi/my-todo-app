/**
 * 11回目のレビュー対応のテスト。
 * 10回目の制限の「1段外側」(人間の置き場と担当の出し入れ・他のセッションの完了)と、
 * 届け先の誤り(人間担当の差し戻し・回答の受け取り)を固定する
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
  listAnswered,
  listRejectedOpen,
  releaseStaleAssignments,
  reviewTask,
  staleTasks,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { releasedRecently } from "../lib/reminderJob";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const backdate = (id: string, f: Partial<{ updatedAt: string; claimedAt: string; createdAt: string }>) =>
  getDb().update(tasks).set(f).where(eq(tasks.id, id)).run();
const backdateLogs = (id: string, at: string) =>
  getDb().update(activityLog).set({ createdAt: at }).where(eq(activityLog.taskId, id)).run();
const logsOf = (id: string, action: string) =>
  getDb().select().from(activityLog).where(and(eq(activityLog.taskId, id), eq(activityLog.action, action))).all();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

test("置き場: AIは人間のタスクを Inbox・Backlog・他者待ちから出せず、そこへ落とせない", () => {
  const b = createTask({ title: "人間の Backlog", status: "backlog", assigneeType: "ai" }, "human");
  throwsWith(() => updateTask(b.id, { status: "todo" }, AI1), /動かせません/);
  const w = createTask({ title: "返事待ち", status: "waiting_ext", waitingFor: "ベンダー", assigneeType: "ai" }, "human");
  throwsWith(() => updateTask(w.id, { status: "todo" }, AI1), /動かせません/);
  assert.equal(getTask(w.id)?.waitingFor, "ベンダー");
  const t = createTask({ title: "人間の委任", status: "todo", assigneeType: "ai" }, "human");
  throwsWith(() => updateTask(t.id, { status: "backlog", scheduledDate: day(30) }, AI1), /動かせません/);
  throwsWith(() => updateTask(t.id, { status: "inbox" }, AI1), /動かせません/);
  // AIの起票で人間の手が入っていない物は、AIが置き場を変えられる
  const own = createTask({ title: "AIの下書き", status: "todo", assigneeType: "ai" }, AI1);
  assert.equal(updateTask(own.id, { status: "backlog", scheduledDate: day(3) }, AI1)?.status, "backlog");
  // 人間が状態を動かしたAIの起票は、人間の物になる
  const moved = createTask({ title: "人間が動かした", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(moved.id, { status: "backlog" }, "human");
  throwsWith(() => updateTask(moved.id, { status: "todo" }, AI1), /動かせません/);
});

test("担当: AIは人間が決めた担当・名指しを変えられない(AIの起票なら変えられる)", () => {
  const t = createTask({ title: "名指しの委任", status: "todo", assigneeType: "ai", assigneeId: "haruki" }, "human");
  throwsWith(() => updateTask(t.id, { assigneeId: "" }, AI1), /担当/);
  throwsWith(() => updateTask(t.id, { assigneeType: "human" }, AI1), /担当/);
  // 同じ値を送るだけなら通す
  assert.ok(updateTask(t.id, { assigneeId: "ai:haruki", description: "メモ" }, AI1));
  const own = createTask({ title: "AIの起票", status: "todo", assigneeType: "ai" }, AI1);
  assert.equal(updateTask(own.id, { assigneeId: "" }, AI1)?.assigneeId, null);
});

test("他者待ち: AIが置く時は待ち相手が要る", () => {
  const own = createTask({ title: "CI の結果待ち", status: "todo", assigneeType: "ai" }, AI1);
  throwsWith(() => updateTask(own.id, { status: "waiting_ext" }, AI1), /waitingFor/);
  assert.equal(placeOf(updateTask(own.id, { status: "waiting_ext", waitingFor: "CI の完了" }, AI1)!), "waiting_ext");
});

test("報告待ち: 他のセッションも、報告した本人も戻せない(人間が選ぶまで。#459)", () => {
  const t = createTask({ title: "Aの完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  throwsWith(() => updateTask(t.id, { status: "todo" }, AI2), /報告済み/);
  assert.equal(getTask(t.id)?.reportedBy, AI1);
  throwsWith(() => updateTask(t.id, { status: "todo" }, AI1), /報告済み/);
  assert.equal(getTask(t.id)?.status, "doing");
});

test("拒否の案内: 自分の質問中は取り下げ方、完了済みは戻し方、人間の置き場は add_comment を案内する", () => {
  const t = createTask({ title: "質問中に完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "?", undefined, AI1);
  throwsWith(() => completeTask(t.id, "やった", AI1), /取り下げ/);
  const d = createTask({ title: "完了後にまた着手", status: "todo", assigneeType: "ai" }, "human");
  updateTask(d.id, { status: "doing" }, AI1);
  completeTask(d.id, "やった", AI1);
  throwsWith(() => updateTask(d.id, { status: "doing" }, AI1), /add_comment/);
  const b = createTask({ title: "人間が Backlog へ", status: "todo", assigneeType: "ai" }, "human");
  updateTask(b.id, { status: "doing" }, AI1);
  updateTask(b.id, { status: "backlog" }, "human");
  throwsWith(() => completeTask(b.id, "やった", AI1), /add_comment/);
});

test("差し戻し: 人間担当のタスクをAIが完了した時は、完了したAIにだけ届ける", () => {
  const t = createTask({ title: "#12 もやって", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "違う", "human");
  assert.ok(listRejectedOpen().some((r) => r.task.id === t.id && r.completedBy === AI1));
  assert.ok(sessionView(AI1).buckets.rejected.some((i) => i.id === t.id));
  assert.ok(!sessionView(AI2).buckets.rejected.some((i) => i.id === t.id));
});

test("再 claim: 自分の占有の取り直しは記録しない(読み落としの知らせを消さない)", () => {
  const t = createTask({ title: "念のための再 claim", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  backdateLogs(t.id, ago(2));
  addComment(t.id, "テストも足して", "human");
  claimTask(t.id, AI1);
  assert.equal(logsOf(t.id, "claim").length, 1);
  assert.equal(completeTask(t.id, "やった", AI1)?.unreadHumanComment, "テストも足して");
});

test("回答の受け取り: 質問したAI自身の後続だけで決める", () => {
  const t = createTask({ title: "別のAIが書き込む", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "どちら?", undefined, AI1);
  answerQuestion(q.id, "A", "human");
  backdateLogs(t.id, ago(1));
  backdate(t.id, { updatedAt: ago(1) });
  addComment(t.id, "参考: 関連資料", AI2);
  assert.ok(listAnswered().some((a) => a.task.id === t.id));
  addComment(t.id, "受け取りました", AI1);
  assert.ok(!listAnswered().some((a) => a.task.id === t.id));

  // 人間担当で受け取った後の人間のメモで、同じ回答を再び出さない
  const h = createTask({ title: "人間担当への質問", status: "todo" }, "human");
  const hq = askQuestion(h.id, "?", undefined, AI1);
  answerQuestion(hq.id, "はい", "human");
  backdateLogs(h.id, ago(2));
  addComment(h.id, "了解", AI1);
  addComment(h.id, "自分用メモ", "human");
  assert.ok(!listAnswered().some((a) => a.task.id === h.id));
});

test("停滞: AI担当なのに Inbox にある物も出す", () => {
  const t = createTask({ title: "@ai を Inbox へ", status: "inbox", assigneeType: "ai" }, "human");
  assert.equal(staleTasks().find((s) => s.task.id === t.id)?.kind, "ai_backlog");
});

test("🔓 の行: 戻した後に完了した物は数えない。先送り中の解除は締切を理由に書く", () => {
  const t = createTask({ title: "戻した後に完了", status: "todo", assigneeType: "ai", assigneeId: "ghost" }, "human");
  backdate(t.id, { updatedAt: ago(30), createdAt: ago(30) });
  releaseStaleAssignments();
  assert.ok(releasedRecently().some((r) => r.id === t.id));
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  assert.ok(!releasedRecently().some((r) => r.id === t.id));
  // 戻した後に人間が自分で完了した物も数えない
  const h = createTask({ title: "戻した後に人間が完了", status: "todo", assigneeType: "ai", assigneeId: "ghost" }, "human");
  backdate(h.id, { updatedAt: ago(30), createdAt: ago(30) });
  releaseStaleAssignments();
  assert.ok(releasedRecently().some((r) => r.id === h.id));
  updateTask(h.id, { status: "done" }, "human");
  assert.ok(!releasedRecently().some((r) => r.id === h.id));

  const s = createTask({ title: "先送りの名指し", status: "todo", assigneeType: "ai", assigneeId: "ghost", scheduledDate: day(7), dueDate: day(-1) }, "human");
  backdate(s.id, { updatedAt: ago(30), createdAt: ago(30) });
  releaseStaleAssignments();
  const note = logsOf(s.id, "comment").map((c) => JSON.parse(c.detail!).text).join("\n");
  assert.match(note, /締切を過ぎたため/);
});

test("人間担当の作業中への質問は、回答後も作業中へ戻す", () => {
  const t = createTask({ title: "人間が作業中", status: "doing" }, "human");
  const q = askQuestion(t.id, "これで合ってる?", undefined, AI1);
  answerQuestion(q.id, "合ってる", "human");
  assert.equal(getTask(t.id)?.status, "doing");
  // AI担当の作業中は従来どおり Todo で再開
  const a = createTask({ title: "AIが作業中", status: "todo", assigneeType: "ai" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  const aq = askQuestion(a.id, "?", undefined, AI1);
  answerQuestion(aq.id, "はい", "human");
  assert.equal(getTask(a.id)?.status, "todo");
});

test("値の変わらない更新は、更新の記録を残さない", () => {
  const t = createTask({ title: "同じ値", scheduledDate: day(1) }, "human");
  updateTask(t.id, { scheduledDate: day(1) }, "human");
  assert.equal(logsOf(t.id, "update").length, 0);
  updateTask(t.id, { scheduledDate: day(2) }, "human");
  assert.equal(logsOf(t.id, "update").length, 1);
});
