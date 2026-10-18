/**
 * #274: 予定日が先で、AIが返す発言も無い物を「AIの番」から外し、「予定日待ち」にたたむ。
 * 予定日を先にして保留した物(#108)や、来月の日課(#129)が「AIが作業中」と出続けていた
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, claimTask, createTask, updateTask } from "../lib/tasks";
import { aiFeedColumn } from "../lib/aiFeed";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";
import { eq } from "drizzle-orm";

const BIZ = "claude-code:haruki";
const AI = `ai:${BIZ}`;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const phaseOf = (id: string) => aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === id)?.phase;

test("AIの起票を人間が延ばさせ、AIが予定日を先にして返した物は、予定日待ちにする(#108 の形)", () => {
  const t = createTask({ title: "R274 メールを用意する", status: "todo", assigneeType: "ai", assigneeId: BIZ }, AI);
  updateTask(t.id, { status: "doing" }, "human");
  addComment(t.id, "期限、予定日を延伸して", "human");
  updateTask(t.id, { scheduledDate: day(14), dueDate: day(40) }, AI);
  addComment(t.id, "延ばしました", AI);
  assert.equal(phaseOf(t.id), "later");
});

test("予定日を決めた後に人間が書いたら、AIが返すまでAIの番に戻す。返したら予定日待ちに戻る", () => {
  const t = createTask({ title: "R274 来月の確認", status: "todo", assigneeType: "ai", assigneeId: BIZ, recur: "month" }, AI);
  addComment(t.id, "見ておいて", "human");
  updateTask(t.id, { scheduledDate: day(3) }, AI);
  addComment(t.id, "予定日に見ます", AI);
  assert.equal(phaseOf(t.id), "later");
  addComment(t.id, "やっぱり今見て", "human");
  assert.equal(phaseOf(t.id), "ai");
  addComment(t.id, "受け取りました", AI);
  assert.equal(phaseOf(t.id), "later");
});

test("人間が予定日を先にして頼んだ物は、AIが受け取る前でも予定日待ちにする", () => {
  const t = createTask(
    { title: "R274 来週の依頼", description: "来週これをやって", status: "todo", assigneeType: "ai", assigneeId: BIZ, scheduledDate: day(5) },
    "human"
  );
  const th = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.phase, "later");
  assert.equal(th.canReply, true, "予定日待ちでも、ここから返信できる");
});

test("AIが占有して作業中の物・締切が今日の物は、予定日が先でもAIの番に残す", () => {
  const held = createTask({ title: "R274 先に始めた", status: "todo", assigneeType: "ai", assigneeId: BIZ, scheduledDate: day(5) }, "human");
  claimTask(held.id, AI);
  updateTask(held.id, { status: "doing" }, AI);
  assert.equal(phaseOf(held.id), "ai");
  const due = createTask(
    { title: "R274 締切が今日", status: "todo", assigneeType: "ai", assigneeId: BIZ, scheduledDate: day(5), dueDate: day(0) },
    "human"
  );
  assert.equal(phaseOf(due.id), "ai");
});

test("予定日待ちは、最後の発言が21日より前でも列に残す(AIの番と同じ)", () => {
  const t = createTask({ title: "R274 古い依頼", status: "todo", assigneeType: "ai", assigneeId: BIZ, scheduledDate: day(10) }, "human");
  const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
  getDb().update(tasks).set({ createdAt: old, updatedAt: old }).where(eq(tasks.id, t.id)).run();
  assert.equal(phaseOf(t.id), "later");
});
