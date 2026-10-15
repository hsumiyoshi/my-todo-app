/**
 * 19回目のQAが見つけた台帳のバグの再現テスト(c7c9f83 で失敗する。P1c・P5c は対照で通る)。
 * cfd1549 では P2・P4 が直っている(P2 は質問の受付で断るので askQuestion が投げる)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks as tasksT } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, getTask, reviewTask, silentHumanTurn, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const spreadLogs = (id: string) => {
  const base = Date.now() - 600_000;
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

test("P1 作業中の指示に返さず完了し、検収待ちの確認にだけ返信した後の差し戻しにも、作業中の指示を添える", () => {
  const t = createTask({ title: "P1", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "列名は日本語にして", "human");
  completeTask(t.id, "やった", AI1);
  addComment(t.id, "これはどこに置いた?", "human");
  addComment(t.id, "docs/ に置きました", AI1);
  reviewTask(t.id, "reject", "直して", "human");
  spreadLogs(t.id);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "rejected");
  assert.deepEqual(it?.detail.unansweredInstructions, ["列名は日本語にして"]);
});

test("P2 選択肢の表記ゆれ「Archiveする」は、押して再開させる前に質問の受付で断る", () => {
  const t = createTask({ title: "P2", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.throws(() => askQuestion(t.id, "不要そうです。片付けますか?", ["Archiveする", "続ける"], AI1), /紛らわしい/);
});

// P3(「アーカイブしないで続けて」を続ける回答として扱う)は、否定の言い回しの判定を足さず、
// D43(片付けを押下で決めるか)で決める。今は聞き直しの印が付き、AIが1問で確かめる

test("P4 人間が着手した後に手伝いのAIが途中経過を書いても、humanStarted を消さない", () => {
  const t = createTask({ title: "P4", status: "todo" }, "human");
  claimTask(t.id, AI1);
  getDb().update(tasksT).set({ claimedAt: new Date(Date.now() - 60_000).toISOString() }).where(eq(tasksT.id, t.id)).run();
  // claim の記録も過去へずらす(同じミリ秒に人間の着手が記録されると、「後から着手した」と判定できずに落ちた。CI で2回)
  spreadLogs(t.id);
  updateTask(t.id, { status: "doing" }, "human");
  const before = bucketOf(AI1, t.id);
  addComment(t.id, "途中経過: 半分やった", AI1);
  const after = bucketOf(AI1, t.id);
  assert.equal(before?.detail.humanStarted, true);
  assert.equal(after?.detail.humanStarted, true);
});

test("P5 別のAIの発言は、質問したAIが取り下げを受け止めた印にしない", () => {
  const t = createTask({ title: "P5", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "形式は?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  addComment(t.id, "見ました", AI2);
  spreadLogs(t.id);
  assert.equal(silentHumanTurn(t.id).withdrawnQuestion, "形式は?");
});

test("P1c 対照: 検収中の返信が無ければ作業中の指示を添える", () => {
  const t = createTask({ title: "P1c", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "列名は日本語にして", "human");
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "直して", "human");
  spreadLogs(t.id);
  const it = bucketOf(AI1, t.id);
  assert.deepEqual(it?.detail.unansweredInstructions, ["列名は日本語にして"]);
});
test("P5c 対照: 別のAIの発言が無ければ取り下げの印を付ける", () => {
  const t = createTask({ title: "P5c", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "形式は?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  spreadLogs(t.id);
  assert.equal(silentHumanTurn(t.id).withdrawnQuestion, "形式は?");
});
