/**
 * 20回目のQAで見つけたバグの再現テスト。HEAD(c8f8d04)ではすべて失敗する(直ったら通る)。tests/ に置いて使う
 */
import "./setup";
import { reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks as tasksT } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, getTask, reviewTask, todayStr, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r20a";
const AI2 = "ai:claude-code:r20b";
const spreadAll = () => {
  const base = Date.now() - 600_000;
  const logs = getDb().select().from(activityLog).all();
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

test("BUG-A 手伝いを続けるかを聞いて「手伝いを続ける」と答えたら、humanStarted を消す", () => {
  const t = createTask({ title: "A", status: "todo" }, "human");
  claimTask(t.id, AI1);
  wait(3);
  updateTask(t.id, { status: "doing" }, "human");
  assert.equal(bucketOf(AI1, t.id)?.detail.humanStarted, true);
  const q = askQuestion(t.id, "人間が作業中にしました。手伝いを続けますか?", ["手伝いを続ける", "自分でやる"], AI1);
  answerQuestion(q.id, "手伝いを続ける", "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "続けます", AI1);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "inProgress");
  assert.equal(it?.detail.humanStarted, undefined);
});

test("BUG-F 取り下げを受けて別のAIが作業・完了した物の差し戻しに、古い取り下げの印を添えない", () => {
  const t = aiTask("F");
  askQuestion(t.id, "形式は?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  claimTask(t.id, AI2);
  updateTask(t.id, { status: "doing" }, AI2);
  addComment(t.id, "取り下げを確認しました。CSV で進めます", AI2);
  completeTask(t.id, "やった", AI2);
  reviewTask(t.id, "reject", "列名が違う", "human");
  spreadAll();
  const it = bucketOf(AI2, t.id);
  assert.equal(it?.bucket, "rejected");
  assert.equal(it?.detail.withdrawnQuestion, undefined);
});

test("BUG-G 重ねた質問を古い順に答えても、片付けの質問への「アーカイブして」の印を残す", () => {
  const t = aiTask("G");
  const q1 = askQuestion(t.id, "不要そうです。片付けますか?", ["Archive する", "続ける"], AI1);
  const q2 = askQuestion(t.id, "続けるなら形式は?", ["CSV", "JSON"], AI1);
  answerQuestion(q1.id, "アーカイブして", "human");
  wait(3);
  answerQuestion(q2.id, "CSV", "human");
  assert.equal(bucketOf(AI1, t.id)?.detail.archiveRequested, true);
});

test("BUG-B 「A」「B」のような短い選択肢があっても、「アーカイブして」には片付けを望んだ印を付ける", () => {
  const t = aiTask("B");
  const q = askQuestion(t.id, "どうしますか?", ["A", "B", "Archive する"], AI1);
  answerQuestion(q.id, "アーカイブして", "human");
  assert.equal(bucketOf(AI1, t.id)?.detail.archiveRequested, true);
});

test("BUG-H 日課の差し戻しを次回分へ引き継いでも、作業中に返していない指示を届ける", () => {
  const t = createTask({ title: "H", status: "todo", assigneeType: "ai", acceptance: "A", recur: "day", scheduledDate: todayStr() }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "列名は日本語にして", "human");
  // 着手とコメントが同じミリ秒になると前後が決まらない(半分ほどの確率で落ちていた)。時刻を離す
  spreadAll();
  reportWithOpenNext(t.id, AI1, "やった");
  const next = getDb().select().from(tasksT).where(eq(tasksT.recurFrom, t.id)).get()!;
  reviewTask(t.id, "reject", "直して", "human");
  spreadAll();
  const it = bucketOf(AI1, next.id);
  assert.equal(it?.bucket, "rejected");
  const text = JSON.stringify(it?.detail);
  assert.ok(text.includes("列名は日本語にして"), text);
});

test("BUG-C 回答を受け取って claim した後に手を引いても、同じ回答を回答済みの欄に出し直さない", () => {
  const t = aiTask("C");
  const q = askQuestion(t.id, "形式は?", ["CSV", "JSON"], AI1);
  answerQuestion(q.id, "CSV", "human");
  wait(3);
  claimTask(t.id, AI1);
  assert.notEqual(bucketOf(AI1, t.id)?.bucket, "answered");
  updateTask(t.id, { status: "todo" }, AI1);
  assert.notEqual(bucketOf(AI1, t.id)?.bucket, "answered");
});

test("BUG-I 1行目が「archive」の2行の選択肢は、片付けと紛らわしいので質問の受付で断る", () => {
  const t = aiTask("I");
  assert.throws(() => askQuestion(t.id, "ログはどうしますか?", ["Archive する", "archive\n(ログのフォルダへ移す)"], AI1), /紛らわしい/);
});
