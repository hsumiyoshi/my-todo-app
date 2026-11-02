/**
 * 7回目のレビュー対応のテスト。
 * - AIからの見え方: 「出るべき物が出る」に加えて「出てはいけない物が出ない」を固定する
 *   (6回目のテストは前者だけで、わざと壊しても12か所が素通りした)
 * - 一元化の外側(起票・自動の戻し)と、6回目に足した規則の例外
 */
import { placeOf } from "../lib/place";
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment,
  claimTask,
  createTask,
  deleteTask,
  getTask,
  listAnswered,
  listNeedsResponse,
  listRejectedOpen,
  releaseStaleAssignments,
  revertStatus,
  reviewTask,
  staleTasks,
  updateTask,
} from "../lib/tasks";
import { completeTask } from "../lib/tasks";
import { reportAndApprove } from "./reports";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const SOMEONE = "ai:claude-code:someone";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");

function backdate(id: string, fields: Partial<{ updatedAt: string; claimedAt: string; createdAt: string }>) {
  getDb().update(tasks).set(fields).where(eq(tasks.id, id)).run();
}
/** me から見て、そのタスクが出る欄の一覧 */
function bucketsOf(id: string, me: string) {
  const v = sessionView(me);
  return Object.entries(v.buckets)
    .filter(([, list]) => list.some((t) => t.id === id))
    .map(([k]) => k);
}
/** 人間が起票した共有プールのAI委任 */
const pooled = (title: string, extra: Record<string, unknown> = {}) =>
  createTask({ title, status: "todo", assigneeType: "ai", ...extra }, "human");

/* ===== 出てはいけない物が出ない ===== */

test("他のセッションが占有中の作業は、自分の欄に出ない(占有者には inProgress だけ)", () => {
  const t = pooled("V 占有中");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.deepEqual(bucketsOf(t.id, AI2), []);
  assert.deepEqual(bucketsOf(t.id, AI1), ["inProgress"]);
});

test("他のAIを名指ししたタスクは出ない。名指しされたAIには出る", () => {
  const t = pooled("V 名指し", { assigneeId: "claude-code:alpha" });
  assert.deepEqual(bucketsOf(t.id, SOMEONE), []);
  assert.deepEqual(bucketsOf(t.id, AI1), ["delegatedTodo"]);
});

test("予定日が未来(先送り中)の委任は出ない", () => {
  const t = pooled("V 先送り", { scheduledDate: day(5) });
  assert.deepEqual(bucketsOf(t.id, SOMEONE), []);
});

test("人間担当のタスクはAIの委任一覧に出ない", () => {
  const t = createTask({ title: "V 人間担当", status: "todo" }, "human");
  assert.ok(!bucketsOf(t.id, SOMEONE).includes("delegatedTodo"));
});

test("他のセッションが占有中なら、人間のコメントや回答が付いても自分の欄に出さない", () => {
  const t = pooled("V 占有中に指示");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "ここも直して", "human");
  assert.ok(listNeedsResponse().some((n) => n.task.id === t.id), "前提: 返信待ちの一覧には入る");
  assert.deepEqual(bucketsOf(t.id, AI2), []);
  assert.deepEqual(bucketsOf(t.id, AI1), ["inProgress"]);
});

test("自分の占有が切れた作業中は inProgress ではなく委任一覧に出る", () => {
  const t = pooled("V 失効");
  updateTask(t.id, { status: "doing" }, AI1);
  backdate(t.id, { claimedAt: ago(25) });
  assert.deepEqual(bucketsOf(t.id, AI1), ["delegatedTodo"]);
});

test("委任一覧は優先度 → 古い順。待ち行列の件数は共有プールの Todo の数と一致する", () => {
  const before = sessionView(SOMEONE).queueLength;
  const oldest = pooled("V 順 なし");
  backdate(oldest.id, { createdAt: ago(48) });
  const p2 = pooled("V 順 p2", { priority: 2 });
  backdate(p2.id, { createdAt: ago(24) });
  const p1 = pooled("V 順 p1", { priority: 1 });
  // 名指しの委任は共有プールの待ち行列に数えない
  pooled("V 順 名指し", { assigneeId: "claude-code:someone" });
  const v = sessionView(SOMEONE);
  const order = v.buckets.delegatedTodo.map((x) => x.id).filter((id) => [oldest.id, p2.id, p1.id].includes(id));
  assert.deepEqual(order, [p1.id, p2.id, oldest.id]);
  assert.equal(v.queueLength, before + 3);
});

