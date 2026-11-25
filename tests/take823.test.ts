/**
 * #823: 人間が質問のつもりで AI に渡したタスクが、AI の答えの後に他の AI の拾う所へ流れ、自分の物に戻せなかった。
 * 人間は「直して、直感的じゃない」と頼んだ。
 * - 「自分の担当にする」ボタン: AI が着手していない AI の担当のタスクに出す(「送って渡す」と対)
 * - 人間が渡した AI が、答えただけで24時間着手しなかった時は、担当を人間に戻す(共有プールへ移さない)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import { addComment, createTask, getTask, releaseStaleAssignments, updateTask } from "../lib/tasks";
import { releasedRecently } from "../lib/reminderJob";
import { canTakeBack } from "../components/handOver";

const BIZ = "claude-code:haruki";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const backdate = (id: string) => getDb().update(tasks).set({ updatedAt: ago(30) }).where(eq(tasks.id, id)).run();
const notes = (id: string) =>
  getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), eq(activityLog.actor, "system")))
    .all()
    .map((l) => JSON.parse(l.detail!).text as string);
const release = (id: string) =>
  JSON.parse(
    getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "release")))
      .all()
      .at(-1)!.detail!
  );

/** 人間の担当のタスクを、人間が事業AI に渡す(#580 の 11/20 と同じ順) */
function handedOver(title: string) {
  const t = createTask({ title, status: "todo" }, "human");
  addComment(t.id, "どうつながるの？", "human");
  updateTask(t.id, { assigneeType: "ai", assigneeId: BIZ }, "human");
  return t;
}

test("ボタン: AI の担当で、AI が着手していない物にだけ「自分の担当にする」を出す", () => {
  assert.equal(canTakeBack({ assigneeType: "ai", status: "todo" }), true);
  assert.equal(canTakeBack({ assigneeType: "ai", status: "doing", claimedBy: null }), true, "占有の外れた作業中も戻せる");
  assert.equal(canTakeBack({ assigneeType: "human", status: "todo" }), false, "自分の担当には出さない(「渡す」が出る)");
  assert.equal(canTakeBack({ assigneeType: "ai", status: "doing", claimedBy: `ai:${BIZ}` }), false, "AI が作業中の物には出さない");
  assert.equal(canTakeBack({ assigneeType: "ai", status: "doing", reportPending: true }), false, "報告待ちは「自分で続ける」で引き取る");
  for (const status of ["done", "archived", "waiting"]) assert.equal(canTakeBack({ assigneeType: "ai", status }), false, status);
});

test("渡した AI が答えただけで24時間着手しない時は、担当をあなたに戻す。共有プールへ移さない", () => {
  const t = handedOver("T823 腕のつなぎ方");
  addComment(t.id, "ローカルで線をつなぐ形です", `ai:${BIZ}`);
  backdate(t.id);
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.assigneeType, "human");
  assert.equal(after.assigneeId, null);
  assert.equal(after.status, "todo");
  assert.ok(notes(t.id).some((n) => n.includes("答えを返したが、24時間着手しなかったため、担当をあなたに戻した")), notes(t.id).join(" | "));
  assert.equal(release(t.id).returnedTo, "human");
  assert.ok(!releasedRecently().some((r) => r.id === t.id), "朝のまとめの「共有プールへ戻した」には数えない");
});

test("答えていない時・人間が名指ししていない時・繰り返しの物は、今までどおり共有プールへ", () => {
  // 渡したが、AI が答えていない
  const silent = handedOver("T823 返事が無い");
  addComment(silent.id, "まだ？", "human");
  backdate(silent.id);
  // AI の起票で、AI が答えた(人間は名指ししていない)
  const byAi = createTask({ title: "T823 AI の起票", status: "todo", assigneeType: "ai", assigneeId: BIZ }, `ai:${BIZ}`);
  addComment(byAi.id, "調べます", `ai:${BIZ}`);
  backdate(byAi.id);
  // AI が名指しを自分に替えた(人間が渡したのではない)。AI の起票は起票者の名指しになるので、別の AI の名指しで作ってから替える
  const selfNamed = createTask({ title: "T823 AI が自分を名指し", status: "todo", assigneeType: "ai", assigneeId: "claude-code:private" }, `ai:${BIZ}`);
  updateTask(selfNamed.id, { assigneeId: BIZ }, `ai:${BIZ}`);
  assert.equal(getTask(selfNamed.id)!.assigneeId, BIZ, "AI が名指しを替えられた");
  addComment(selfNamed.id, "これは私がやります", `ai:${BIZ}`);
  backdate(selfNamed.id);
  // 繰り返しの物
  const recur = handedOver("T823 毎週の物");
  updateTask(recur.id, { recur: "week", dueDate: "2099-01-05" }, "human");
  addComment(recur.id, "答えました", `ai:${BIZ}`);
  backdate(recur.id);
  // 答えた後に、人間が別の AI へ渡し直した(新しい名指しの AI は答えていない)
  const moved = handedOver("T823 渡し直し");
  addComment(moved.id, "答えました", `ai:${BIZ}`);
  updateTask(moved.id, { assigneeId: "claude-code:private" }, "human");
  backdate(moved.id);
  releaseStaleAssignments();
  for (const t of [silent, byAi, selfNamed, recur, moved]) {
    const after = getTask(t.id)!;
    assert.equal(after.assigneeType, "ai", t.title);
    assert.equal(after.assigneeId, null, t.title);
  }
});
