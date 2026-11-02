/**
 * 11回目に QA が見つけた不具合と、素通りした壊し方(47個中19個)を塞ぐテスト。
 * 「許す側」と境界(今日・空文字・空白)、途中で失敗した時に何も書かないことを固定する
 */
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
  getTask,
  listUnreviewed,
  revertStatus,
  reviewTask,
  staleTasks,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, answerViaComment, askQuestion, listOpenQuestions, questionsForTask } from "../lib/questions";
import { isQueued, sessionView } from "../lib/aiView";
import { releasedRecently } from "../lib/reminderJob";
import { parseQuickInput } from "../lib/quickparse";

const AI1 = "ai:claude-code:alpha";
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const today = () => day(0);
const backdate = (id: string, f: Partial<{ updatedAt: string; claimedAt: string; createdAt: string }>) =>
  getDb().update(tasks).set(f).where(eq(tasks.id, id)).run();
const backdateLogs = (id: string, at: string) =>
  getDb().update(activityLog).set({ createdAt: at }).where(eq(activityLog.taskId, id)).run();
const logsOf = (id: string, action: string) =>
  getDb().select().from(activityLog).where(and(eq(activityLog.taskId, id), eq(activityLog.action, action))).all();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const nextOf = (id: string) => getDb().select().from(tasks).all().filter((x) => x.recurFrom === id);
const aiTodo = (title: string, extra: Record<string, unknown> = {}) =>
  createTask({ title, status: "todo", assigneeType: "ai", ...extra }, "human");

/* ===== 途中で失敗した時に何も書かない ===== */

test("完了報告が長すぎる時は、完了も報告も書かない(上限ちょうどは通す)", () => {
  const t = aiTodo("長い報告");
  updateTask(t.id, { status: "doing" }, AI1);
  throwsWith(() => completeTask(t.id, "x".repeat(20_001), AI1), /report/);
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.completedBy, null);
  assert.ok(!listUnreviewed().some((x) => x.id === t.id));
  assert.equal(logsOf(t.id, "comment").length, 0);
});

test("回答が長すぎて記録できない時は、質問を回答済みにしない。長い質問は頭だけ添える", () => {
  const t = aiTodo("長い質問");
  const q = askQuestion(t.id, "あ".repeat(5_000), undefined, AI1);
  const res = answerQuestion(q.id, "い".repeat(16_000), "human");
  assert.equal(res.question.answeredAt !== null, true);
  assert.equal(getTask(t.id)?.status, "todo");
  const u = aiTodo("長すぎる回答");
  const q2 = askQuestion(u.id, "?", undefined, AI1);
  throwsWith(() => answerQuestion(q2.id, "う".repeat(20_001), "human"), /answer/);
  assert.equal(questionsForTask(u.id)[0].answeredAt, null);
  assert.equal(getTask(u.id)?.status, "waiting");
});

/* ===== 入口の制限 ===== */

test("質問と claim はAIセッションだけ。人間が出すと誰も触れない判断待ち・占有になる", () => {
  const t = aiTodo("人間の質問");
  throwsWith(() => askQuestion(t.id, "自分へのメモ", undefined, "human"), /AIセッション/);
  throwsWith(() => claimTask(t.id, "human"), /AIセッション専用/);
  assert.equal(getTask(t.id)?.status, "todo");
});

test("取り消し: AIは自分の報告(報告待ち)を取り消せない。人間が選ぶまで待つ(#459)", () => {
  const t = aiTodo("作業中から完了");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  // 完了ではないので、完了の取り消しは何も変えない
  assert.equal(revertStatus(t.id, AI1, "done")?.status, "doing");
  assert.throws(() => updateTask(t.id, { status: "todo" }, AI1), /報告済み/);
  assert.equal(getTask(t.id)?.status, "doing");
  assert.ok(getTask(t.id)?.reportedAt);
  // 人間が「完了にする」を選んだ完了は戻せない
  const d = aiTodo("日課", { recur: "day", acceptance: "OK", scheduledDate: today() });
  updateTask(d.id, { status: "doing" }, AI1);
  completeTask(d.id, "やった", AI1);
  reviewTask(d.id, "approve", undefined, "human");
  throwsWith(() => updateTask(d.id, { status: "todo" }, AI1), /検収済み/);
  // 自分の未検収の完了も Archive にはできない
  const a = aiTodo("Archive");
  updateTask(a.id, { status: "doing" }, AI1);
  completeTask(a.id, "やった", AI1);
  throwsWith(() => updateTask(a.id, { status: "archived" }, AI1), /Archive/);
});

