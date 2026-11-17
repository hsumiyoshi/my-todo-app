/**
 * #714: AIの報告にコメントで返したら、AIが返すまでは「AIの番」に置く。
 * 返しても「あなたの番」(報告待ち)に残り、AIには届いているのに画面が止まって見えた。
 * 選ぶのは人間のままなので、報告の選択肢は出し続ける。AIがコメントで返すと、あなたの番に戻る
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, awaitingAiReply, completeTask, createTask, listNeedsResponse, reviewTask, updateTask } from "../lib/tasks";
import { aiFeedColumn } from "../lib/aiFeed";
import { yourTurnCounts } from "../lib/waitOn";
import { dependencyGraph } from "../lib/deps";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";

const ME = "claude-code:r714";
const AI = `ai:${ME}`;
const OTHER = "ai:claude-code:r714-other";
const threadOf = (id: string) => aiFeedColumn(ME, "返事のAI").threads.find((t) => t.task.id === id);
const mineInGraph = (id: string) => dependencyGraph({ singles: true }).singles?.find((n) => n.id === id)?.mine;
const delivered = (id: string) => listNeedsResponse().some((n) => n.task.id === id && n.task.reportedBy === AI);

/** AIが報告した、人間が選ぶ前の項目 */
function reported(title: string) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "何の話か: 画面の文言を直した件です。\n\nあなたの分は、ありません。", AI);
  return t;
}

test("報告にコメントで返すと、AIの番(AIの返事待ち)に移る。報告の選択肢は残し、あなたの番の数から外す", () => {
  const t = reported("R714 文言を直す");
  assert.equal(threadOf(t.id)?.phase, "review");
  assert.equal(mineInGraph(t.id), true);
  const before = yourTurnCounts().review;
  addComment(t.id, "見出しの言い方だけ、もう少し短くできる?", "human");
  const th = threadOf(t.id)!;
  assert.equal(th.phase, "replied", "AIの返事を待つ");
  assert.equal(th.needsReview, true, "報告はまだ選べる(完了にする・続けて依頼する…)");
  assert.equal(yourTurnCounts().review, before - 1, "あなたの番の数から外す");
  assert.equal(mineInGraph(t.id), false, "依存図でも、あなたの番にしない");
  assert.equal(delivered(t.id), true, "AIには返事を求める知らせとして届く(画面と同じ決まり)");
  assert.equal(awaitingAiReply([t.id]).has(t.id), true);
});

test("AIがコメントで返すと、あなたの番(報告待ち)に戻る", () => {
  const t = reported("R714 AIが返す");
  addComment(t.id, "ここは直した?", "human");
  assert.equal(threadOf(t.id)?.phase, "replied");
  const before = yourTurnCounts().review;
  addComment(t.id, "直しました。見出しは12字にしています", AI);
  assert.equal(threadOf(t.id)?.phase, "review");
  assert.equal(yourTurnCounts().review, before + 1);
  assert.equal(mineInGraph(t.id), true);
  assert.equal(delivered(t.id), false);
});

test("やりとりを重ねても、最後に書いた方で番が決まる", () => {
  const t = reported("R714 やりとりを重ねる");
  addComment(t.id, "表も付けて", "human");
  addComment(t.id, "付けました", AI);
  assert.equal(threadOf(t.id)?.phase, "review");
  addComment(t.id, "列の順を逆に", "human");
  assert.equal(threadOf(t.id)?.phase, "replied", "もう一度返すと、またAIの番");
  assert.equal(delivered(t.id), true);
});

test("台帳の注記(kind: note)や、ほかのAIの申し送りでは番を動かさない", () => {
  const t = reported("R714 注記では動かない");
  addComment(t.id, "📝 週次の判断: 来週見る", "human", "note");
  assert.equal(threadOf(t.id)?.phase, "review", "人間の注記は返事に数えない");
  addComment(t.id, "もう一度見せて", "human");
  assert.equal(threadOf(t.id)?.phase, "replied");
  addComment(t.id, "別のAIからの申し送り", OTHER, "note");
  assert.equal(threadOf(t.id)?.phase, "replied", "申し送りは、報告したAIの返事ではない");
});

test("返事待ちの間に選んでも、ふつうに閉じる(選ぶのは人間のまま)", () => {
  const t = reported("R714 返事待ちのまま完了");
  addComment(t.id, "これで良さそう", "human");
  assert.equal(threadOf(t.id)?.phase, "replied");
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(threadOf(t.id)?.phase, "done");
  assert.equal(awaitingAiReply([t.id]).size, 0, "報告待ちでなくなった物は数えない");
});

test("報告待ちでない物・人間が報告した物は、返事待ちに数えない", () => {
  const plain = createTask({ title: "R714 報告の無い依頼", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  addComment(plain.id, "これも見て", "human");
  assert.equal(awaitingAiReply([plain.id]).size, 0);
  assert.equal(awaitingAiReply([]).size, 0, "空の一覧は何も読まない");
  const t = reported("R714 全部を見る");
  addComment(t.id, "確認です", "human");
  assert.equal(awaitingAiReply().has(t.id), true, "ids を省くと、報告待ちのすべてを見る");
});

test("返事待ちが古くなっても、AI画面から落とさない(選ぶのは人間のまま)", () => {
  const t = reported("R714 古い返事待ち");
  addComment(t.id, "これ、どうなりました?", "human");
  // やりとりを30日前にずらす(AI画面の窓は21日)
  const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
  getDb().update(activityLog).set({ createdAt: old }).where(eq(activityLog.taskId, t.id)).run();
  getDb().update(tasks).set({ createdAt: old, updatedAt: old, reportedAt: old }).where(eq(tasks.id, t.id)).run();
  assert.equal(threadOf(t.id)?.phase, "replied", "窓より古くても出し続ける");
});
