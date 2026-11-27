/**
 * #459: AIの報告では完了にしない。作業中のまま「報告待ち」にし、人間が「完了にする」を選んだ時に完了にする。
 * 前提の解除・日課の次の回・AIが拾い直さないこと・人間のふつうの操作との対応を固定する
 */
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
  deleteTask,
  getTask,
  listUnreviewed,
  releaseStaleAssignments,
  revertStatus,
  reviewTask,
  staleTasks,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { openPrerequisiteMap, setPrerequisites } from "../lib/deps";
import { sessionView } from "../lib/aiView";
import { mergeTasks } from "../lib/merge";
import { startOverdue, startPicks } from "../lib/dailyStart";
import { computeStats } from "../lib/stats";

const AI = "ai:claude-code:r459";
const ME = "claude-code:r459";
const today = () => new Date().toLocaleDateString("sv-SE");
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const reviews = (id: string) =>
  getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "review")))
    .all()
    .map((l) => JSON.parse(l.detail ?? "{}").result);
const nextOf = (id: string) => getDb().select().from(tasks).all().filter((x) => x.recurFrom === id);
const inBuckets = (id: string) =>
  Object.entries(sessionView(AI).buckets)
    .filter(([, list]) => list.some((v) => v.id === id))
    .map(([k]) => k);

/** AIが着手して報告した、人間が選ぶ前のタスク */
function reported(title: string, extra: Record<string, unknown> = {}) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME, ...extra }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "やりました", AI);
  return t;
}

test("報告: 作業中のまま報告の印を付け、占有を外す。完了の記録は付けない", () => {
  const t = reported("R459 報告");
  const r = getTask(t.id)!;
  assert.equal(r.status, "doing");
  assert.equal(r.reportedBy, AI);
  assert.ok(r.reportedAt);
  assert.equal(r.completedAt, null);
  assert.equal(r.completedBy, null);
  assert.equal(r.claimedBy, null, "報告したAIは手を離す");
  assert.ok(listUnreviewed().some((x) => x.id === t.id), "あなたの番に出る");
});

