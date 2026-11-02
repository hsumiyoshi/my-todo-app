/**
 * 14回目のレビュー対応のテスト。
 * 人間担当を手伝うAIの2周目(占有の戻し・占有切れ)、質問前の指示の読み落とし、自動承認の範囲を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment,
  claimTask,
  completeTask,
  createTask,
  getTask,
  releaseStaleAssignments,
  setAiDigest,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
/** 同じミリ秒の記録の並びを、書いた順に1ミリ秒ずつずらす */
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};

test("人間担当を手伝うAIの2回目の質問でも、回答後に占有を戻す", () => {
  const t = createTask({ title: "手伝い2周", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  answerQuestion(askQuestion(t.id, "1回目", undefined, AI1).id, "A", "human");
  assert.equal(getTask(t.id)?.claimedBy, AI1);
  answerQuestion(askQuestion(t.id, "2回目", undefined, AI1).id, "B", "human");
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.claimedBy, AI1);
  assert.ok(sessionView(AI1).buckets.inProgress.some((i) => i.id === t.id));
});

test("回答で作業中へ戻した人間担当も、AIの占有が切れたら Todo へ戻す", () => {
  const t = createTask({ title: "手伝って放置", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  answerQuestion(askQuestion(t.id, "?", undefined, AI1).id, "A", "human");
  spreadLogs(t.id);
  getDb().update(tasks).set({ claimedAt: ago(25), updatedAt: ago(25) }).where(eq(tasks.id, t.id)).run();
  releaseStaleAssignments();
  assert.equal(getTask(t.id)?.status, "todo");
});

test("人間が始めた作業中を claim して手伝ったAIも、回答後に占有を戻す。占有切れでは人間の作業中のまま", () => {
  const t = createTask({ title: "人間の作業中", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  answerQuestion(askQuestion(t.id, "?", undefined, AI1).id, "A", "human");
  assert.equal(getTask(t.id)?.claimedBy, AI1);
  spreadLogs(t.id);
  getDb().update(tasks).set({ claimedAt: ago(25), updatedAt: ago(25) }).where(eq(tasks.id, t.id)).run();
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.claimedBy, null);
});

test("質問を取り下げた時も、質問した時に占有していたAIの占有を戻す", () => {
  const t = createTask({ title: "取り下げ", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  askQuestion(t.id, "?", undefined, AI1);
  const after = updateTask(t.id, { status: "todo" }, AI1)!;
  assert.equal(after.status, "doing");
  assert.equal(after.claimedBy, AI1);
});

test("読み落とし: 質問の前に書かれた指示は、回答の後に完了しても知らせる", () => {
  const t = createTask({ title: "質問前の指示", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "本番DBは触らないで", "human");
  answerQuestion(askQuestion(t.id, "?", undefined, AI1).id, "A", "human");
  updateTask(t.id, { status: "doing" }, AI1);
  spreadLogs(t.id);
  assert.equal(completeTask(t.id, "やった", AI1)?.unreadHumanComment, "本番DBは触らないで");
});

test("読み落とし: 返していない指示が2つあれば両方知らせる。他のAIのコメントでは止めない", () => {
  const t = createTask({ title: "指示2つ", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "一つ目", "human");
  addComment(t.id, "二つ目", "human");
  spreadLogs(t.id);
  assert.equal(completeTask(t.id, "やった", AI1)?.unreadHumanComment, "一つ目\n二つ目");
});

test("人間担当の日課をAIが手伝って完了しても、AI委任の日課でも、自動承認しない(#268)", () => {
  const h = createTask({ title: "人間の日課", status: "todo", recur: "day", acceptance: "OK" }, "human");
  updateTask(h.id, { status: "doing" }, AI1);
  assert.equal(completeTask(h.id, "やった", AI1)?.task.reviewedAt, null);
  const a = createTask({ title: "委任の日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  assert.equal(completeTask(a.id, "やった", AI1)?.task.reviewedAt, null);
});

test("人間担当の報告待ちへの人間のコメントは、報告したAIにだけ届く(返信だけ。取り下げた後は届かない)", () => {
  const t = createTask({ title: "報告待ちへの確認", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  addComment(t.id, "これで足りてる?", "human");
  const item = sessionView(AI1).buckets.needsResponse.find((i) => i.id === t.id);
  assert.ok(item);
  assert.equal(item.detail?.awaitingReview, true);
  assert.equal(item.detail?.canStart, false);
  assert.ok(!sessionView(AI2).buckets.needsResponse.some((i) => i.id === t.id));
  updateTask(t.id, { status: "archived" }, "human");
  addComment(t.id, "やっぱり要らない", "human");
  assert.ok(!sessionView(AI1).buckets.needsResponse.some((i) => i.id === t.id));
});

test("占有中のタスクへの他のセッションの要約は、コメント用の文言で断る(ふつうのコメントは申し送りとして書ける。#275)", () => {
  const t = createTask({ title: "占有中", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  throwsWith(() => setAiDigest(t.id, "横から", AI2), /コメントを書けません/);
  assert.equal(addComment(t.id, "補足", AI2), true);
});

test("不要な委任の案内は ask_human を勧める(add_comment は人間に届かない)", () => {
  const t = createTask({ title: "不要かも", status: "todo", assigneeType: "ai" }, "human");
  throwsWith(() => updateTask(t.id, { status: "archived" }, AI1), /ask_human/);
});
