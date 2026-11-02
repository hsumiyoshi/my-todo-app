/**
 * 14回目の QA が見つけたバグを固定するテスト。直す前のコード(1608a28)では失敗した。
 * 繰り返しの差し戻しの引き継ぎ先・起票の recurFrom・取り下げた質問・付け直した回・時刻の境界・回答の応答の占有
 */
import "./setup";
import { reportAndApprove, reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment, claimTask, completeTask, createTask, deleteTask, getTask, listAnswered, releaseStaleAssignments,
  reviewTask, revertStatus, updateTask, ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
const backdate = (id: string, f: Record<string, unknown>) => getDb().update(tasks).set(f).where(eq(tasks.id, id)).run();
const nextOf = (id: string) => getDb().select().from(tasks).where(eq(tasks.recurFrom, id)).get()!;
const openInstances = (title: string) =>
  getDb().select().from(tasks).where(eq(tasks.title, title)).all().filter((t) => !["done", "archived"].includes(t.status));

test("B1 繰り返しの差し戻し: 直接の次回分が完了済みでも、開いている次々回分へ引き継ぐ(同じ日課を2本開かない)", () => {
  const first = createTask({ title: "B1日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK" }, "human");
  updateTask(first.id, { status: "doing" }, AI1);
  reportWithOpenNext(first.id, AI1, "月");
  const second = nextOf(first.id);
  updateTask(second.id, { status: "todo", scheduledDate: day(0) }, "human");
  updateTask(second.id, { status: "doing" }, AI1);
  reportAndApprove(second.id, AI1, "火");
  const third = nextOf(second.id);
  reviewTask(first.id, "reject", "月曜の分が違う", "human");
  const open = openInstances("B1日課");
  assert.equal(open.length, 1, `開いている回: ${open.map((t) => `#${t.seq}:${t.status}`).join(",")}`);
  assert.ok(sessionView(AI1).buckets.rejected.some((i) => i.id === third.id), "差し戻しが次々回分に届かない");
});

test("B2 起票の recurFrom は内部用。入力から受け付けない(人間の日課の連なりに割り込め、次回分が作られなくなる)", () => {
  const daily = createTask({ title: "B2日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK" }, "human");
  const fake = createTask({ title: "B2偽物", status: "todo", assigneeType: "ai", recurFrom: daily.id } as never, AI1);
  assert.equal(getDb().select().from(tasks).where(eq(tasks.id, fake.id)).get()?.recurFrom, null);
});

test("B3 回答で戻した人間担当の作業中: 質問したAIの占有が切れたら Todo へ戻る(取り下げの経路と同じ)", () => {
  const t = createTask({ title: "B3", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  const q = askQuestion(t.id, "?", undefined, AI1);
  answerQuestion(q.id, "A", "human");
  assert.equal(getTask(t.id)?.claimedBy, AI1);
  backdate(t.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.claimedBy, null);
  assert.equal(after.status, "todo");
});

test("B4 回答済み: 後の質問を人間が取り下げても、受け取り済みの古い回答を再び届けない", () => {
  const t = createTask({ title: "B4", status: "todo", assigneeType: "ai" }, "human");
  const q1 = askQuestion(t.id, "1?", undefined, AI1);
  answerQuestion(q1.id, "A", "human");
  getDb().update(activityLog).set({ createdAt: ago(2) }).where(eq(activityLog.taskId, t.id)).run();
  addComment(t.id, "了解", AI1);
  assert.ok(!listAnswered().some((a) => a.task.id === t.id));
  askQuestion(t.id, "2?", undefined, AI2);
  updateTask(t.id, { status: "todo" }, "human");
  assert.ok(!listAnswered().some((a) => a.task.id === t.id), "古い回答が回答済みに再び出る");
});

test("B5 取り消し: 途中の回を削除して付け直した次々回分を、前々回の完了の取り消しで消さない", () => {
  const first = createTask({ title: "B5日課", status: "todo", recur: "day" }, "human");
  updateTask(first.id, { status: "done" }, "human");
  const second = nextOf(first.id);
  updateTask(second.id, { status: "done" }, "human");
  const third = nextOf(second.id);
  deleteTask(second.id, "human");
  revertStatus(first.id, "human", "done");
  assert.ok(getTask(third.id), "次々回分が消えた");
});

test("B6 タイムブロック: 24:30 のような時刻は断る(24:00 だけ通す)", () => {
  const t = createTask({ title: "B6", status: "todo" }, "human");
  assert.throws(() => updateTask(t.id, { timeBlockStart: `${day(0)}T24:30` }, "human"), ValidationError);
});

test("B7 見積りとブロック: 開始を消しながら見積りを変えても、終了だけを作らない", () => {
  const t = createTask({ title: "B7", status: "todo", timeBlockStart: `${day(0)}T10:00`, timeBlockEnd: `${day(0)}T11:00` }, "human");
  const w = updateTask(t.id, { timeBlockStart: "", estimateMin: 45 }, "human")!;
  assert.equal(w.timeBlockStart, null);
  assert.equal(w.timeBlockEnd, null, `開始の無い終了が残る: ${w.timeBlockEnd}`);
});

test("B8 回答の応答: 戻した占有の claimedBy と claimedAt を揃えて返す", () => {
  const t = createTask({ title: "B8", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  const q = askQuestion(t.id, "?", undefined, AI1);
  const { task } = answerQuestion(q.id, "A", "human");
  assert.equal(task?.claimedBy, AI1);
  assert.ok(task?.claimedAt, "claimedBy は載るのに claimedAt が null");
});