test("待ち相手が「質問:」で始まっても、判断待ちから抜けた時以外は消さない", () => {
  const t = createTask({ title: "送付済み", status: "todo" }, "human");
  assert.equal(updateTask(t.id, { status: "waiting_ext", waitingFor: "質問: 田中さんに送付済み" }, "human")?.waitingFor, "質問: 田中さんに送付済み");
  // 他者待ちから作業中へ戻すと待ち相手は消える
  assert.equal(updateTask(t.id, { status: "doing" }, "human")?.waitingFor, null);
});

test("クイック記法の繰り返しは台帳と同じ2桁まで", () => {
  assert.equal(parseQuickInput("定期 every:99d", "2026-10-05").recur, "99d");
  assert.equal(parseQuickInput("定期 every:100d", "2026-10-05").recur, undefined);
});

/* ===== 許す側と境界 ===== */

test("許す側: 自分の起票のタイトルを何度でも直せる。前後の空白だけの違いは通す。空の繰り返しに空文字を送れる", () => {
  const own = createTask({ title: "下書き", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(own.id, { title: "下書き2" }, AI1);
  assert.equal(updateTask(own.id, { title: "下書き3" }, AI1)?.title, "下書き3");
  const h = aiTodo("人間の題");
  assert.ok(updateTask(h.id, { title: "  人間の題  " }, AI1));
  assert.ok(updateTask(h.id, { recur: "" }, AI1));
});

test("読み落とし: claim を着手と数える。差し戻しや回答は読み落としに数えない", () => {
  const t = aiTodo("claim から");
  claimTask(t.id, AI1);
  backdateLogs(t.id, ago(2));
  addComment(t.id, "見出しも", "human");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.equal(completeTask(t.id, "やった", AI1)?.unreadHumanComment, "見出しも");

  const r = aiTodo("差し戻し後");
  updateTask(r.id, { status: "doing" }, AI1);
  completeTask(r.id, "やった", AI1);
  reviewTask(r.id, "reject", "足りない", "human");
  updateTask(r.id, { status: "doing" }, AI1);
  assert.equal(completeTask(r.id, "直した", AI1)?.unreadHumanComment, undefined);
});

test("補足(followUp): 定型記録と、質問より前のコメントは添えない", () => {
  const t = aiTodo("補足の境界");
  addComment(t.id, "質問より前のメモ", "human");
  backdateLogs(t.id, ago(3));
  const q = askQuestion(t.id, "?", undefined, AI1);
  answerQuestion(q.id, "はい", "human");
  backdateLogs(t.id, ago(2));
  backdate(t.id, { updatedAt: ago(2) });
  addNote(t.id, "📅 予定を変えた", "human");
  const item = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.ok(item);
  assert.equal(item?.detail?.followUp, undefined);
});

test("締切が今日の先送りも、AIの欄と停滞に出す", () => {
  const t = aiTodo("今日締切の先送り", { dueDate: today(), scheduledDate: day(10) });
  assert.ok(sessionView(AI1).buckets.delegatedTodo.some((i) => i.id === t.id));
  backdate(t.id, { updatedAt: ago(30), createdAt: ago(30) });
  assert.equal(staleTasks().find((s) => s.task.id === t.id)?.kind, "ai_unstarted");
});

test("🔓 の行: 更新しただけのAI委任は数えない。コメントでの回答は古い質問に付く", () => {
  const t = aiTodo("更新しただけ");
  updateTask(t.id, { description: "メモ" }, "human");
  assert.ok(!releasedRecently().some((r) => r.id === t.id));
  const u = aiTodo("2件の質問");
  const first = askQuestion(u.id, "先", undefined, AI1);
  askQuestion(u.id, "後", undefined, AI1);
  assert.equal(answerViaComment(u.id, "先の答え", "human")?.id, first.id);
});

test("差し戻しの引き継ぎ: 先送り中の Todo と Inbox の次回分は今日の Todo へ寄せる", () => {
  for (const place of ["todo", "inbox"] as const) {
    const t = aiTodo(`日課 ${place}`, { recur: "week", acceptance: "OK", scheduledDate: today() });
    updateTask(t.id, { status: "doing" }, AI1);
    reportWithOpenNext(t.id, AI1, "やった");
    const n = nextOf(t.id)[0];
    updateTask(n.id, { status: place, scheduledDate: day(7) }, "human");
    reviewTask(t.id, "reject", "違う", "human");
    const after = getTask(n.id)!;
    assert.equal(after.status, "todo", place);
    assert.equal(after.scheduledDate, today(), place);
  }
});

test("見え方: claim しただけの Todo は待ち行列に数えない。Archive 済みには質問できない", () => {
  const before = sessionView(AI1).queueLength;
  const t = aiTodo("claim 済み");
  assert.equal(sessionView(AI1).queueLength, before + 1);
  claimTask(t.id, "ai:claude-code:other");
  assert.equal(sessionView(AI1).queueLength, before);
  const a = createTask({ title: "片付け済み", status: "todo" }, "human");
  updateTask(a.id, { status: "done" }, "human");
  updateTask(a.id, { status: "archived" }, "human");
  throwsWith(() => askQuestion(a.id, "?", undefined, AI1), /完了\/アーカイブ済み/);
  assert.ok(!listOpenQuestions().some((q) => q.taskId === a.id));
});

/** 記録の時刻を、書いた順(id 順)に1分ずつ並べ直す(同じミリ秒に重なった記録の前後を確かにする) */
function spreadLogs(id: string) {
  const rows = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all().sort((a, b) => a.id - b.id);
  rows.forEach((r, i) => getDb().update(activityLog).set({ createdAt: ago(5 - i / 60) }).where(eq(activityLog.id, r.id)).run());
}

test("読み落とし: 種類つきの人間の記録(回答・差し戻し)は数えない。前の作業の着手まで遡らない", () => {
  const t = aiTodo("回答の記録");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "💬 回答: A", "human", "answer");
  spreadLogs(t.id);
  assert.equal(completeTask(t.id, "やった", AI1)?.unreadHumanComment, undefined);

  const u = aiTodo("作業から一度離れる");
  updateTask(u.id, { status: "doing" }, AI1);
  addComment(u.id, "前の作業への指示", "human");
  updateTask(u.id, { status: "todo" }, AI1);
  updateTask(u.id, { status: "doing" }, AI1);
  spreadLogs(u.id);
  // 22回目から、どのAIも返していない指示は、作業から一度離れた後でも読み落としに数える(手放した回の指示が黙って落ちた)
  assert.equal(completeTask(u.id, "やった", AI1)?.unreadHumanComment, "前の作業への指示");
});

test("待ち行列: 他のセッションが占有中の委任は数えない", () => {
  const t = aiTodo("占有中の委任");
  claimTask(t.id, "ai:claude-code:other");
  assert.equal(isQueued(getTask(t.id)!), false);
});

test("上限ちょうどの完了報告と回答は通す(接頭辞と引用の分で断らない)", () => {
  const t = aiTodo("上限ちょうど");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.ok(completeTask(t.id, "x".repeat(20_000), AI1)?.task.reportedAt);
  const u = aiTodo("上限ちょうどの回答");
  const q = askQuestion(u.id, "あ".repeat(5_000), undefined, AI1);
  assert.ok(answerQuestion(q.id, "い".repeat(20_000), "human").question.answeredAt);
});
