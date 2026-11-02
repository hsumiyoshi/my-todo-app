/**
 * 16回目のQAが考えた壊し方(scratchpad/r16/r16mutants.mjs)のうち、既存テストを素通りした物を塞ぐテスト。
 * 15回目に足した判定(連投・重ねた回答・回答で Archive・黙って動かした印・書き換えた欄・差し戻しの引き継ぎ先・入力)を固定する
 */
import "./setup";
import { reportAndApprove, reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq, like } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment,
  completeTask,
  createTask,
  getTask,
  humanChangesSince,
  latestRejectionByTask,
  listNeedsResponse,
  revertStatus,
  reviewTask,
  silentHumanTurn,
  startedAt,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
/** 同じミリ秒の記録の並びを、書いた順に10ミリ秒ずつずらす */
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};
const release = (id: string, name: string) =>
  getDb()
    .insert(activityLog)
    .values({ taskId: id, actor: "system", action: "release", detail: JSON.stringify({ releasedAssignee: name }), createdAt: new Date().toISOString() })
    .run();
const inProgressOf = (id: string) => sessionView(AI1).buckets.inProgress.find((i) => i.id === id);
const answeredOf = (id: string) => sessionView(AI1).buckets.answered.find((i) => i.id === id);

// --- 回答で Archive する経路

// 16回目の直しで、他の質問が残っていても「Archive する」で片付けることにした(行き止まりにしない)
test("R16-M0 他の質問が残っていても、「Archive する」の回答で片付け、残りの質問は閉じる", () => {
  const t = createTask({ title: "2問のうち片付け", status: "todo", assigneeType: "ai" }, "human");
  const q1 = askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "範囲は?", ["A", "B"], AI1);
  answerQuestion(q1.id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
});

