/**
 * #212: 予定日が先のAIタスクでも、予定日を決めた後に人間が書いた物(コメント・回答・差し戻し)は、
 * 名指しのAIの欄に出す。着手は予定日まで待たせる(deferredUntil)。書いた後に先送りした物は出さない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const ME = "claude-code:private";
const AI = `ai:${ME}`;
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
// 同じミリ秒に並ぶと前後が決まらないので、少し待つ
const tick = () => {
  const end = Date.now() + 3;
  while (Date.now() < end);
};
const find = (id: string) => {
  const b = sessionView(AI).buckets as Record<string, { id: string; detail?: Record<string, unknown> }[]>;
  for (const [name, list] of Object.entries(b)) {
    const hit = list.find((i) => i.id === id);
    if (hit) return { bucket: name, detail: hit.detail ?? {} };
  }
  return null;
};

test("先送り中のタスクへの人間のコメントは、返信の欄に出す。着手は予定日から", () => {
  const t = createTask({ title: "家計チェック", status: "todo", assigneeType: "ai", assigneeId: ME, scheduledDate: day(7) }, "human");
  assert.equal(find(t.id), null, "コメントが無ければ、予定日まで出さない");
  tick();
  addComment(t.id, "一旦現状を確認しておいて", "human");
  const hit = find(t.id);
  assert.equal(hit?.bucket, "needsResponse");
  assert.equal(hit?.detail.deferredUntil, day(7));
  assert.equal(hit?.detail.canStart, false);
});

test("予定日を後から先へ動かした物は、動かした後に書いたコメントだけを出す", () => {
  const t = createTask({ title: "後で寝かせる", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  addComment(t.id, "これもお願い", "human");
  tick();
  updateTask(t.id, { scheduledDate: day(5) }, "human");
  assert.equal(find(t.id), null, "書いた後に先送りした物は「後でやる」なので出さない");
  tick();
  addComment(t.id, "やっぱり先に見ておいて", "human");
  assert.equal(find(t.id)?.bucket, "needsResponse");
});

test("先送り中に付いた回答は、受け取りの欄に出す。再開は予定日から", () => {
  const t = createTask({ title: "質問のある先送り", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  const q = askQuestion(t.id, "どちら?", ["A", "B"], AI);
  updateTask(t.id, { scheduledDate: day(5) }, "human");
  tick();
  answerQuestion(q.id, "A", "human");
  const hit = find(t.id);
  assert.equal(hit?.bucket, "answered");
  assert.equal(hit?.detail.deferredUntil, day(5));
});

test("差し戻した後に先送りした物は、予定日まで出さない(A9 のまま)", () => {
  const t = createTask({ title: "差し戻して寝かせる", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "やった", AI);
  reviewTask(t.id, "reject", "あとで直して", "human");
  tick();
  updateTask(t.id, { scheduledDate: day(10) }, "human");
  assert.equal(find(t.id), null);
});