test("報告: 前提は「完了にする」まで解けない。完了にすると解ける", () => {
  const pre = createTask({ title: "R459 前提", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  const post = createTask({ title: "R459 後続", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  setPrerequisites(post.id, [pre.id], "human");
  updateTask(pre.id, { status: "doing" }, AI);
  completeTask(pre.id, "前提をやった", AI);
  assert.ok(openPrerequisiteMap().has(post.id), "報告待ちの前提はまだ終わっていない");
  reviewTask(pre.id, "approve", undefined, "human");
  assert.ok(!openPrerequisiteMap().has(post.id));
  const done = getTask(pre.id)!;
  assert.equal(done.status, "done");
  assert.equal(done.completedBy, AI, "完了者は報告したAI");
  assert.equal(done.reviewedBy, "human");
});

test("報告: 日課の次の回は、報告では作らず「完了にする」で作る", () => {
  const t = reported("R459 日課", { recur: "day", scheduledDate: today() });
  assert.equal(nextOf(t.id).length, 0);
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(nextOf(t.id).length, 1);
});

test("報告待ち: AIは拾い直さない(委任の欄・占有・24時間の戻し・止まった作業のどれにも出ない)", () => {
  const t = reported("R459 拾わない");
  assert.deepEqual(inBuckets(t.id), [], "報告待ちは人間の番");
  throwsWith(() => claimTask(t.id, AI), /報告済み/);
  throwsWith(() => claimTask(t.id, "ai:claude-code:other"), /報告済み/);
  getDb().update(tasks).set({ updatedAt: ago(30), reportedAt: ago(30) }).where(eq(tasks.id, t.id)).run();
  assert.ok(!staleTasks().some((s) => s.task.id === t.id && s.kind === "claim_expired"));
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing", "Todo へ戻さない");
  assert.equal(after.assigneeId, ME, "名指しを外さない");
});

test("報告待ち: AIは状態も欄も変えられず(説明と手順を除く。#876)、質問・削除・二重の報告もできない。コメントは書ける", () => {
  const t = createTask({ title: "R459 自分の起票", status: "todo", assigneeType: "ai" }, AI);
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "やった", AI);
  throwsWith(() => updateTask(t.id, { status: "todo" }, AI), /報告済み/);
  throwsWith(() => updateTask(t.id, { dueDate: "2026-12-01" }, AI), /報告済み/);
  // 説明と手順は、報告したAIが写せる(#876。コメントで届いた詳しい事を写すため)
  assert.equal(updateTask(t.id, { description: "追記" }, AI)!.description, "追記");
  throwsWith(() => askQuestion(t.id, "どうしますか?", undefined, AI), /質問は出せません/);
  throwsWith(() => deleteTask(t.id, AI), /削除できる/);
  throwsWith(() => completeTask(t.id, "もう一度", AI), /報告の追記は add_comment/);
  // AIは完了にできない(報告は complete_task だけ)
  throwsWith(() => updateTask(t.id, { status: "done" }, AI), /complete_task/);
  assert.ok(addComment(t.id, "補足: 手順も書きました", AI));
  assert.equal(getTask(t.id)!.status, "doing");
});

test("報告待ち: 人間のチェック(完了)は「完了にする」、Archive は「取り下げる」として記録する", () => {
  const a = reported("R459 チェック");
  updateTask(a.id, { status: "done" }, "human");
  assert.deepEqual(reviews(a.id), ["approve"]);
  assert.equal(getTask(a.id)!.completedBy, AI);
  const w = reported("R459 片付け", { recur: "day", scheduledDate: today() });
  updateTask(w.id, { status: "archived" }, "human");
  assert.deepEqual(reviews(w.id), ["withdraw"]);
  assert.equal(getTask(w.id)!.completedAt, null, "取り下げは完了にしない");
  assert.equal(nextOf(w.id).length, 1, "日課は取り下げても続く");
});

test("報告待ち: 行のチェック・Archive の直後の取り消し(トースト)は、報告待ちへ戻す", () => {
  const a = reported("R459 チェックの取り消し");
  const at = getTask(a.id)!.reportedAt;
  updateTask(a.id, { status: "done" }, "human");
  const u = revertStatus(a.id, "human", "done")!;
  assert.equal(u.status, "doing");
  assert.equal(u.reportedAt, at, "報告の印を戻す");
  assert.ok(listUnreviewed().some((x) => x.id === a.id));
  const w = reported("R459 片付けの取り消し");
  updateTask(w.id, { status: "archived" }, "human");
  assert.equal(revertStatus(w.id, "human", "archived")?.status, "doing");
  assert.ok(listUnreviewed().some((x) => x.id === w.id));
  assert.deepEqual(inBuckets(a.id), [], "AIの委任には戻さない");
});

test("報告待ち: 予定日を先へ動かしても、報告は消さない(作業中を解く #275 の例外)", () => {
  const t = reported("R459 先送り");
  const u = updateTask(t.id, { scheduledDate: day(5) }, "human")!;
  assert.equal(u.status, "doing");
  assert.ok(u.reportedAt);
});

test("差し戻し: 報告の印を外して Todo へ。やり直しの報告は、差し戻しの欄から外れて人間の番に戻る", () => {
  const t = reported("R459 差し戻し");
  reviewTask(t.id, "reject", "表が足りない", "human");
  const r = getTask(t.id)!;
  assert.equal(r.status, "todo");
  assert.equal(r.reportedAt, null);
  assert.deepEqual(inBuckets(t.id), ["rejected"]);
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "表を足した", AI);
  assert.deepEqual(inBuckets(t.id), [], "やり直しの報告は差し戻しの欄に残さない");
  assert.ok(listUnreviewed().some((x) => x.id === t.id));
});

test("取り消し: 「完了にする」の取り消しは報告待ちへ戻し、触っていない次の回を消す", () => {
  const t = reported("R459 取り消し", { recur: "day", scheduledDate: today() });
  const at = getTask(t.id)!.reportedAt;
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(nextOf(t.id).length, 1);
  const u = reviewTask(t.id, "undo", undefined, "human")!;
  assert.equal(u.status, "doing");
  assert.equal(u.reportedAt, at);
  assert.equal(u.completedAt, null);
  assert.equal(u.reviewedAt, null);
  assert.equal(nextOf(t.id).length, 0);
});

test("取り消し: AIの報告の記録が無い完了は、承認の記録が付いていても報告待ちにしない", () => {
  const t = createTask({ title: "R459 人の完了", status: "doing" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  // 人の完了に、判断の記録だけが付いている(前の版の記録の残り)
  getDb().update(tasks).set({ reviewedAt: new Date().toISOString(), reviewedBy: "human" }).where(eq(tasks.id, t.id)).run();
  getDb().insert(activityLog).values({ taskId: t.id, actor: "human", action: "review", detail: JSON.stringify({ result: "approve" }), createdAt: new Date().toISOString() }).run();
  throwsWith(() => reviewTask(t.id, "undo", undefined, "human"), /取り消せる承認/);
  assert.equal(getTask(t.id)!.status, "done");
  assert.equal(getTask(t.id)!.reportedAt, null);
});

test("報告待ちへの人間の確認は、報告したAIに返信だけを求める(着手させない)", () => {
  const t = reported("R459 確認");
  addComment(t.id, "表の単位は円?", "human");
  const item = sessionView(AI).buckets.needsResponse.find((v) => v.id === t.id);
  assert.ok(item);
  assert.equal(item.detail?.awaitingReview, true);
  assert.equal(item.detail?.canStart, false);
});

test("報告待ちは、今日の始めの候補・締切超過に出さない(AI画面の「あなたの番」で選ぶ)", () => {
  const t = createTask({ title: "R459 人間の担当", status: "todo", dueDate: day(-1) }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "下書きを作った", AI);
  const row = getTask(t.id)!;
  assert.ok(!startOverdue([row], today()).some((x) => x.id === t.id));
  assert.ok(!startPicks([{ ...row, dueDate: day(1) }], today()).some((x) => x.id === t.id));
});

test("報告待ちはまとめられない(選ぶ前の報告が消える)", () => {
  const t = createTask({ title: "R459 まとめ", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "やった", AI);
  const other = createTask({ title: "R459 まとめ先", status: "todo" }, "human");
  throwsWith(() => mergeTasks(other.id, [other.id, t.id], "human"), /報告待ち/);
});

test("数え方: 報告から判断までの時間は、判断の直前の報告から測る", () => {
  const t = reported("R459 待ち時間");
  getDb()
    .update(activityLog)
    .set({ createdAt: ago(10) })
    .where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "comment")))
    .run();
  reviewTask(t.id, "approve", undefined, "human");
  const h = computeStats().kpis.reviewAvgHours30d;
  assert.equal(typeof h, "number");
  assert.ok(h! > 0, String(h));
});