test("返信待ち: 差し戻しや定型記録が最新のタスクは出さない", () => {
  const t = pooled("V 返信");
  addComment(t.id, "📝 週次レビューで「このまま」と判断", "human", "note");
  assert.ok(!listNeedsResponse().some((n) => n.task.id === t.id), "定型記録は会話ではない");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "報告", AI1);
  reviewTask(t.id, "reject", "やり直し", "human");
  assert.ok(!listNeedsResponse().some((n) => n.task.id === t.id), "差し戻しは rejected の経路");
});

test("回答済み: 回答の後でAIが触ったら受け取り済み", () => {
  const t = pooled("V 回答");
  updateTask(t.id, { status: "doing" }, AI1);
  const q = askQuestion(t.id, "どちら?", ["A", "B"], AI1);
  answerQuestion(q.id, "A", "human");
  assert.ok(listAnswered().some((a) => a.task.id === t.id));
  updateTask(t.id, { description: "Aで進める" }, AI1);
  assert.ok(!listAnswered().some((a) => a.task.id === t.id));
});

test("差し戻し: 人間が引き取った物は出さない", () => {
  const t = pooled("V 引き取り");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "報告", AI1);
  reviewTask(t.id, "reject", "違う", "human");
  assert.ok(listRejectedOpen().some((r) => r.task.id === t.id));
  updateTask(t.id, { assigneeType: "human" }, "human");
  assert.ok(!listRejectedOpen().some((r) => r.task.id === t.id));
});

/* ===== 一元化の外側(起票・自動の戻し) ===== */

