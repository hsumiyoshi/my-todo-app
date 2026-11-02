/**
 * 14回目に QA が考えた壊し方(r14-mutants.mjs)のうち、素通りした物を塞ぐテスト。
 * 13回目に足した判定(繰り返しの付け直し・回答後の占有・名指しの質問・引き継いだ差し戻し・担当の既定)の
 * 「許す側」と「境界」を固定する
 */
import "./setup";
import { reportAndApprove, reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, questions, tasks } from "../lib/schema";
import {
  claimTask, completeTask, createTask, deleteTask, getTask, listAnswered, releaseStaleAssignments, reviewTask,
  updateTask, ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
const nextOf = (id: string) => getDb().select().from(tasks).where(eq(tasks.recurFrom, id)).get()!;
const backdate = (id: string, f: Record<string, unknown>) => getDb().update(tasks).set(f).where(eq(tasks.id, id)).run();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const bucketOf = (me: string, id: string) =>
  Object.entries(sessionView(me).buckets).find(([, items]) => items.some((i) => i.id === id))?.[0] ?? null;

test("R14-1 繰り返しの付け直し: Todo に出した次回分も、最初の回を消したら新しい最初の回になる", () => {
  const first = createTask({ title: "日課", status: "todo", recur: "day" }, "human");
  updateTask(first.id, { status: "done" }, "human");
  const second = nextOf(first.id);
  updateTask(second.id, { status: "todo", scheduledDate: day(0) }, "human");
  deleteTask(first.id, "human");
  assert.equal(getTask(second.id)?.recurFrom, null);
  assert.equal(getTask(second.id)?.createdBy, "human");
});

test("R14-2 繰り返しの付け直し: AIの日課の最初の回を人間が消しても、次回分はAIの起票のまま(題名を直せる)", () => {
  const first = createTask({ title: "自分の日課", status: "todo", assigneeType: "ai", recur: "day" }, AI1);
  updateTask(first.id, { status: "doing" }, AI1);
  reportAndApprove(first.id, AI1, "やった");
  const second = nextOf(first.id);
  deleteTask(first.id, "human");
  assert.equal(getTask(second.id)?.createdBy, AI1);
  assert.equal(updateTask(second.id, { title: "直した" }, AI1)?.title, "直した");
});

test("R14-3 担当の既定: 人間担当に残っていた名指しは、AIへ切り替えても起票者で上書きしない", () => {
  const t = createTask({ title: "人間宛(名指し付き)", status: "todo", assigneeType: "human", assigneeId: "claude-code:beta" }, AI1);
  assert.equal(updateTask(t.id, { assigneeType: "ai" }, "human")?.assigneeId, "claude-code:beta");
});

test("R14-4 担当の既定: 名前の無いAIの起票をAIへ切り替えても、unknown の名指しにしない", () => {
  const t = createTask({ title: "名無しの起票", status: "todo", assigneeType: "human" }, "ai:unknown");
  assert.equal(updateTask(t.id, { assigneeType: "ai" }, "human")?.assigneeId, null);
});

test("R14-5 引き継いだ差し戻し: 引き継ぎ先が人間担当に変わっていても、完了したAIに届く(他のAIには届かない)", () => {
  const first = createTask({ title: "AIの日課", status: "todo", assigneeType: "ai", recur: "day" }, "human");
  updateTask(first.id, { status: "doing" }, AI1);
  reportWithOpenNext(first.id, AI1, "やった");
  const second = nextOf(first.id);
  updateTask(second.id, { assigneeType: "human" }, "human");
  reviewTask(first.id, "reject", "やり直し", "human");
  assert.equal(getTask(second.id)?.status, "todo");
  assert.equal(bucketOf(AI1, second.id), "rejected");
  assert.equal(bucketOf(AI2, second.id), null);
});

test("R14-6 引き継いだ差し戻し: 人間の判断として数え、AIの日課の次回分を Backlog へ逃がせない", () => {
  const first = createTask({ title: "AI起票の日課", status: "todo", assigneeType: "ai", recur: "day" }, AI1);
  updateTask(first.id, { status: "doing" }, AI1);
  reportWithOpenNext(first.id, AI1, "やった");
  const second = nextOf(first.id);
  reviewTask(first.id, "reject", "違う", "human");
  assert.equal(getTask(second.id)?.status, "todo");
  throwsWith(() => updateTask(second.id, { status: "backlog", scheduledDate: day(30) }, AI1), /動かせません/);
});

test("R14-7 引き継いだ差し戻し: 今日に寄せた予定日は、人間の更新として記録に残る", () => {
  const first = createTask({ title: "日課(予定付き)", status: "todo", assigneeType: "ai", recur: "day", scheduledDate: day(0) }, "human");
  updateTask(first.id, { status: "doing" }, AI1);
  reportWithOpenNext(first.id, AI1, "やった");
  const second = nextOf(first.id);
  assert.ok(second.scheduledDate! > day(0));
  reviewTask(first.id, "reject", "やり直し", "human");
  const ups = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, second.id), eq(activityLog.action, "update"), eq(activityLog.actor, "human")))
    .all();
  assert.ok(ups.some((u) => /"scheduledDate":"/.test(u.detail ?? "")), "予定日の変更が記録に無い");
});

