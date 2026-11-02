/**
 * 8回目のレビュー対応のテスト。
 * - QA が再現したバグ(A1〜A11)を、直す前に失敗する形で固定する
 * - 変異テストで素通りした壊し方(検収・自動承認・繰り返し・質問・占有・自動の戻し・見え方・担当の既定値)を塞ぐ
 * 7回目の「29/30」はテストのすぐ近くの壊し方しか測れていなかった。新しい壊し方36個のうち32個が素通りした
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, questions, tasks } from "../lib/schema";
import {
  addComment,
  claimTask,
  createTask,
  deleteTask,
  getTask,
  listNeedsResponse,
  ValidationError,
  listUnreviewed,
  nextRecurrence,
  promoteScheduled,
  releaseStaleAssignments,
  revertStatus,
  reviewTask,
  staleTasks,
  updateTask,
} from "../lib/tasks";
import { answerQuestion, askQuestion, listOpenQuestions } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { completeTask } from "../lib/tasks";
import { reportAndApprove, reportWithOpenNext } from "./reports";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const today = () => new Date().toLocaleDateString("sv-SE");
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

function backdate(id: string, fields: Partial<{ updatedAt: string; claimedAt: string; createdAt: string; completedAt: string; reportedAt: string }>) {
  getDb().update(tasks).set(fields).where(eq(tasks.id, id)).run();
}
const nextOf = (id: string) => getDb().select().from(tasks).all().filter((x) => x.recurFrom === id);
const openNext = (id: string) => nextOf(id).filter((x) => !["done", "archived"].includes(x.status));
function bucketsOf(id: string, me: string) {
  const v = sessionView(me);
  return Object.entries(v.buckets)
    .filter(([, list]) => list.some((t) => t.id === id))
    .map(([k]) => k);
}
/** AIが日課を報告し、次の回が開いている(差し戻しは次の回へ引き継ぐ形。tests/reports.ts) */
function aiDaily(title: string, extra: Record<string, unknown> = {}) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK", scheduledDate: today(), ...extra }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  reportWithOpenNext(t.id, AI1);
  return t;
}

/* ===== A: QA が再現したバグ ===== */

