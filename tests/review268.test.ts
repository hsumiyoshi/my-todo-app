/**
 * #268: 検収をやめ、AIの報告を質問と同じ形で選ぶ。
 * 自動承認しないこと、「取り下げる」(完了にせず片付ける)とその取り消し、数え方を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import { completeTask, createTask, getTask, listUnreviewed, reviewTask, updateTask, ValidationError } from "../lib/tasks";
import { computeStats } from "../lib/stats";

const AI = "ai:claude-code:r268";
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

/** AIが報告を出した、人間が選ぶ前のタスク(報告待ち。作業中のまま。#459) */
const reported = (title: string, extra: Record<string, unknown> = {}) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai", ...extra }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "やりました", AI);
  return t;
};
const reviewResults = (id: string) =>
  getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "review")))
    .all()
    .map((l) => JSON.parse(l.detail ?? "{}").result);

test("取り下げる: 完了にせず Archive へ片付け、人間の番から外す", () => {
  const t = reported("取り下げる報告");
  const before = getTask(t.id)!;
  assert.equal(before.status, "doing");
  const w = reviewTask(t.id, "withdraw", undefined, "human")!;
  assert.equal(w.status, "archived");
  assert.equal(w.reviewedBy, "human");
  assert.equal(w.completedAt, null, "完了にはしない");
  assert.equal(w.reportedAt, before.reportedAt, "取り消しで戻すため、報告の印は残す");
  assert.ok(!listUnreviewed().some((x) => x.id === t.id));
  assert.deepEqual(reviewResults(t.id), ["withdraw"]);
  // もう一度は選べない
  throwsWith(() => reviewTask(t.id, "withdraw", undefined, "human"), /選び済み/);
  throwsWith(() => reviewTask(t.id, "reject", "やっぱり", "human"), /選び済み/);
});

test("取り下げるの取り消し: 報告待ち(作業中のまま人間が選ぶ前)に戻す", () => {
  const t = reported("取り下げを取り消す");
  const before = getTask(t.id)!;
  reviewTask(t.id, "withdraw", undefined, "human");
  const u = reviewTask(t.id, "undo", undefined, "human")!;
  assert.equal(u.status, "doing");
  assert.equal(u.reportedAt, before.reportedAt);
  assert.equal(u.claimedBy, null);
  assert.equal(u.reviewedAt, null);
  assert.equal(u.reviewedBy, null);
  assert.ok(listUnreviewed().some((x) => x.id === t.id));
  // 戻した後は、改めて完了にできる
  assert.equal(reviewTask(t.id, "approve", undefined, "human")?.reviewedBy, "human");
});

test("取り下げる: AIは選べない", () => {
  const t = reported("AIは取り下げない");
  throwsWith(() => reviewTask(t.id, "withdraw", undefined, AI), /人間のみ/);
  assert.equal(getTask(t.id)?.status, "doing");
});

test("取り下げる: 報告待ちを手で Archive に片付けても「取り下げる」になる(片付けで報告を宙に浮かせない。#459)", () => {
  const t = reported("片付けた報告");
  const w = updateTask(t.id, { status: "archived" }, "human")!;
  assert.equal(w.status, "archived");
  assert.ok(w.reviewedAt);
  assert.ok(!listUnreviewed().some((x) => x.id === t.id));
  assert.deepEqual(reviewResults(t.id), ["withdraw"]);
  throwsWith(() => reviewTask(t.id, "withdraw", undefined, "human"), /選び済み/);
});

test("取り下げる: 日課の報告を取り下げても、日課は続く(次の回を作る。取り消すと、触っていない次の回は消す)", () => {
  const t = reported("取り下げる日課", { recur: "day", acceptance: "出力がある" });
  const next = () => getDb().select().from(tasks).all().filter((x) => x.recurFrom === t.id);
  assert.equal(next().length, 0, "報告では次の回を作らない(#459)");
  reviewTask(t.id, "withdraw", undefined, "human");
  assert.equal(next().length, 1);
  reviewTask(t.id, "undo", undefined, "human");
  assert.equal(next().length, 0);
});

test("数え方: 取り下げは取り下げの数に入れ、取り消しで引く。完了にした割合には入れない", () => {
  const k0 = computeStats().kpis;
  const t = reported("数える報告");
  reviewTask(t.id, "withdraw", undefined, "human");
  const k1 = computeStats().kpis;
  assert.equal(k1.reviewWithdrawn30d, k0.reviewWithdrawn30d + 1);
  assert.equal(k1.reviewApproved30d, k0.reviewApproved30d);
  assert.equal(k1.reviewRejected30d, k0.reviewRejected30d);
  reviewTask(t.id, "undo", undefined, "human");
  const k2 = computeStats().kpis;
  assert.equal(k2.reviewWithdrawn30d, k0.reviewWithdrawn30d);
  assert.equal(k2.reviewApproved30d, k0.reviewApproved30d, "取り下げの取り消しで、完了にした数を引かない");
});
