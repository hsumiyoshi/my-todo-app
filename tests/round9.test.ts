/**
 * 9回目のレビュー対応のテスト。
 * - AIの書き込みの制限(人間の判断を上書きしない・名前の無いセッション・削除)を固定する
 * - 取り消し・完了報告・定型記録・端末の識別子・毎月の繰り返しの直しを固定する
 * - 9回目に QA が考えた壊し方 57個のうち 36個が素通りした。その穴を塞ぐ
 */
import { placeOf } from "../lib/place";
import "./setup";
import { reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment,
  addNote,
  claimTask,
  completeTask,
  createTask,
  deleteTask,
  findTaskByClientId,
  getTask,
  listAnswered,
  listRejectedOpen,
  revertStatus,
  reviewTask,
  staleTasks,
  updateTask,
  nextRecurrence,
  releaseStaleAssignments,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { isQueued, sessionView } from "../lib/aiView";
import { buildBriefing } from "../lib/briefing";
import { parseQuickInput } from "../lib/quickparse";
import { ANONYMOUS_AI, anonymousWriteError } from "../lib/auth";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const today = () => new Date().toLocaleDateString("sv-SE");
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

function backdate(id: string, fields: Partial<{ updatedAt: string; claimedAt: string; createdAt: string; completedAt: string }>) {
  getDb().update(tasks).set(fields).where(eq(tasks.id, id)).run();
}
/** タスクの履歴(コメント・更新)を古くする。同じミリ秒の記録の前後を確かにするため */
function backdateLogs(taskId: string, at: string) {
  getDb().update(activityLog).set({ createdAt: at }).where(eq(activityLog.taskId, taskId)).run();
}
const logsOf = (id: string, action: string) =>
  getDb().select().from(activityLog).where(and(eq(activityLog.taskId, id), eq(activityLog.action, action))).all();
const nextOf = (id: string) => getDb().select().from(tasks).all().filter((x) => x.recurFrom === id);
function bucketsOf(id: string, me: string) {
  const v = sessionView(me);
  return Object.entries(v.buckets)
    .filter(([, list]) => list.some((t) => t.id === id))
    .map(([k]) => k);
}
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
/** AIが着手して報告つきで完了する */
function aiDone(title: string, extra: Record<string, unknown> = {}, actor = AI1) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", acceptance: "OK", ...extra }, "human");
  updateTask(t.id, { status: "doing" }, actor);
  completeTask(t.id, "やった", actor);
  return t;
}

/* ===== AIの書き込みの制限 ===== */

test("AIの更新: 人間が書いたタイトル・受け入れ条件は変えられない(AI自身の起票なら変えられる)", () => {
  const h = createTask({ title: "人間の発注", status: "todo", assigneeType: "ai", acceptance: "全部" }, "human");
  throwsWith(() => updateTask(h.id, { title: "緩めた発注" }, AI1), /タイトル/);
  throwsWith(() => updateTask(h.id, { acceptance: "一部でよい" }, AI1), /受け入れ条件/);
  // 同じ値を送るだけなら通す(画面と同じ形の更新を拒まない)
  assert.ok(updateTask(h.id, { title: "人間の発注", acceptance: "全部", description: "メモ" }, AI1));
  // 人間は変えられる
  assert.equal(updateTask(h.id, { title: "直した発注" }, "human")?.title, "直した発注");
  const own = createTask({ title: "AIの起票", status: "todo", assigneeType: "ai" }, AI1);
  assert.equal(updateTask(own.id, { title: "AIが直した" }, AI1)?.title, "AIが直した");
});

test("AIの更新: 着手・完了は Todo・作業中からだけ(Backlog・Inbox・他者待ちは人間の判断)", () => {
  for (const status of ["backlog", "inbox", "waiting_ext"] as const) {
    const t = createTask({ title: `AI ${status}`, status, assigneeType: "ai", waitingFor: status === "waiting_ext" ? "税理士" : undefined }, "human");
    throwsWith(() => updateTask(t.id, { status: "doing" }, AI1), /着手・完了できません/);
    throwsWith(() => completeTask(t.id, "やった", AI1), /着手・完了できません/);
    assert.equal(placeOf(getTask(t.id)!), status);
  }
  // 人間は Backlog から直接着手できる
  const h = createTask({ title: "人間の Backlog", status: "backlog" }, "human");
  assert.equal(updateTask(h.id, { status: "doing" }, "human")?.status, "doing");
});

