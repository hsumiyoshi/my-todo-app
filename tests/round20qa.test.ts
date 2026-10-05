/**
 * 20回目のQAの壊し方(mutants-r20.mjs)のうち、素通りした物を塞ぐテスト。
 * HEAD(c8f8d04)ではすべて通り、対応する壊し方を当てると失敗する。tests/ に置いて使う
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks as tasksT } from "../lib/schema";
import { claimTask, createTask, getTask, updateTask, silentHumanTurn } from "../lib/tasks";
import { answerQuestion, answerViaCommentWithTask, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r20a";
const AI2 = "ai:claude-code:r20b";
/** そのタスクの記録を、記録の順に1秒ずつ離して過去へずらす(同じミリ秒の記録で順序が崩れないように) */
const spreadLogs = (id: string, base = Date.now() - 600_000) => {
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 1000).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};
const bucketOf = (me: string, id: string) => {
  const b = sessionView(me).buckets;
  for (const k of Object.keys(b) as (keyof typeof b)[]) {
    const it = b[k].find((v) => v.id === id);
    if (it) return { bucket: k, detail: it.detail ?? {} };
  }
  return null;
};
const aiTask = (title: string) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  return t;
};
const wait = (ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end);
};

test("R20-M1 人間が作業中にした後で claim し直した手伝いのAIには、humanStarted を付けない", () => {
  const t = createTask({ title: "M1", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "todo" }, AI1); // 一度手を引く
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1); // 人間の着手の後から手伝う
  spreadLogs(t.id);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "inProgress");
  assert.equal(it?.detail.humanStarted, undefined);
});

test("R20-M2 別のタスクを後から claim しても、人間が着手した印は消さない", () => {
  const t = createTask({ title: "M2", status: "todo" }, "human");
  claimTask(t.id, AI1);
  spreadLogs(t.id);
  updateTask(t.id, { status: "doing" }, "human");
  wait(3);
  const other = createTask({ title: "M2 other", status: "todo", assigneeType: "ai" }, "human");
  claimTask(other.id, AI1);
  assert.equal(bucketOf(AI1, t.id)?.detail.humanStarted, true);
});

test("R20-M3 理由つきの「Archive する(重複なので)」には、片付けを望んだ印を付ける", () => {
  const t = aiTask("M3");
  const q = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "Archive する(重複なので)", "human");
  assert.notEqual(getTask(t.id)?.status, "archived");
  assert.equal(bucketOf(AI1, t.id)?.detail.archiveRequested, true);
});

test("R20-M4 句読点だけの選択肢があっても、「アーカイブして」には片付けを望んだ印を付ける", () => {
  const t = aiTask("M4");
  const q = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける", "。"], AI1);
  answerQuestion(q.id, "アーカイブして", "human");
  assert.equal(bucketOf(AI1, t.id)?.detail.archiveRequested, true);
});

test("R20-M5 選択肢が1つだけでも、紛らわしい「Archiveする」は質問の受付で断る", () => {
  const t = aiTask("M5");
  assert.throws(() => askQuestion(t.id, "片付けますか?", ["Archiveする"], AI1), /紛らわしい/);
});

test("R20-M8 切れた他人の占有は、別のAIの status=todo では外さず、手を引いた記録も付けない", () => {
  const t = createTask({ title: "M8", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  getDb().update(tasksT).set({ claimedAt: new Date(Date.now() - 25 * 3600_000).toISOString() }).where(eq(tasksT.id, t.id)).run();
  updateTask(t.id, { status: "todo" }, AI2);
  const unclaims = getDb().select().from(activityLog).where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "unclaim"))).all();
  assert.equal(unclaims.length, 0);
  assert.equal(getTask(t.id)?.claimedBy, AI1);
});

test("R20-M10 取り下げの後に claim しただけでは、取り下げを受け止めたと見なさない", () => {
  const t = aiTask("M10");
  askQuestion(t.id, "形式は?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  claimTask(t.id, AI1);
  assert.equal(silentHumanTurn(t.id).withdrawnQuestion, "形式は?");
});

test("R20-M15 1行目が選択肢「続ける」と一致する回答は、2行目以降に関係なく片付けの印を付けない", () => {
  const t = aiTask("M15");
  // 20回目から「続ける」で始まるだけでは印を外さない(先頭の行が選択肢と一致する時だけ)。
  // 選択肢自体が片付けの語を含む時に、先頭の行で一致を見ていることを確かめる
  const q = askQuestion(t.id, "片付けますか?", ["Archive する", "古いログをアーカイブして続ける"], AI1);
  answerQuestion(q.id, "古いログをアーカイブして続ける\n理由: 容量が足りない", "human");
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "answered");
  assert.equal(it?.detail.archiveRequested, undefined);
});

test("R20-M16 片付けを聞いた質問が2つある時、コメント欄の「Archive する」は古い方への回答にする", () => {
  const t = aiTask("M16");
  const q1 = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "やはり片付けますか?", ["Archive する", "後で"], AI1);
  const res = answerViaCommentWithTask(t.id, "Archive する", "human");
  assert.equal(res?.question.id, q1.id);
  assert.equal(getTask(t.id)?.status, "archived");
});

test("R20-M17 選択肢が「Archive する」1つだけの質問でも、「Archive する」で片付ける", () => {
  const t = aiTask("M17");
  const q = askQuestion(t.id, "不要になりました。片付けてよければ押してください", ["Archive する"], AI1);
  answerQuestion(q.id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
});