test("R14-8 名指しの質問の制限: 人間担当に残った名指しでは断らない", () => {
  const t = createTask({ title: "人間担当(名指し付き)", status: "todo", assigneeType: "human", assigneeId: "claude-code:beta" }, "human");
  assert.ok(askQuestion(t.id, "?", undefined, AI1).id);
});

test("R14-9 回答後の占有: 戻した占有は回答の時刻から24時間生きる(質問が1日前でも切れない)", () => {
  const t = createTask({ title: "人間の Todo を手伝う", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  const q = askQuestion(t.id, "?", undefined, AI1);
  getDb().update(questions).set({ createdAt: ago(30) }).where(eq(questions.id, q.id)).run();
  const { task } = answerQuestion(q.id, "A", "human");
  assert.equal(task?.claimedBy, AI1, "回答の応答に占有者が載る");
  // 応答の claimedAt は null のまま(claimedBy だけ載せ替えている)。台帳の値で確かめる
  const row = getTask(t.id)!;
  assert.ok(row.claimedAt && row.claimedAt > ago(1), `占有の時刻が古い: ${row.claimedAt}`);
  assert.equal(bucketOf(AI1, t.id), "inProgress");
  assert.ok(sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id)?.detail?.answer, "作業中の項目に回答が添わない");
});

test("R14-10 回答済み: 質問者でも、先送り中と他人の占有中は出さない", () => {
  const t = createTask({ title: "後から名指し", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "?", undefined, AI1);
  updateTask(t.id, { assigneeId: "claude-code:beta" }, "human");
  answerQuestion(q.id, "はい", "human");
  assert.equal(bucketOf(AI1, t.id), "answered");
  updateTask(t.id, { scheduledDate: day(3) }, "human");
  assert.equal(bucketOf(AI1, t.id), null, "先送り中なのに出る");
  updateTask(t.id, { scheduledDate: "" }, "human");
  claimTask(t.id, AI2);
  assert.equal(bucketOf(AI1, t.id), null, "他人が占有中なのに出る");
});

test("R14-11 回答済み: 質問者でないAIが claim しても、質問者の受け取り済みにはしない", () => {
  const t = createTask({ title: "共有の委任", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "?", undefined, AI1);
  answerQuestion(q.id, "A", "human");
  claimTask(t.id, AI2);
  assert.ok(listAnswered().some((a) => a.task.id === t.id && a.askedBy === AI1));
});

test("R14-12 次回分の担当: 人間の日課の次回分は人間担当のまま", () => {
  const t = createTask({ title: "人間の日課", status: "todo", recur: "day" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(nextOf(t.id).assigneeType, "human");
});

test("R14-13 自動の戻し: AIが作業中にした人間担当は、占有が切れても人間担当のまま Todo へ戻る", () => {
  const t = createTask({ title: "人間の Todo", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  backdate(t.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.status, "todo");
  assert.equal(after.assigneeType, "human");
});

test("R14-14 タイムブロック: 秒も範囲を確かめる(10:00:99 を断る)", () => {
  const t = createTask({ title: "時刻", status: "todo" }, "human");
  throwsWith(() => updateTask(t.id, { timeBlockStart: `${day(0)}T10:00:99` }, "human"), /YYYY-MM-DD/);
  assert.ok(updateTask(t.id, { timeBlockStart: `${day(0)}T10:00:59` }, "human"));
});