test("AIの更新: 判断待ちは質問したセッションの物(他のセッションは状態も占有も動かせない)", () => {
  const t = createTask({ title: "質問中", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(t.id, "AかBか", undefined, AI1);
  throwsWith(() => updateTask(t.id, { status: "todo" }, AI2), /他のセッションの質問/);
  throwsWith(() => claimTask(t.id, AI2), /他のセッションの質問/);
  // 待ち相手(「質問: …」)は質問した本人でも書き換えない
  throwsWith(() => updateTask(t.id, { waitingFor: "別の相手" }, AI1), /待ち相手/);
  // 質問した本人は claim できる(回答待ちの間に下調べを続ける)
  assert.equal(claimTask(t.id, AI1).ok, true);
});

test("AIの削除: 自分が起票し人間の手が入っていない物だけ。子は親を外して残る", () => {
  const human = createTask({ title: "人間の Inbox" }, "human");
  throwsWith(() => deleteTask(human.id, AI1), /削除できる/);
  const other = createTask({ title: "別のAIの起票", status: "todo", assigneeType: "ai" }, AI2);
  throwsWith(() => deleteTask(other.id, AI1), /削除できる/);
  const touched = createTask({ title: "人間がコメントした", status: "todo", assigneeType: "ai" }, AI1);
  addComment(touched.id, "これは残して", "human");
  throwsWith(() => deleteTask(touched.id, AI1), /削除できる/);
  const done = createTask({ title: "完了したAIの起票", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(done.id, { status: "doing" }, AI1);
  completeTask(done.id, "やった", AI1);
  throwsWith(() => deleteTask(done.id, AI1), /削除できる/);

  const parent = createTask({ title: "AIの下書き", status: "todo", assigneeType: "ai" }, AI1);
  const child = createTask({ title: "子", parentId: parent.id }, AI1);
  assert.equal(deleteTask(parent.id, AI1), true);
  assert.equal(getTask(parent.id), null);
  assert.equal(getTask(child.id)?.parentId, null);
  // 親が消えた子の下にも子を作れる
  assert.ok(createTask({ title: "孫", parentId: child.id }, "human"));
  // 自分の起票でも、他のセッションが占有している間は消せない
  const held = createTask({ title: "占有された起票", status: "todo", assigneeType: "ai" }, AI2);
  claimTask(held.id, AI1);
  throwsWith(() => deleteTask(held.id, AI2), /作業占有中/);
  // 人間はどれでも消せる
  assert.equal(deleteTask(human.id, "human"), true);
});

test("名前の無いAIセッション(ai:unknown)の書き込みは止める", () => {
  assert.match(anonymousWriteError(ANONYMOUS_AI) ?? "", /X-Actor-Id/);
  assert.equal(anonymousWriteError(AI1), null);
  assert.equal(anonymousWriteError("human"), null);
});

/* ===== 取り消し ===== */

test("取り消し: 完了・Archive からだけ。直前の置き場へ戻し、状態が変わっていれば何もしない", () => {
  const t = createTask({ title: "作業中から完了", status: "doing" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  // 別の端末で既に戻された後の取り消しは、何も変えない
  assert.equal(revertStatus(t.id, "human", "archived")?.status, "done");
  assert.equal(revertStatus(t.id, "human", "done")?.status, "doing");
  throwsWith(() => revertStatus(t.id, "human"), /取り消せる完了/);
  // Archive の取り消しは完了へ戻る
  updateTask(t.id, { status: "done" }, "human");
  updateTask(t.id, { status: "archived" }, "human");
  assert.equal(revertStatus(t.id, "human", "archived")?.status, "done");
  // AIは Archive の取り消しで報告なしの完了を作れない(報告待ちを Archive にした物は「取り下げる」の判断済み。#459)
  const a = aiDone("AIの完了を Archive");
  updateTask(a.id, { status: "archived" }, "human");
  throwsWith(() => revertStatus(a.id, AI1, "archived"), /complete_task|戻せません/);
  assert.equal(getTask(a.id)?.status, "archived");
});

test("取り消し: 差し戻し後の Todo は取り消せない(人間の完了として検収から消えていた)", () => {
  const t = aiDone("差し戻し後");
  reviewTask(t.id, "reject", "足りない", "human");
  assert.equal(getTask(t.id)?.status, "todo");
  throwsWith(() => revertStatus(t.id, "human"), /取り消せる完了/);
  assert.equal(getTask(t.id)?.status, "todo");
});

/* ===== 完了報告 ===== */

test("完了報告: 報告は必須。完了済みには出せない。着手後の人間の指示を読まずに完了したら知らせる", () => {
  const t = createTask({ title: "指示つき", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  backdate(t.id, { claimedAt: ago(1), updatedAt: ago(1) });
  backdateLogs(t.id, ago(1));
  throwsWith(() => completeTask(t.id, "  ", AI1), /report is required/);
  addComment(t.id, "やっぱり英語版も作って", "human");
  const res = completeTask(t.id, "日本語版を作った", AI1);
  assert.equal(res?.unreadHumanComment, "やっぱり英語版も作って");
  throwsWith(() => completeTask(t.id, "もう一度", AI1), /報告済み/);

  // 着手前のコメントは指示の一部として読んだ前提(知らせない)
  const u = createTask({ title: "着手前の補足", status: "todo", assigneeType: "ai" }, "human");
  addComment(u.id, "急がない", "human");
  backdateLogs(u.id, ago(2));
  backdate(u.id, { updatedAt: ago(2) });
  claimTask(u.id, AI1);
  updateTask(u.id, { status: "doing" }, AI1);
  assert.equal(completeTask(u.id, "やった", AI1)?.unreadHumanComment, undefined);

  // AIが返事をした後なら知らせない
  const w = createTask({ title: "返事済み", status: "todo", assigneeType: "ai" }, "human");
  claimTask(w.id, AI1);
  updateTask(w.id, { status: "doing" }, AI1);
  backdate(w.id, { claimedAt: ago(1), updatedAt: ago(1) });
  backdateLogs(w.id, ago(1));
  addComment(w.id, "色は青で", "human");
  backdateLogs(w.id, ago(0.5));
  addComment(w.id, "青にします", AI1);
  assert.equal(completeTask(w.id, "やった", AI1)?.unreadHumanComment, undefined);
});

/* ===== 定型記録・端末の識別子 ===== */

test("定型記録: 同じ本文を1分以内に重ねない(再送で 📅 が2件付いていた)", () => {
  const t = createTask({ title: "締切変更" }, "human");
  addNote(t.id, "📅 締切を 10/10 に変更", "human");
  addNote(t.id, "📅 締切を 10/10 に変更", "human");
  assert.equal(logsOf(t.id, "comment").length, 1);
  addNote(t.id, "📅 締切を 10/11 に変更", "human");
  assert.equal(logsOf(t.id, "comment").length, 2);
  // 1分より前の同じ本文は別の記録
  backdateLogs(t.id, ago(1));
  addNote(t.id, "📅 締切を 10/11 に変更", "human");
  assert.equal(logsOf(t.id, "comment").length, 3);
  assert.equal(JSON.parse(logsOf(t.id, "comment")[0].detail!).kind, "note");
});

test("端末の識別子: 同じ clientId のタスクを探せる。形の違う識別子は探さない", () => {
  const t = createTask({ title: "圏外で追加" }, "human", { clientId: "c0ffee00-1111-2222-3333-444455556666" });
  assert.equal(findTaskByClientId("c0ffee00-1111-2222-3333-444455556666")?.id, t.id);
  assert.equal(findTaskByClientId("c0ffee00-9999-2222-3333-444455556666"), null);
  assert.equal(findTaskByClientId("%"), null);
  assert.equal(findTaskByClientId("x"), null);
});

/* ===== 状態遷移の副作用 ===== */

test("他者待ちから戻すと待ち相手を消す。完了・Archive では残す", () => {
  const t = createTask({ title: "返事待ち", status: "waiting_ext", waitingFor: "税理士" }, "human");
  assert.equal(updateTask(t.id, { status: "todo" }, "human")?.waitingFor, null);
  const u = createTask({ title: "返事が来て完了", status: "waiting_ext", waitingFor: "銀行" }, "human");
  assert.equal(updateTask(u.id, { status: "done" }, "human")?.waitingFor, "銀行");
  // 戻す時に新しい待ち相手を書けば、それを使う
  const v = createTask({ title: "相手が変わる", status: "waiting_ext", waitingFor: "A社" }, "human");
  assert.equal(updateTask(v.id, { status: "backlog", waitingFor: "B社" }, "human")?.waitingFor, "B社");
});

test("判断待ちを抜けると「質問: …」を消し、質問すると占有を外す", () => {
  const t = createTask({ title: "質問して戻す", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "どちら?", undefined, AI1);
  const asked = getTask(t.id)!;
  assert.equal(asked.status, "waiting");
  assert.equal(asked.claimedBy, null);
  assert.match(asked.waitingFor ?? "", /^質問:/);
  // 人間が手で Todo へ戻す(質問は取り下げ)
  const back = updateTask(t.id, { status: "todo" }, "human")!;
  assert.equal(back.waitingFor, null);
});

test("AIが担当を人間へ渡しながら作業中にしても、自分の占有にしない", () => {
  // 人間が決めた担当は変えられないので、AIの起票で確かめる(11回目から)
  const t = createTask({ title: "人間へ渡す", status: "todo", assigneeType: "ai" }, AI1);
  const after = updateTask(t.id, { status: "doing", assigneeType: "human" }, AI1)!;
  assert.equal(after.claimedBy, null);
  assert.equal(after.assigneeType, "human");
  // 占有しないのに「着手」の記録だけを残さない
  assert.equal(logsOf(t.id, "claim").length, 0);
});

test("Archive から完了へ戻しても、完了者と検収の記録を上書きしない", () => {
  const t = aiDone("Archive から戻す");
  reviewTask(t.id, "approve", undefined, "human");
  updateTask(t.id, { status: "archived" }, "human");
  const back = updateTask(t.id, { status: "done" }, "human")!;
  assert.equal(back.completedBy, AI1);
  assert.equal(back.reviewedBy, "human");
});

test("完了から戻すと検収の記録を消す。占有者自身の更新で占有を延ばす", () => {
  const t = aiDone("承認後に戻す");
  reviewTask(t.id, "approve", undefined, "human");
  const back = updateTask(t.id, { status: "todo" }, "human")!;
  assert.equal(back.reviewedAt, null);
  assert.equal(back.reviewedBy, null);

  const u = createTask({ title: "占有を延ばす", status: "todo", assigneeType: "ai" }, "human");
  claimTask(u.id, AI1);
  backdate(u.id, { claimedAt: ago(10) });
  updateTask(u.id, { description: "途中経過" }, AI1);
  assert.ok(getTask(u.id)!.claimedAt! > ago(1));
});

/* ===== 毎月の繰り返し ===== */

test("毎月の繰り返し: 最初の回の日に合わせる(3/30 → 4/30 → 5/30。5/31 にずれない)", () => {
  const y = new Date().getFullYear() + 1;
  const t = createTask({ title: "月次の締め", status: "todo", recur: "month", scheduledDate: `${y}-03-30` }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const n1 = nextOf(t.id)[0];
  assert.equal(n1.scheduledDate, `${y}-04-30`);
  updateTask(n1.id, { status: "done" }, "human");
  const n2 = nextOf(n1.id)[0];
  assert.equal(n2.scheduledDate, `${y}-05-30`);
  // 1/31 の日課は毎月末日
  const e = createTask({ title: "月末の締め", status: "todo", recur: "month", scheduledDate: `${y}-01-31` }, "human");
  updateTask(e.id, { status: "done" }, "human");
  const e1 = nextOf(e.id)[0];
  assert.equal(e1.scheduledDate, `${y}-02-${new Date(y, 2, 0).getDate()}`);
  updateTask(e1.id, { status: "done" }, "human");
  assert.equal(nextOf(e1.id)[0].scheduledDate, `${y}-03-31`);
});

test("繰り返し: 締切は予定日と同じ単位数だけ進む。予定日の無い物は締切を基準にする", () => {
  const y = new Date().getFullYear() + 1;
  const t = createTask({ title: "週次", status: "todo", recur: "week", scheduledDate: `${y}-01-04`, dueDate: `${y}-01-06` }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const n = nextOf(t.id)[0];
  assert.equal(n.scheduledDate, `${y}-01-11`);
  assert.equal(n.dueDate, `${y}-01-13`);
  const due = day(10);
  const u = createTask({ title: "締切だけ", status: "todo", recur: "week", dueDate: due }, "human");
  updateTask(u.id, { status: "done" }, "human");
  const m = nextOf(u.id)[0];
  const plus7 = new Date(`${due}T00:00:00`);
  plus7.setDate(plus7.getDate() + 7);
  assert.equal(m.dueDate, plus7.toLocaleDateString("sv-SE"));
  assert.equal(m.scheduledDate, plus7.toLocaleDateString("sv-SE"));
});

/* ===== 回答の届け方 ===== */

test("回答: 回答の後の人間の補足を添える。AIが返事をした後は届け終わり", () => {
  const t = createTask({ title: "補足つき回答", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "どちら?", undefined, AI1);
  answerQuestion(q.id, "A", "human");
  backdateLogs(t.id, ago(1));
  backdate(t.id, { updatedAt: ago(1) });
  addComment(t.id, "あとBも少し", "human");
  const item = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.match(String(item?.detail?.answer), /回答: A/);
  assert.equal(item?.detail?.followUp, "あとBも少し");
  assert.equal(listAnswered().find((a) => a.task.id === t.id)?.askedBy, AI1);
  addComment(t.id, "了解しました", AI1);
  assert.equal(listAnswered().some((a) => a.task.id === t.id), false);
});

test("回答: 人間担当のタスクへの回答は、最後に質問したセッションへ届く。claim で受け取り済み", () => {
  const t = createTask({ title: "人間担当への質問", status: "todo" }, "human");
  const q1 = askQuestion(t.id, "1つ目", undefined, AI1);
  answerQuestion(q1.id, "はい", "human");
  backdateLogs(t.id, ago(2));
  const q2 = askQuestion(t.id, "2つ目", undefined, AI2);
  answerQuestion(q2.id, "いいえ", "human");
  assert.equal(listAnswered().find((a) => a.task.id === t.id)?.askedBy, AI2);
  assert.ok(bucketsOf(t.id, AI2).includes("answered"));
  assert.ok(!bucketsOf(t.id, AI1).includes("answered"));

  const u = createTask({ title: "claim で受け取る", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(u.id, "?", undefined, AI1);
  answerQuestion(q.id, "OK", "human");
  backdateLogs(u.id, ago(1));
  backdate(u.id, { updatedAt: ago(1) });
  assert.ok(listAnswered().some((a) => a.task.id === u.id));
  claimTask(u.id, AI1);
  assert.equal(listAnswered().some((a) => a.task.id === u.id), false);
});

test("質問: 他者待ちの待ち相手を覚えて戻す。残りの質問があれば判断待ちのまま。二度は回答できない", () => {
  const t = createTask({ title: "他者待ちで質問", status: "waiting_ext", waitingFor: "税理士", assigneeType: "ai" }, "human");
  const a = askQuestion(t.id, "1つ目", undefined, AI1);
  const b = askQuestion(t.id, "2つ目", undefined, AI1);
  answerQuestion(a.id, "はい", "human");
  assert.equal(getTask(t.id)?.status, "waiting");
  throwsWith(() => answerQuestion(a.id, "もう一度", "human"), /回答済み/);
  answerQuestion(b.id, "いいえ", "human");
  const back = getTask(t.id)!;
  assert.equal(placeOf(back!), "waiting_ext");
  assert.equal(back.waitingFor, "税理士");
});

/* ===== 検収 ===== */

test("検収: 人間が承認した物は差し戻せない。承認は人間の承認として記録する", () => {
  const t = aiDone("承認済み");
  assert.equal(reviewTask(t.id, "approve", undefined, "human")?.reviewedBy, "human");
  throwsWith(() => reviewTask(t.id, "reject", "やっぱり", "human"), /選び済み/);
  // 承認の取り消しはできる
  assert.equal(reviewTask(t.id, "undo", undefined, "human")?.reviewedAt, null);
});

test("検収: 差し戻しを引き継いだ記録の承認は取り消せない。他者待ちの次回分は置き場を変えない", () => {
  const t = createTask({ title: "日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK", scheduledDate: today() }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  reportWithOpenNext(t.id, AI1, "やった");
  const next = nextOf(t.id)[0];
  updateTask(next.id, { status: "waiting_ext", waitingFor: "取引先" }, "human");
  reviewTask(t.id, "reject", "数が違う", "human");
  throwsWith(() => reviewTask(t.id, "undo", undefined, "human"), /取り消せる承認/);
  const n = getTask(next.id)!;
  assert.equal(placeOf(n!), "waiting_ext");
  assert.equal(n.waitingFor, "取引先");
});

test("検収: 先送り中の次回分へ差し戻しを引き継ぐと、今日へ寄せて見えるようにする", () => {
  const t = createTask({ title: "週課", status: "todo", assigneeType: "ai", recur: "week", acceptance: "OK", scheduledDate: today() }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  reportWithOpenNext(t.id, AI1, "やった");
  const next = nextOf(t.id)[0];
  assert.equal(next.status, "backlog");
  reviewTask(t.id, "reject", "やり直し", "human");
  const n = getTask(next.id)!;
  assert.equal(n.status, "todo");
  assert.equal(n.scheduledDate, today());
});

test("差し戻し: やり直しに添える理由は直近の差し戻し。作業指示書は承認後の差し戻しを過去の物として渡す", () => {
  const t = aiDone("二度差し戻す");
  reviewTask(t.id, "reject", "1回目の理由", "human");
  backdateLogs(t.id, ago(2));
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "直した", AI1);
  reviewTask(t.id, "reject", "2回目の理由", "human");
  assert.equal(listRejectedOpen().find((r) => r.task.id === t.id)?.reason, "2回目の理由");
  assert.match(buildBriefing(t.id)!.markdown, /直近の差し戻し/);

  backdateLogs(t.id, ago(1));
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "また直した", AI1);
  reviewTask(t.id, "approve", undefined, "human");
  const md = buildBriefing(t.id)!.markdown;
  assert.match(md, /過去の差し戻し/);
  assert.doesNotMatch(md, /直近の差し戻し/);
});

/* ===== 見え方 ===== */

test("委任の順番: 締切が近い物を先に、次に優先度、同じなら古い順", () => {
  const me = "ai:order-check";
  const old = createTask({ title: "古い P2", status: "todo", assigneeType: "ai", assigneeId: "order-check", priority: 2 }, "human");
  backdate(old.id, { createdAt: ago(5) });
  const newer = createTask({ title: "新しい P2", status: "todo", assigneeType: "ai", assigneeId: "order-check", priority: 2 }, "human");
  const p0 = createTask({ title: "P0", status: "todo", assigneeType: "ai", assigneeId: "order-check", priority: 0 }, "human");
  const urgent = createTask({ title: "締切明日 P3", status: "todo", assigneeType: "ai", assigneeId: "order-check", priority: 3, dueDate: day(1) }, "human");
  const ids = sessionView(me).buckets.delegatedTodo.map((i) => i.id);
  const pos = (id: string) => ids.indexOf(id);
  assert.ok(pos(urgent.id) >= 0 && pos(urgent.id) < pos(p0.id));
  assert.ok(pos(p0.id) < pos(old.id));
  assert.ok(pos(old.id) < pos(newer.id));
  assert.equal(sessionView(me).buckets.delegatedTodo.find((i) => i.id === urgent.id)?.detail?.urgent, true);
});

test("見え方: 先送り中の委任は待ち行列に数えない。他のセッションの占有中は返信待ち・差し戻しに出さない", () => {
  const before = sessionView(AI1).queueLength;
  const later = createTask({ title: "来週の委任", status: "todo", assigneeType: "ai", scheduledDate: day(7) }, "human");
  assert.equal(sessionView(AI1).queueLength, before);
  assert.equal(isQueued(later), false);
  assert.equal(isQueued({ ...later, scheduledDate: today() }), true);

  const c = createTask({ title: "占有中への指示", status: "todo", assigneeType: "ai" }, "human");
  claimTask(c.id, AI2);
  addComment(c.id, "これも見て", "human");
  assert.ok(!bucketsOf(c.id, AI1).includes("needsResponse"));
  assert.ok(bucketsOf(c.id, AI2).length > 0);

  const r = aiDone("占有中の差し戻し", {}, AI2);
  reviewTask(r.id, "reject", "違う", "human");
  claimTask(r.id, AI2);
  assert.ok(!bucketsOf(r.id, AI1).includes("rejected"));
});

test("停滞: Inbox は7日から。AI担当の日付なし Todo は人間の放置に数えない", () => {
  const i2 = createTask({ title: "2日前の Inbox" }, "human");
  backdate(i2.id, { createdAt: ago(48), updatedAt: ago(48) });
  const i8 = createTask({ title: "8日前の Inbox" }, "human");
  backdate(i8.id, { createdAt: ago(8 * 24), updatedAt: ago(8 * 24) });
  const ai = createTask({ title: "AIの日付なし Todo", status: "todo", assigneeType: "ai" }, "human");
  backdate(ai.id, { createdAt: ago(15 * 24), updatedAt: ago(15 * 24) });
  const kinds = new Map(staleTasks().map((s) => [s.task.id, s.kind]));
  assert.equal(kinds.get(i2.id), undefined);
  assert.equal(kinds.get(i8.id), "inbox_stale");
  assert.notEqual(kinds.get(ai.id), "todo_stale");
});

/* ===== 入力の検証(QA の素通り) ===== */

test("入力: 優先度は整数、タグは文字列、見積りは0以上。null は欄を空にする", () => {
  throwsWith(() => createTask({ title: "小数", priority: 1.5 } as never, "human"), /priority/);
  throwsWith(() => createTask({ title: "数のタグ", tags: [1] } as never, "human"), /tags/);
  const t = createTask({ title: "見積り", description: "説明" }, "human");
  throwsWith(() => updateTask(t.id, { estimateMin: -5 }, "human"), /estimateMin/);
  // null のタイトルは入力の誤りとして断る(500 にしない)。null の説明は空にする
  throwsWith(() => updateTask(t.id, { title: null } as never, "human"), /invalid title/);
  assert.ok(!updateTask(t.id, { description: null } as never, "human")!.description);
  // null の名指しは「名指しを外す」(MCP・REST は null を送ってくる。trim で 500 にしない)
  const named = createTask({ title: "名指しを外す", status: "todo", assigneeType: "ai", assigneeId: "alpha" }, "human");
  assert.equal(updateTask(named.id, { assigneeId: null } as never, "human")?.assigneeId, null);
});

test("入力: 祖父母を親にする循環も、実在しない親も拒否する", () => {
  const a = createTask({ title: "A" }, "human");
  const b = createTask({ title: "B", parentId: a.id }, "human");
  const c = createTask({ title: "C", parentId: b.id }, "human");
  throwsWith(() => updateTask(a.id, { parentId: c.id }, "human"), /子孫/);
  throwsWith(() => createTask({ title: "迷子", parentId: "no-such-task" }, "human"), /parent not found/);
  throwsWith(() => addComment(a.id, "   ", "human"), /comment text is required/);
  throwsWith(() => addComment(a.id, "あ".repeat(20_001), "human"), /20,000文字まで/);
  assert.equal(addComment(a.id, "あ".repeat(20_000), "human"), true);
});

test("履歴: 1分を過ぎた更新は別の記録。まとめる時は前の欄の変更も残し、時刻を進める", () => {
  const t = createTask({ title: "まとめ" }, "human");
  updateTask(t.id, { description: "説明" }, "human");
  updateTask(t.id, { title: "まとめ2" }, "human");
  const ups = logsOf(t.id, "update");
  assert.equal(ups.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(ups[0].detail!)).sort(), ["description", "title"]);
  backdateLogs(t.id, ago(0.02));
  getDb().update(activityLog).set({ createdAt: ago(0.01) }).where(eq(activityLog.id, ups[0].id)).run();
  updateTask(t.id, { title: "まとめ3" }, "human");
  assert.ok(logsOf(t.id, "update")[0].createdAt > ago(0.005));
  getDb().update(activityLog).set({ createdAt: ago(0.1) }).where(eq(activityLog.taskId, t.id)).run();
  updateTask(t.id, { title: "まとめ4" }, "human");
  assert.equal(logsOf(t.id, "update").length, 2);
  // 並び替えだけの更新は記録しない(1分より前にして、まとめに紛れないようにする)
  backdateLogs(t.id, ago(0.1));
  updateTask(t.id, { sortOrder: 5 }, "human");
  assert.equal(logsOf(t.id, "update").length, 2);
});

test("名指しの ai: 接頭辞は外して保存する(起票でも更新でも)", () => {
  const t = createTask({ title: "名指し", status: "todo", assigneeType: "ai", assigneeId: "ai:claude-code:alpha" }, "human");
  assert.equal(t.assigneeId, "claude-code:alpha");
  assert.equal(updateTask(t.id, { assigneeId: "ai:claude-code:beta" }, "human")?.assigneeId, "claude-code:beta");
  assert.ok(bucketsOf(t.id, AI2).includes("delegatedTodo"));
});

test("タイムブロック: 見積りで伸ばしても終了はその日の 24:00 まで", () => {
  const t = createTask({ title: "夜の作業", timeBlockStart: `${today()}T23:00:00`, timeBlockEnd: `${today()}T23:30:00` }, "human");
  const after = updateTask(t.id, { estimateMin: 120 }, "human")!;
  assert.equal(after.timeBlockEnd, `${today()}T24:00:00`);
});

test("クイック記法: 優先度は p0〜p3 だけ。@ai 以外の @ は委任にしない", () => {
  const p = parseQuickInput("買い物 p4 @bob", "2026-10-05");
  assert.equal(p.priority, undefined);
  assert.equal(p.assigneeType, undefined);
  assert.match(p.title, /p4/);
  const q = parseQuickInput("調べる p1 ac: 3件以上\n出典つき @ai", "2026-10-05");
  assert.equal(q.assigneeType, "ai");
  assert.equal(q.priority, 1);
  assert.equal(q.acceptance, "3件以上\n出典つき");
});

test("毎月の繰り返し: 日が無い月は月末に丸める(1/30 → 2/28)", () => {
  assert.equal(nextRecurrence("2027-01-30", "month", "2027-01-30"), "2027-02-28");
  assert.equal(nextRecurrence("2028-01-30", "month", "2028-01-30"), "2028-02-29");
});

test("自動の戻し: 共有プールの締切間近の未着手は停滞に出すが、動かさない(順番待ちのまま)", () => {
  const t = createTask({ title: "締切間近の共有委任", status: "todo", assigneeType: "ai", dueDate: day(1) }, "human");
  backdate(t.id, { updatedAt: ago(30), createdAt: ago(30) });
  assert.equal(staleTasks().find((s) => s.task.id === t.id)?.kind, "ai_unstarted");
  const released = releaseStaleAssignments();
  assert.ok(!released.some((r) => r.id === t.id));
  assert.equal(logsOf(t.id, "release").length, 0);
});
