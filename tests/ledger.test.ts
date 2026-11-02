/**
 * 台帳ロジックのユニットテスト。6回目のレビューで再現したバグ(A1〜A9)と、
 * 守り続けたい取り決め(DESIGN.md §6)を固定する。
 * 実行: npm test
 */
import { placeOf } from "../lib/place";
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, questions, tasks } from "../lib/schema";
import {
  addComment,
  claimTask,
  completeTask,
  createTask,
  getTask,
  isAutoNote,
  nextRecurrence,
  releaseStaleAssignments,
  revertStatus,
  reviewTask,
  staleTasks,
  updateTask,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const todayStr = () => new Date().toLocaleDateString("sv-SE");

function backdate(id: string, fields: { updatedAt?: string; claimedAt?: string; createdAt?: string }) {
  getDb().update(tasks).set(fields).where(eq(tasks.id, id)).run();
}
function openQuestionCount(id: string) {
  return getDb().select().from(questions).where(eq(questions.taskId, id)).all().filter((q) => !q.answeredAt).length;
}
/** そのタスクが、共有プールのAIセッションから見てどの欄に出るか */
function bucketOf(id: string, me = "ai:claude-code:someone") {
  const v = sessionView(me);
  const found: string[] = [];
  for (const [key, list] of Object.entries(v.buckets)) {
    if ((list as { id: string }[]).some((t) => t.id === id)) found.push(key);
  }
  return found;
}

test("A4: 人間が判断待ちを完了にすると、質問を取り下げて待ち相手の欄も空にする", () => {
  const t = createTask({ title: "A4 完了", status: "doing", assigneeType: "ai" }, AI);
  askQuestion(t.id, "AとBどちら?", ["A", "B"], AI);
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(openQuestionCount(t.id), 0);
  assert.equal(getTask(t.id)!.waitingFor, null);
});

test("A4/E2: 完了を取り消しても質問は復活させず、Todo に戻して待ち相手の欄を空にする", () => {
  const t = createTask({ title: "A4 取り消し", status: "doing", assigneeType: "ai" }, AI);
  askQuestion(t.id, "続ける?", undefined, AI);
  updateTask(t.id, { status: "done" }, "human");
  const r = revertStatus(t.id, "human")!;
  assert.equal(r.status, "todo");
  assert.equal(r.waitingFor, null);
});

test("A4: 人間が判断待ちを手で Todo に動かしても「質問: …」を残さない", () => {
  const t = createTask({ title: "A4 手動", status: "doing", assigneeType: "ai" }, AI);
  askQuestion(t.id, "どうする?", undefined, AI);
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(getTask(t.id)!.waitingFor, null);
});

test("A5: 他者待ちに質問しても、回答後は他者待ちと待ち相手に戻す", () => {
  const t = createTask({ title: "A5 他者待ち", status: "waiting_ext", waitingFor: "田中さんの見積もり" }, "human");
  const q = askQuestion(t.id, "催促しますか?", ["する", "しない"], AI);
  assert.equal(getTask(t.id)!.status, "waiting");
  answerQuestion(q.id, "しない", "human");
  const after = getTask(t.id)!;
  assert.equal(placeOf(after!), "waiting_ext");
  assert.equal(after.waitingFor, "田中さんの見積もり");
});

test("A1/E1: 人間がAI委任を作業中にしても、AIから見える(委任一覧に出る)", () => {
  const t = createTask({ title: "A1 人間が作業中", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  assert.deepEqual(bucketOf(t.id), ["delegatedTodo"]);
});

test("A1/E1: 占有の無いAIの作業中タスクは、24時間で Todo に戻る", () => {
  const t = createTask({ title: "A1 放置", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  backdate(t.id, { updatedAt: ago(25) });
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.status, "todo");
  assert.equal(after.claimedBy, null);
});

test("A2: 占有者が触っている間は占有が延び、24時間で取り上げない", () => {
  const t = createTask({ title: "A2 作業中", status: "todo", assigneeType: "ai" }, AI);
  updateTask(t.id, { status: "doing" }, AI);
  backdate(t.id, { claimedAt: ago(25), updatedAt: ago(25) });
  addComment(t.id, "途中経過: テストを書いている", AI);
  assert.ok(getTask(t.id)!.claimedAt! > ago(1), "コメントで占有が延びる");
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.claimedBy, AI);
});

test("A2: 占有も活動も24時間止まったAIの作業中は Todo・共有プールへ戻す", () => {
  const t = createTask({ title: "A2 落ちた", status: "todo", assigneeType: "ai", assigneeId: "alpha" }, AI);
  updateTask(t.id, { status: "doing" }, AI);
  backdate(t.id, { claimedAt: ago(25), updatedAt: ago(25) });
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.status, "todo");
  assert.equal(after.claimedBy, null);
  assert.equal(after.assigneeId, null);
});

test("A3: AIが人間担当を占有して止まっても、占有だけ外して停滞に残さない", () => {
  const t = createTask({ title: "A3 人間担当", status: "todo" }, "human");
  claimTask(t.id, AI);
  backdate(t.id, { claimedAt: ago(25), updatedAt: ago(25) });
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.claimedBy, null);
  assert.equal(after.status, "todo");
  assert.ok(!staleTasks().some((s) => s.task.id === t.id && s.kind === "claim_expired"));
});

test("A9: doing による自動の占有も履歴に残す", () => {
  const t = createTask({ title: "A9 履歴", status: "todo", assigneeType: "ai" }, AI);
  updateTask(t.id, { status: "doing" }, AI);
  const log = getDb()
    .select()
    .from(activityLog)
    .all()
    .filter((r) => r.taskId === t.id && r.action === "claim");
  assert.equal(log.length, 1);
});

test("A6/E3: 毎月の繰り返しは月末で丸め、月末日は毎月末日として扱う", () => {
  assert.equal(nextRecurrence("2026-01-31", "month", "2026-01-31"), "2026-02-28");
  assert.equal(nextRecurrence("2026-02-28", "month", "2026-02-28"), "2026-03-31");
  assert.equal(nextRecurrence("2026-03-31", "month", "2026-03-31"), "2026-04-30");
  assert.equal(nextRecurrence("2026-01-15", "month", "2026-01-15"), "2026-02-15");
  assert.equal(nextRecurrence("2026-01-31", "2m", "2026-01-31"), "2026-03-31");
});

test("A7: 1つのタスクはAIの開始情報の1つの欄にだけ出る", () => {
  const t = createTask({ title: "A7 差し戻し+回答", status: "doing", assigneeType: "ai" }, AI);
  const q = askQuestion(t.id, "仕様は?", ["X", "Y"], AI);
  answerQuestion(q.id, "X", "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "報告", AI);
  reviewTask(t.id, "reject", "やり直し", "human");
  // AIが起票したタスクは起票したAIの担当になる。そのセッションから見る
  assert.deepEqual(bucketOf(t.id, AI), ["rejected"]);
});

test("A9: 先送り中(予定日が未来)の差し戻しは出さない", () => {
  const t = createTask({ title: "A9 先送り", status: "doing", assigneeType: "ai" }, AI);
  completeTask(t.id, "報告", AI);
  reviewTask(t.id, "reject", "あとで", "human");
  const future = new Date(Date.now() + 20 * 86400_000).toLocaleDateString("sv-SE");
  updateTask(t.id, { scheduledDate: future }, "human");
  assert.deepEqual(bucketOf(t.id), []);
});

test("不変条件: 着手できる未完了のAI担当は、担当のセッションのどこかの欄に必ず出る", () => {
  const shownFor = (me: string) =>
    new Set(Object.values(sessionView(me).buckets).flat().map((t) => (t as { id: string }).id));
  const today = todayStr();
  const open = getDb()
    .select()
    .from(tasks)
    .all()
    .filter(
      (t) =>
        t.assigneeType === "ai" &&
        ["todo", "doing"].includes(t.status) &&
        !(t.scheduledDate && t.scheduledDate > today) &&
        !(t.claimedBy && t.claimedAt && t.claimedAt > ago(24))
    );
  assert.ok(open.length > 0);
  for (const t of open) {
    const me = t.assigneeId ? `ai:${t.assigneeId}` : "ai:claude-code:someone";
    assert.ok(shownFor(me).has(t.id), `#${t.seq} ${t.title} が ${me} のどの欄にも出ない`);
  }
});

test("取り決め: AIは未回答の質問を残したまま完了できず、Todo に戻すと取り下げられる", () => {
  const t = createTask({ title: "取り下げ", status: "doing", assigneeType: "ai" }, AI);
  askQuestion(t.id, "確認?", undefined, AI);
  assert.throws(() => completeTask(t.id, "報告", AI), /未回答の質問/);
  updateTask(t.id, { status: "todo" }, AI);
  assert.equal(openQuestionCount(t.id), 0);
});

test("取り決め: 日課も自動承認しない。報告では次の回を作らず、差し戻しはこの回でやり直す。完了にすると次の回ができる(#459)", () => {
  const t = createTask(
    { title: "日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "ログを確認", scheduledDate: todayStr() },
    "human"
  );
  const nextOf = () => getDb().select().from(tasks).all().filter((x) => x.recurFrom === t.id);
  updateTask(t.id, { status: "doing" }, AI);
  const done = completeTask(t.id, "報告", AI)!.task;
  assert.equal(done.reviewedBy, null, "日課の報告も、人間が完了にするか選ぶ(#268)");
  assert.equal(done.status, "doing", "報告待ちは作業中のまま");
  assert.equal(nextOf().length, 0, "次の回は完了にするまで作らない");
  reviewTask(t.id, "reject", "ログ未確認", "human");
  assert.equal(getTask(t.id)!.status, "todo", "この回でやり直す");
  assert.throws(() => reviewTask(t.id, "undo", undefined, "human"));
  updateTask(t.id, { status: "doing" }, AI);
  const redo = completeTask(t.id, "やり直した", AI)!.task;
  assert.equal(redo.reviewedBy, null, "差し戻し後のやり直しも人間が選ぶ");
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(getTask(t.id)!.completedBy, AI, "完了者は報告したAI");
  assert.equal(nextOf().length, 1, "完了にすると次の回ができる");
});

test("取り決め: 他セッションの占有中は AI の書き込みを拒否する", () => {
  const t = createTask({ title: "占有", status: "todo", assigneeType: "ai" }, AI);
  updateTask(t.id, { status: "doing" }, AI);
  assert.throws(() => updateTask(t.id, { title: "横取り" }, AI2));
});

test("C2: 人間側の停滞は人間のコメントで判定し、待ちは8日で停滞にする", () => {
  const w = createTask({ title: "C2 待ち", status: "waiting_ext", waitingFor: "相手" }, "human");
  backdate(w.id, { updatedAt: ago(24 * 6) });
  assert.ok(!staleTasks().some((s) => s.task.id === w.id), "6日はまだ停滞ではない");
  backdate(w.id, { updatedAt: ago(24 * 9) });
  assert.ok(staleTasks().some((s) => s.task.id === w.id && s.kind === "waiting_stale"));
  addComment(w.id, "📝 週次レビューで「このまま待つ」と判断", "human", "note");
  assert.ok(!staleTasks().some((s) => s.task.id === w.id), "人間の判断の記録で外れる");
  const b = createTask({ title: "C2 Backlog", status: "backlog" }, "human");
  backdate(b.id, { updatedAt: ago(24 * 20) });
  addComment(b.id, "メモ: 関連資料あり", AI);
  assert.ok(staleTasks().some((s) => s.task.id === b.id && s.kind === "backlog_stale"), "AIのメモでは放置が消えない");
});

test("C1: 共有プールの未着手は停滞ではなく待ち行列として数える", () => {
  const t = createTask({ title: "C1 共有", status: "todo", assigneeType: "ai" }, "human");
  backdate(t.id, { updatedAt: ago(30) });
  assert.ok(!staleTasks().some((s) => s.task.id === t.id));
  assert.ok(sessionView("ai:claude-code:someone").queueLength >= 1);
  const named = createTask({ title: "C1 名指し", status: "todo", assigneeType: "ai", assigneeId: "gamma" }, "human");
  backdate(named.id, { updatedAt: ago(30) });
  assert.ok(staleTasks().some((s) => s.task.id === named.id && s.kind === "ai_unstarted"));
});

test("C3: 定型記録は種類で見分け、人間が絵文字で始めた指示は会話として扱う", () => {
  assert.equal(isAutoNote({ text: "📅 来週月曜までにやって", kind: undefined }), false);
  assert.equal(isAutoNote({ text: "📅 週次レビューで締切を 10/10 に変更", kind: "note" }), true);
  const t = createTask({ title: "C3 指示", status: "todo", assigneeType: "ai" }, "human");
  addComment(t.id, "📅 来週月曜までにやって", "human");
  assert.deepEqual(bucketOf(t.id), ["needsResponse"]);
});