test("A1: 既に作業中のタスクをAIが作業中に更新すると占有する(別のAIは取れない)", () => {
  const t = pooled("A1 既に作業中");
  updateTask(t.id, { status: "doing" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.equal(getTask(t.id)!.claimedBy, AI1);
  assert.deepEqual(bucketsOf(t.id, AI2), []);
});

test("A1: AIが作業中で起票すると、その場で占有し履歴に残す", () => {
  const t = createTask({ title: "A1 起票", status: "doing", assigneeType: "ai" }, AI1);
  assert.equal(t.claimedBy, AI1);
  const claims = getDb().select().from(activityLog).all().filter((r) => r.taskId === t.id && r.action === "claim");
  assert.equal(claims.length, 1);
});

test("A2/D1: AIは完了で起票できない(完了は complete_task の報告が要る)", () => {
  assert.throws(() => createTask({ title: "A2 完了で起票", status: "done", assigneeType: "ai" }, AI1));
  assert.doesNotThrow(() => createTask({ title: "A2 人間の記録", status: "done" }, "human"));
});

test("A4: 他者待ちに戻ったタスクへの回答も、質問したAIに届く", () => {
  const t = createTask({ title: "A4 キー待ち", status: "waiting_ext", waitingFor: "APIキー", assigneeType: "ai", assigneeId: "claude-code:alpha" }, "human");
  const q = askQuestion(t.id, "催促しますか?", ["する", "しない"], AI1);
  answerQuestion(q.id, "する", "human");
  assert.equal(placeOf(getTask(t.id)!), "waiting_ext");
  assert.deepEqual(bucketsOf(t.id, AI1), ["answered"]);
});

test("A5: 作業中のタスクに人間がコメントしたら、占有者の inProgress に本文を添える", () => {
  const t = pooled("A5 方針変更");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "方針変更: Bでお願いします", "human");
  const item = sessionView(AI1).buckets.inProgress.find((x) => x.id === t.id)!;
  assert.ok(String(item.detail?.humanComment ?? "").includes("方針変更"));
});

test("A5: 差し戻し中のタスクに付いた回答も rejected の項目に添える", () => {
  const t = pooled("A5 差し戻し+回答");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "報告", AI1);
  reviewTask(t.id, "reject", "やり直し", "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const q = askQuestion(t.id, "どこまで?", ["全部", "一部"], AI1);
  answerQuestion(q.id, "全部", "human");
  const item = sessionView(AI1).buckets.rejected.find((x) => x.id === t.id);
  assert.ok(item, "差し戻しの欄に出る");
  assert.ok(String(item!.detail?.answer ?? "").includes("全部"));
});

test("A6/D2: 名指しの寿命は予定日から数える(先送りした当日には外さない)", () => {
  const t = pooled("A6 来週 alpha に", { assigneeId: "claude-code:alpha", scheduledDate: new Date().toLocaleDateString("sv-SE") });
  backdate(t.id, { updatedAt: ago(24 * 10) });
  assert.ok(!staleTasks().some((s) => s.task.id === t.id));
  releaseStaleAssignments();
  assert.equal(getTask(t.id)!.assigneeId, "claude-code:alpha");
});

test("A6: 先送り中(予定日が未来)の作業中は、占有が切れても戻さない", () => {
  // 予定日を先へ動かすと、その場で作業中を解く(#275)。先に始めた作業中(状態を明示)は、占有が切れても戻さない
  const moved = pooled("A6 先送りした作業");
  updateTask(moved.id, { status: "doing" }, AI1);
  assert.equal(updateTask(moved.id, { scheduledDate: day(7) }, "human")?.status, "todo");
  const t = pooled("A6 先に始めた作業");
  updateTask(t.id, { status: "doing", scheduledDate: day(7) }, AI1);
  backdate(t.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  assert.equal(getTask(t.id)!.status, "doing");
});

test("A6/D2: 名指しの日課を共有プールへ戻しても、次回分は元の名指しを引き継ぐ", () => {
  const t = pooled("A6 名指しの日課", { assigneeId: "claude-code:alpha", recur: "day", scheduledDate: new Date().toLocaleDateString("sv-SE") });
  updateTask(t.id, { status: "doing" }, AI1);
  backdate(t.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  assert.equal(getTask(t.id)!.assigneeId, null, "今回分は共有プール");
  updateTask(t.id, { status: "doing" }, AI2);
  reportAndApprove(t.id, AI2);
  const next = getDb().select().from(tasks).all().find((x) => x.recurFrom === t.id)!;
  assert.equal(next.assigneeId, "claude-code:alpha");
});

test("A7: 他者待ちを完了 → 取り消しで戻しても、待ち相手を戻す", () => {
  // 9回目以降: 取り消しは完了・Archive からだけ。完了では待ち相手を消さないので、取り消すと相手ごと戻る
  const t = createTask({ title: "A7 取り消し", status: "waiting_ext", waitingFor: "田中さんの見積もり", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const r = revertStatus(t.id, "human")!;
  assert.equal(placeOf(r!), "waiting_ext");
  assert.equal(r.waitingFor, "田中さんの見積もり");
});

test("A7: 判断待ちを手で他者待ちに戻した時も、質問前の待ち相手を戻す", () => {
  const t = createTask({ title: "A7 手動", status: "waiting_ext", waitingFor: "大家さんの返事" }, "human");
  askQuestion(t.id, "どうする?", undefined, AI1);
  updateTask(t.id, { status: "waiting_ext" }, "human");
  assert.equal(getTask(t.id)!.waitingFor, "大家さんの返事");
});

test("A5(質問2件): 他者待ちから2件質問し、両方答えたら他者待ちに戻る", () => {
  const t = createTask({ title: "2件", status: "waiting_ext", waitingFor: "相手X" }, "human");
  const q1 = askQuestion(t.id, "1?", undefined, AI1);
  const q2 = askQuestion(t.id, "2?", undefined, AI1);
  answerQuestion(q1.id, "a", "human");
  assert.equal(getTask(t.id)!.status, "waiting");
  answerQuestion(q2.id, "b", "human");
  assert.equal(placeOf(getTask(t.id)!), "waiting_ext");
  assert.equal(getTask(t.id)!.waitingFor, "相手X");
});

test("A8/D3: 完了済みの日課を Archive にしても、完了記録と次回分を残す", () => {
  const t = createTask({ title: "A8 日課", status: "doing", recur: "day", scheduledDate: new Date().toLocaleDateString("sv-SE") }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const doneAt = getTask(t.id)!.completedAt;
  updateTask(t.id, { status: "archived" }, "human");
  assert.equal(getTask(t.id)!.completedAt, doneAt);
  assert.equal(getDb().select().from(tasks).all().filter((x) => x.recurFrom === t.id).length, 1);
});

test("繰り返し: 完了 → 取り消し → 再完了で次回分は1つ", () => {
  const t = createTask({ title: "二重", status: "doing", recur: "day", scheduledDate: new Date().toLocaleDateString("sv-SE") }, "human");
  updateTask(t.id, { status: "done" }, "human");
  revertStatus(t.id, "human");
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(getDb().select().from(tasks).all().filter((x) => x.recurFrom === t.id && x.status !== "archived").length, 1);
});

test("A9: 消したタスクの番号を再利用しない", () => {
  createTask({ title: "A9 a" }, "human");
  const b = createTask({ title: "A9 b" }, "human");
  deleteTask(b.id, "human");
  const c = createTask({ title: "A9 c" }, "human");
  assert.ok(c.seq! > b.seq!, `#${c.seq} が #${b.seq} を再利用した`);
});

test("人間担当をAIが占有して作業中にしたら、占有者の inProgress に出る", () => {
  const t = createTask({ title: "人間担当を手伝う", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  assert.deepEqual(bucketsOf(t.id, AI1), ["inProgress"]);
});