test("A1: AIは取り消しで報告なしの完了に戻せない", () => {
  const t = createTask({ title: "A1", status: "doing" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  updateTask(t.id, { status: "todo" }, "human");
  assert.throws(() => revertStatus(t.id, AI1));
  assert.equal(getTask(t.id)!.status, "todo");
  // 9回目以降: 取り消しは完了・Archive からだけ(人間でも Todo からは戻さない)
  assert.throws(() => revertStatus(t.id, "human"));
  // AIの報告を完了にした物は、人間の取り消しで戻せる。報告待ちは完了ではないので取り消しの対象にしない(#459)
  const a = createTask({ title: "A1 AIの完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  completeTask(a.id, "報告", AI1);
  assert.throws(() => revertStatus(a.id, "human"));
  reviewTask(a.id, "approve", undefined, "human");
  assert.equal(revertStatus(a.id, "human")!.status, "doing");
});

for (const [label, move] of [
  ["判断待ち", (id: string) => askQuestion(id, "今日もやる?", undefined, AI2)],
  ["他者待ち", (id: string) => updateTask(id, { status: "waiting_ext", waitingFor: "相手" }, "human")],
  ["Inbox", (id: string) => updateTask(id, { status: "inbox" }, "human")],
] as const) {
  test(`A2: 次回分が${label}でも、日課の差し戻しは次回分へ引き継ぎ、2本開かない`, () => {
    const t = aiDaily(`A2 ${label}`);
    const next = nextOf(t.id)[0];
    move(next.id);
    reviewTask(t.id, "reject", "やり直し", "human");
    assert.equal(getTask(t.id)!.status, "done");
    assert.equal(openNext(t.id).length, 1);
  });
}

test("A2: Todo・作業中の次回分へも引き継ぐ", () => {
  const t = aiDaily("A2 todo");
  updateTask(nextOf(t.id)[0].id, { status: "todo" }, "human");
  reviewTask(t.id, "reject", "やり直し", "human");
  assert.equal(getTask(t.id)!.status, "done");
});

test("A3: AIは Archive にできない(更新でも起票でも)", () => {
  const t = createTask({ title: "A3", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.throws(() => updateTask(t.id, { status: "archived" }, AI1));
  assert.throws(() => createTask({ title: "A3 起票", status: "archived", assigneeType: "ai" }, AI1));
});

test("A3: 報告待ちを人間が Archive にすると「取り下げる」になる。取り消すと報告待ちへ戻り、承認できる(#459)", () => {
  const t = createTask({ title: "A3 片付け", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "報告", AI1);
  updateTask(t.id, { status: "archived" }, "human");
  assert.ok(!listUnreviewed().some((x) => x.id === t.id), "選び済み");
  assert.equal(getTask(t.id)!.reviewedBy, "human");
  assert.equal(getTask(t.id)!.completedAt, null, "完了にはしない");
  reviewTask(t.id, "undo", undefined, "human");
  assert.ok(listUnreviewed().some((x) => x.id === t.id));
  assert.equal(reviewTask(t.id, "approve", undefined, "human")!.reviewedBy, "human");
});

test("A4: 他のセッションの占有中は、AIは削除できない。コメントは申し送りとして書ける(#275。人間はどちらもできる)", () => {
  const t = createTask({ title: "A4", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.throws(() => deleteTask(t.id, AI2));
  assert.ok(addComment(t.id, "横から", AI2));
  assert.ok(addComment(t.id, "人間の指示", "human"));
  assert.ok(addComment(t.id, "途中経過", AI1));
});

test("A5: 毎月の繰り返しは、締切も月単位で進める(10/31 → 11/30。12/1 にずれない)", () => {
  const sched = today();
  const [y, m] = sched.split("-").map(Number);
  const last = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, "0")}-${String(new Date(yy, mm, 0).getDate()).padStart(2, "0")}`;
  const t = createTask({ title: "A5 月次", status: "doing", recur: "month", scheduledDate: sched, dueDate: last(y, m) }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf(t.id)[0];
  const [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1];
  // 締切は翌月に収まる(12/1 にずれない)。日は最初の回の日に合わせる(addMonthsAnchored)ので、
  // 31日なら翌月の月末、30日(11月など)なら翌月の30日になる。今月が30日までの月でも通るように、翌月の末日では決め打ちしない
  const dueDay = Number(last(y, m).slice(8, 10));
  const nextLast = Number(last(ny, nm).slice(8, 10));
  assert.equal(next.dueDate, `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(dueDay, nextLast)).padStart(2, "0")}`);
});

test("A6: 先送り中の Backlog・Inbox で質問しても、回答後は元の置き場へ戻る", () => {
  const b = createTask({ title: "A6 先送り", status: "backlog", assigneeType: "ai", scheduledDate: day(10) }, "human");
  answerQuestion(askQuestion(b.id, "やる?", undefined, AI1).id, "やる", "human");
  assert.equal(getTask(b.id)!.status, "backlog");
  assert.equal(getTask(b.id)!.scheduledDate, day(10));
  const i = createTask({ title: "A6 Inbox", status: "inbox" }, "human");
  answerQuestion(askQuestion(i.id, "何これ?", undefined, AI1).id, "メモ", "human");
  assert.equal(getTask(i.id)!.status, "inbox");
  // Todo・作業中からの質問は Todo で再開する
  const d = createTask({ title: "A6 作業中", status: "todo", assigneeType: "ai" }, "human");
  updateTask(d.id, { status: "doing" }, AI1);
  answerQuestion(askQuestion(d.id, "どっち?", undefined, AI1).id, "A", "human");
  assert.equal(getTask(d.id)!.status, "todo");
});

test("A7: 人間担当のタスクへの質問の回答は、質問したセッションにだけ届く", () => {
  const t = createTask({ title: "A7 人間担当", status: "todo" }, "human");
  answerQuestion(askQuestion(t.id, "締切いつ?", undefined, AI1).id, "金曜", "human");
  assert.deepEqual(bucketsOf(t.id, AI1), ["answered"]);
  assert.ok(!bucketsOf(t.id, AI2).includes("answered"));
  // 受け取りのコメントで消える
  addComment(t.id, "了解", AI1);
  assert.ok(!bucketsOf(t.id, AI1).includes("answered"));
});

test("A8: 判断待ちには質問でしか入れない(手の移動・起票は拒否、質問の残る取り消しは可)", () => {
  const t = createTask({ title: "A8", status: "doing" }, "human");
  assert.throws(() => updateTask(t.id, { status: "waiting" }, "human"));
  assert.throws(() => updateTask(t.id, { status: "waiting" }, AI1));
  assert.throws(() => createTask({ title: "A8 起票", status: "waiting" }, "human"));
  askQuestion(t.id, "どれ?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(getTask(t.id)!.status, "todo", "動かすと質問は取り下げ");
  const u = createTask({ title: "A8 取り消し", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(u.id, "1?", undefined, AI1);
  askQuestion(u.id, "2?", undefined, AI1);
  // 判断待ち → 完了 → 取り消し: 質問は取り下げ済みなので Todo
  updateTask(u.id, { status: "done" }, "human");
  assert.equal(revertStatus(u.id, "human")!.status, "todo");
});

test("A9: 質問中のタスクへの人間コメントは、返信待ちに出さない", () => {
  const t = createTask({ title: "A9", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "どっち?", ["A", "B"], AI1);
  addComment(t.id, "資料を見てから答える", "human");
  assert.ok(!listNeedsResponse().some((n) => n.task.id === t.id));
});

test("A10: 作業中の次回分へ引き継いだ差し戻しは、作業中のセッションの項目に添える", () => {
  const t = aiDaily("A10 日課");
  const next = nextOf(t.id)[0];
  updateTask(next.id, { status: "todo", scheduledDate: today() }, "human");
  updateTask(next.id, { status: "doing" }, AI2);
  reviewTask(t.id, "reject", "数字が違う", "human");
  const item = sessionView(AI2).buckets.inProgress.find((x) => x.id === next.id);
  assert.ok(item, "作業中に出る");
  assert.ok(String(item!.detail?.rejection ?? "").includes("数字が違う"));
});

test("A10: 他者待ちへ手で戻す時、前のサイクルの待ち相手は戻さない", () => {
  const t = createTask({ title: "A10 前サイクル", status: "waiting_ext", waitingFor: "田中さん" }, "human");
  answerQuestion(askQuestion(t.id, "催促?", undefined, AI1).id, "まだ", "human");
  updateTask(t.id, { status: "todo", waitingFor: "" }, "human");
  askQuestion(t.id, "別件?", undefined, AI1);
  // 24回目: 相手の分からない他者待ちは作らない(前のサイクルの相手でも埋めない)
  assert.throws(() => updateTask(t.id, { status: "waiting_ext" }, "human"), /waitingFor/);
  assert.notEqual(getTask(t.id)!.waitingFor, "田中さん");
});

test("A11: 入力の型と範囲を確かめる(REST・MCP・画面で同じ)", () => {
  // 拒否の理由がその欄であること(別の検証にたまたま引っかかって通ったことにしない)
  const bad: [Record<string, unknown>, RegExp][] = [
    [{ title: 123 }, /title/],
    [{ title: "x".repeat(600) }, /title/],
    [{ title: "p", priority: 99 }, /priority/],
    [{ title: "p", priority: "high" }, /priority/],
    [{ title: "e", estimateMin: -10 }, /estimateMin/],
    [{ title: "e", estimateMin: "abc" }, /estimateMin/],
    [{ title: "s", sortOrder: "abc" }, /sortOrder/],
    [{ title: "b", timeBlockStart: "garbage" }, /timeBlockStart/],
    [{ title: "b", timeBlockStart: "2026-10-05T10:00:00", timeBlockEnd: "2026-10-05T09:00:00" }, /タイムブロック/],
    [{ title: "p", parentId: "no-such" }, /parent/],
    [{ title: "r", recur: "999m" }, /recur/],
    [{ title: "a", assigneeId: 5 }, /assigneeId/],
    [{ title: "d", dueDate: "2026-02-30" }, /dueDate/],
  ];
  for (const [input, why] of bad) {
    assert.throws(
      () => createTask(input as never, "human"),
      (e: unknown) => e instanceof ValidationError && why.test(e.message),
      JSON.stringify(input).slice(0, 60)
    );
  }
  const t = createTask({ title: "自己参照" }, "human");
  assert.throws(() => updateTask(t.id, { parentId: t.id }, "human"));
  const child = createTask({ title: "子", parentId: t.id }, "human");
  assert.throws(() => updateTask(t.id, { parentId: child.id }, "human"), ValidationError, "循環");
  assert.throws(() => updateTask(t.id, { status: "bogus" }, "human"));
  // 解除(null・空文字)は通る
  assert.doesNotThrow(() => updateTask(t.id, { dueDate: null as never, priority: null as never }, "human"));
});

/* ===== 変異テストで素通りした壊し方を塞ぐ ===== */

test("検収: AIは検収できない。未完了は検収できない。人間の完了は検収キューに出ない", () => {
  const t = createTask({ title: "検収 AI", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  // AIは完了にできない。報告は complete_task だけ(#459)
  assert.throws(() => updateTask(t.id, { status: "done" }, AI1), /complete_task/);
  completeTask(t.id, "報告", AI1);
  assert.throws(() => reviewTask(t.id, "approve", undefined, AI1));
  const open = createTask({ title: "検収 未完了", status: "todo" }, "human");
  assert.throws(() => reviewTask(open.id, "approve", undefined, "human"));
  const mine = createTask({ title: "検収 人間", status: "doing" }, "human");
  updateTask(mine.id, { status: "done" }, "human");
  assert.ok(!listUnreviewed().some((x) => x.id === mine.id));
});

test("検収: 検収待ちの停滞は48時間から(24時間では出さない)", () => {
  const t = createTask({ title: "検収待ち", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "報告", AI1);
  backdate(t.id, { reportedAt: ago(30), updatedAt: ago(30) });
  assert.ok(!staleTasks().some((s) => s.task.id === t.id));
  backdate(t.id, { reportedAt: ago(50), updatedAt: ago(50) });
  assert.ok(staleTasks().some((s) => s.task.id === t.id && s.kind === "review_stale"));
});

test("自動承認: 受け入れ条件なしの日課・人間が完了した日課は自動承認しない", () => {
  const noAc = createTask({ title: "条件なし日課", status: "todo", assigneeType: "ai", recur: "day", scheduledDate: today() }, "human");
  updateTask(noAc.id, { status: "doing" }, AI1);
  completeTask(noAc.id, "報告", AI1);
  assert.equal(getTask(noAc.id)!.reviewedAt, null);
  assert.equal(getTask(noAc.id)!.status, "doing", "報告待ち");
  const human = createTask({ title: "人間の日課", status: "doing", recur: "day", acceptance: "OK", scheduledDate: today() }, "human");
  updateTask(human.id, { status: "done" }, "human");
  assert.equal(getTask(human.id)!.reviewedBy, null);
});

test("繰り返し: 触った次回分は取り消しで消さず、再完了でも次回分を二重に作らない", () => {
  const t = createTask({ title: "触った次回分", status: "doing", recur: "day", scheduledDate: today() }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf(t.id)[0];
  updateTask(next.id, { description: "メモ" }, "human");
  revertStatus(t.id, "human");
  assert.ok(getTask(next.id), "触った次回分は残る");
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(openNext(t.id).length, 1);
});

test("繰り返し: 止めたら作成済みの次回分も止まる", () => {
  const t = createTask({ title: "止める", status: "doing", recur: "day", scheduledDate: today() }, "human");
  updateTask(t.id, { status: "done" }, "human");
  updateTask(t.id, { recur: "" }, "human");
  assert.equal(nextOf(t.id)[0].recur, null);
});

test("繰り返し: 平日は週末を飛ばし、次回分は今日より後", () => {
  assert.equal(nextRecurrence("2026-10-09", "weekday", "2026-10-09"), "2026-10-12");
  assert.equal(nextRecurrence("2026-10-03", "day", "2026-10-05"), "2026-10-06");
});

test("質問: 完了済みには質問できず、未回答の一覧から外れる。AIは回答できない", () => {
  const t = createTask({ title: "質問 完了", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "?", undefined, AI1);
  assert.throws(() => answerQuestion(q.id, "自分で答える", AI1));
  // 古いデータ等で、未回答の質問を残したまま完了したタスク(画面の操作では取り下げられる)
  getDb().update(tasks).set({ status: "done" }).where(eq(tasks.id, t.id)).run();
  assert.ok(!listOpenQuestions().some((x) => x.id === q.id));
  assert.throws(() => askQuestion(t.id, "もう一つ", undefined, AI1));
});

test("占有: 完了済みは claim できない。切れた占有は他のAIが取れて、書き込みも拒否しない", () => {
  const done = createTask({ title: "占有 完了", status: "doing" }, "human");
  updateTask(done.id, { status: "done" }, "human");
  assert.throws(() => claimTask(done.id, AI1));
  const t = createTask({ title: "占有 切れ", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.equal(claimTask(t.id, AI2).ok, false);
  backdate(t.id, { claimedAt: ago(25) });
  assert.doesNotThrow(() => updateTask(t.id, { description: "引き継ぐ" }, AI2));
  assert.equal(claimTask(t.id, AI2).ok, true);
});

test("占有: 他人のコメントでは延びない。担当が人間のままの更新では外れない", () => {
  const t = createTask({ title: "占有 延長", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  backdate(t.id, { claimedAt: ago(5) });
  const before = getTask(t.id)!.claimedAt;
  addComment(t.id, "人間のメモ", "human");
  assert.equal(getTask(t.id)!.claimedAt, before);
  updateTask(t.id, { assigneeType: "human", title: "占有 延長(改)" }, "human");
  assert.equal(getTask(t.id)!.claimedBy, AI1);
});

test("自動の浮上と戻し: 予定日が今日の Backlog は浮上する。人間担当の占有切れは状態を変えない", () => {
  const b = createTask({ title: "今日浮上", status: "backlog", scheduledDate: today() }, "human");
  promoteScheduled();
  assert.equal(getTask(b.id)!.status, "todo");
  const h = createTask({ title: "人間担当の占有切れ", status: "doing" }, "human");
  claimTask(h.id, AI1);
  backdate(h.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  assert.equal(getTask(h.id)!.status, "doing");
  assert.equal(getTask(h.id)!.assigneeType, "human");
  assert.equal(getTask(h.id)!.claimedBy, null);
});

test("見え方: 人間側の停滞はAIの欄に出さず件数だけ。AI担当の Backlog は停滞に出す", () => {
  const h = createTask({ title: "人間の古い待ち", status: "waiting_ext", waitingFor: "誰か" }, "human");
  backdate(h.id, { updatedAt: ago(24 * 10) });
  const v = sessionView(AI1);
  assert.ok(!v.buckets.stale.some((x) => x.id === h.id));
  assert.ok(v.humanStaleCount >= 1);
  const aiBacklog = createTask({ title: "AI担当のBacklog", status: "backlog", assigneeType: "ai" }, "human");
  assert.ok(staleTasks().some((s) => s.task.id === aiBacklog.id && s.kind === "ai_backlog"));
});

test("見え方: 占有の無い作業中は待ち行列に数えない。完了済みへのコメントは返信待ちに出さない", () => {
  const before = sessionView(AI1).queueLength;
  const d = createTask({ title: "作業中(占有なし)", status: "doing", assigneeType: "ai" }, "human");
  assert.equal(sessionView(AI1).queueLength, before);
  assert.ok(sessionView(AI1).buckets.delegatedTodo.some((x) => x.id === d.id));
  const done = createTask({ title: "完了済み", status: "doing", assigneeType: "ai" }, "human");
  updateTask(done.id, { status: "done" }, "human");
  addComment(done.id, "ありがとう", "human");
  assert.ok(!listNeedsResponse().some((n) => n.task.id === done.id));
});

test("担当の既定値: AIの起票は起票者を名指し。人間担当へ戻すと名指しを外し、AIへ戻すと起票者に戻る", () => {
  const t = createTask({ title: "AIの起票", status: "todo", assigneeType: "ai" }, AI1);
  assert.equal(t.assigneeId, "claude-code:alpha");
  updateTask(t.id, { assigneeType: "human" }, "human");
  assert.equal(getTask(t.id)!.assigneeId, null);
  updateTask(t.id, { assigneeType: "ai" }, "human");
  assert.equal(getTask(t.id)!.assigneeId, "claude-code:alpha");
});

test("質問: 回答済みの質問の数は質問ごとに数える(取り下げ・回答の後に残らない)", () => {
  const t = createTask({ title: "質問の数", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(t.id, "1?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  const open = getDb().select().from(questions).all().filter((q) => q.taskId === t.id && !q.answeredAt);
  assert.equal(open.length, 0);
});

test("履歴: 同じ人の続けての更新は1件にまとめる(1文字ごとに記録を残さない)", () => {
  const t = createTask({ title: "あ" }, "human");
  for (const title of ["あい", "あいう", "あいうえ"]) updateTask(t.id, { title }, "human");
  const updates = getDb().select().from(activityLog).all().filter((a) => a.taskId === t.id && a.action === "update");
  assert.equal(updates.length, 1);
  assert.equal(JSON.parse(updates[0].detail!).title, "あいうえ");
  // 別の人の更新は別の記録
  updateTask(t.id, { description: "AIのメモ" }, AI1);
  assert.equal(getDb().select().from(activityLog).all().filter((a) => a.taskId === t.id && a.action === "update").length, 2);
});