test("R16-M1 「Archive する」で始まるだけの自由回答では片付けない", () => {
  const t = createTask({ title: "まだ早い", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "Archive するのはまだ早い", "human");
  assert.equal(getTask(t.id)?.status, "todo");
});

// 16回目の直しで、人間が「Archive する」と書いたら選択肢に無くても片付けることにした。似た語では片付けない
test("R16-M2 「Archive しない」を選んだ時は片付けない", () => {
  const t = createTask({ title: "似た選択肢", status: "todo", assigneeType: "ai" }, "human");
  // 21回目から、否定の選択肢は受け付ける(20回目は断っていた)
  const q = askQuestion(t.id, "どうする?", ["Archive しない", "続ける"], AI1);
  answerQuestion(q.id, "Archive しない", "human");
  assert.equal(getTask(t.id)?.status, "todo");
});

// --- 連投・重ねた回答の印は2件以上の時だけ

test("R16-M3 作業中の人間の指示が1件なら humanComments は付けない(humanComment だけ)", () => {
  const t = createTask({ title: "指示1件", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "一つだけ", "human");
  const d = inProgressOf(t.id)?.detail;
  assert.equal(d?.humanComment, "一つだけ");
  assert.equal(d?.humanComments, undefined);
});

test("R16-M4 作業中への回答が1件なら answers は付けない(answer だけ)", () => {
  const t = createTask({ title: "回答1件の手伝い", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  answerQuestion(askQuestion(t.id, "?", undefined, AI1).id, "はい", "human");
  const d = inProgressOf(t.id)?.detail;
  assert.ok(d?.answer, "作業中の項目に回答が添わない");
  assert.equal(d?.answers, undefined);
});

test("R16-M5 回答の欄で回答が1件なら answers は付けない", () => {
  const t = createTask({ title: "回答1件", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "?", undefined, AI1).id, "はい", "human");
  const d = answeredOf(t.id)?.detail;
  assert.ok(d?.answer);
  assert.equal(d?.answers, undefined);
});

test("R16-M8 回答の欄の answers は回答だけ(回答後の補足は followUp に分ける)", () => {
  const t = createTask({ title: "2問と補足", status: "todo", assigneeType: "ai" }, "human");
  const q1 = askQuestion(t.id, "1", undefined, AI1);
  const q2 = askQuestion(t.id, "2", undefined, AI1);
  answerQuestion(q1.id, "答え1", "human");
  answerQuestion(q2.id, "答え2", "human");
  addComment(t.id, "補足です", "human");
  spreadLogs(t.id);
  const d = answeredOf(t.id)?.detail;
  assert.equal((d?.answers as string[]).length, 2);
  assert.ok((d?.answers as string[]).every((a) => a.startsWith("💬 回答:")));
  assert.equal(d?.followUp, "補足です");
});

test("R16-M9 返信待ちの連投(comments)に回答の記録を混ぜない", () => {
  const t = createTask({ title: "回答の後の連投", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "?", undefined, AI1).id, "はい", "human");
  addComment(t.id, "それと A", "human");
  addComment(t.id, "それと B", "human");
  spreadLogs(t.id);
  const row = listNeedsResponse().find((n) => n.task.id === t.id);
  assert.deepEqual(row?.comments, ["それと A", "それと B"]);
});

test("R16-M7 最新が差し戻しでも、その前に連投された指示は作業中の項目に添える", () => {
  const first = createTask({ title: "日課", status: "todo", assigneeType: "ai", recur: "day", scheduledDate: "2026-10-01", acceptance: "ok" }, "human");
  updateTask(first.id, { status: "doing" }, AI1);
  reportWithOpenNext(first.id, AI1, "did");
  const second = getDb().select().from(tasks).where(eq(tasks.recurFrom, first.id)).get()!;
  updateTask(second.id, { status: "todo" }, "human");
  updateTask(second.id, { status: "doing" }, AI1);
  addComment(second.id, "今日は X も", "human");
  addComment(second.id, "Y も", "human");
  reviewTask(first.id, "reject", "前回のログが無い", "human");
  spreadLogs(second.id);
  const d = inProgressOf(second.id)?.detail;
  assert.ok(d?.rejection, "引き継いだ差し戻しが添わない");
  assert.deepEqual(d?.humanComments, ["今日は X も", "Y も"]);
});

test("R16-M10 差し戻しの理由は最新の物(2回差し戻されたら2回目)", () => {
  const t = createTask({ title: "2回差し戻し", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "1回目", AI1);
  reviewTask(t.id, "reject", "理由1", "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "2回目", AI1);
  reviewTask(t.id, "reject", "理由2", "human");
  spreadLogs(t.id);
  assert.equal(latestRejectionByTask().get(t.id)?.text, "🔙 差し戻し: 理由2");
});

// --- 黙って動かした印

test("R16-M11 取り下げの印は最新の質問で決める(後の質問に答えた後は出さない)", () => {
  const t = createTask({ title: "取り下げの後に回答", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(t.id, "古い質問", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  answerQuestion(askQuestion(t.id, "新しい質問", undefined, AI1).id, "はい", "human");
  assert.equal(silentHumanTurn(t.id).withdrawnQuestion, undefined);
});

test("R16-M12 AIが自分の完了を取り消しても「人間が取り消した」印は付けない", () => {
  const t = createTask({ title: "自分で取り消し", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "did", AI1);
  revertStatus(t.id, AI1, "done");
  assert.equal(silentHumanTurn(t.id).completionReverted, undefined);
});

test("R16-M13 人間が自分で完了して取り消した物に「AIの完了を取り消した」印は付けない", () => {
  const t = createTask({ title: "人間の完了の取り消し", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  revertStatus(t.id, "human", "done");
  assert.equal(silentHumanTurn(t.id).completionReverted, undefined);
});

// --- 着手の後に人間が書き換えた欄

test("R16-M14 AI自身の書き換えは changedFields に数えない", () => {
  const t = createTask({ title: "自分で説明を書く", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  updateTask(t.id, { description: "作業メモ" }, AI1);
  spreadLogs(t.id);
  assert.deepEqual(humanChangesSince(t.id, startedAt(t.id)), []);
  assert.equal(inProgressOf(t.id)?.detail?.changedFields, undefined);
});

test("R16-M15 受け入れ条件を消した(空にした)書き換えも知らせる", () => {
  const t = createTask({ title: "条件を消す", status: "todo", assigneeType: "ai", acceptance: "A" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  updateTask(t.id, { acceptance: "" }, "human");
  spreadLogs(t.id);
  assert.deepEqual(humanChangesSince(t.id, startedAt(t.id)), ["acceptance"]);
});

test("R16-M16 説明・締切・リンクの書き換えも知らせる", () => {
  const t = createTask({ title: "説明と締切", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  updateTask(t.id, { description: "詳しく", dueDate: "2026-12-01", links: ["https://example.com"] }, "human");
  spreadLogs(t.id);
  assert.deepEqual(humanChangesSince(t.id, startedAt(t.id)), ["description", "dueDate", "links"]);
});

test("R16-M17 AIが途中経過を書いて占有が延びても、書き換えの印は消えない", () => {
  const t = createTask({ title: "途中経過の後", status: "todo", assigneeType: "ai", acceptance: "A" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  updateTask(t.id, { acceptance: "A と B" }, "human");
  spreadLogs(t.id);
  addComment(t.id, "半分できた", AI1); // 占有の時刻が今になる
  assert.deepEqual(inProgressOf(t.id)?.detail?.changedFields, ["acceptance"]);
});

test("R16-M18 書き換えが無ければ changedFields を付けない", () => {
  const t = createTask({ title: "書き換えなし", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.equal(inProgressOf(t.id)?.detail?.changedFields, undefined);
});

// --- 作業の区切り

test("R16-M19 取り下げで人間の作業中へ戻しても、取り下げ前の指示は読み落としに数える", () => {
  const t = createTask({ title: "人間の Todo を手伝う", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "ログも残して", "human");
  askQuestion(t.id, "どのログ?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, AI1); // 取り下げ → 人間の作業中へ(理由 withdraw)
  spreadLogs(t.id);
  assert.equal(getTask(t.id)?.status, "doing");
  assert.equal(completeTask(t.id, "did", AI1)?.unreadHumanComment, "ログも残して");
});

// --- 名指しの日課・差し戻しの引き継ぎ先

test("R16-M20 前の回で戻されたのが別の名指しなら、今回の名指しは次回分へ引き継ぐ", () => {
  const first = createTask({ title: "名指しの交代", status: "todo", assigneeType: "ai", assigneeId: "old", recur: "day" }, "human");
  release(first.id, "old");
  updateTask(first.id, { assigneeId: "" }, "system");
  updateTask(first.id, { status: "done" }, "human");
  const second = getDb().select().from(tasks).where(eq(tasks.recurFrom, first.id)).get()!;
  assert.equal(second.assigneeId, "old", "1回目の戻しは引き継ぐ");
  // 次回分で人間が名指しを変えた。その名指しが1回戻されただけなら、前の回の別の名指しの戻しとは数えない
  updateTask(second.id, { assigneeId: "gone" }, "human");
  release(second.id, "gone");
  updateTask(second.id, { assigneeId: "" }, "system");
  updateTask(second.id, { status: "done" }, "human");
  const third = getDb().select().from(tasks).where(eq(tasks.recurFrom, second.id)).get()!;
  assert.equal(third.assigneeId, "gone", "前の回の戻しは別の名指しなので引き継ぐ");
});

test("R16-M21 次回分が Archive 済みと完了済みの2本ある時は、完了済みの連なりの先の開いている回へ差し戻しを引き継ぐ", () => {
  const a = createTask({ title: "作り直した日課", status: "todo", assigneeType: "ai", recur: "day", scheduledDate: "2026-10-01", acceptance: "ok" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  reportAndApprove(a.id, AI1, "1回目");
  const b = getDb().select().from(tasks).where(eq(tasks.recurFrom, a.id)).get()!;
  updateTask(b.id, { status: "archived" }, "human");
  // 完了を手で開き直す(取り消しのトーストは報告待ちへ戻すので、状態を選んで戻す。#459)
  updateTask(a.id, { status: "todo" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  reportWithOpenNext(a.id, AI1, "やり直し");
  const c = getDb().select().from(tasks).where(and(eq(tasks.recurFrom, a.id), eq(tasks.status, "backlog"))).get()!;
  updateTask(c.id, { status: "todo" }, "human");
  updateTask(c.id, { status: "doing" }, AI1);
  reportAndApprove(c.id, AI1, "2回目");
  const d = getDb().select().from(tasks).where(eq(tasks.recurFrom, c.id)).get()!;
  reviewTask(a.id, "reject", "最初の回のやり直し", "human");
  assert.equal(getTask(a.id)?.status, "done", "引き継いだので元の回は完了のまま");
  assert.equal(getTask(d.id)?.status, "todo", "開いている回に引き継ぐ");
  const carried = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, d.id), eq(activityLog.action, "comment"), like(activityLog.detail, '%"kind":"reject"%')))
    .get();
  assert.ok(carried, "引き継いだ差し戻しの記録が開いている回に無い");
});

// --- 入力

test("R16-M22 タイムブロックの終了の日付も確かめる(2月31日の終了を通さない)", () => {
  const t = createTask({ title: "ブロック", status: "todo" }, "human");
  assert.throws(
    () => updateTask(t.id, { timeBlockStart: "2026-02-28T10:00:00", timeBlockEnd: "2026-02-31T11:00:00" }, "human"),
    ValidationError
  );
});

test("R16-M23 開始の無いタスクに終わりだけを更新で足しても残さない", () => {
  const t = createTask({ title: "終わりだけ", status: "todo" }, "human");
  const after = updateTask(t.id, { timeBlockEnd: "2026-10-06T11:00:00" }, "human");
  assert.equal(after?.timeBlockEnd, null);
});
