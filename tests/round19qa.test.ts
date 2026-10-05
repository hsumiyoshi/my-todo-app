/**
 * 19回目のQAの壊し方(scripts/mutation.mjs の形で mutants-r19.mjs に置いた物)を塞ぐテスト。
 * HEAD(c7c9f83)ではすべて通り、対応する壊し方を当てると失敗する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, questions, tasks as tasksT } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, getTask, getTaskActivity, reviewTask, revertStatus, silentHumanTurn, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r19a";
const AI2 = "ai:claude-code:r19b";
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
const aiTask = (title: string) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  return t;
};
const setQ = (id: number, v: Partial<typeof questions.$inferInsert>) => getDb().update(questions).set(v).where(eq(questions.id, id)).run();

test("R19-M1 前後に空白のある選択肢「Archive する 」を選んだ回答でも片付ける", () => {
  const t = aiTask("M1");
  const q = askQuestion(t.id, "片付けますか?", ["Archive する ", "続ける"], AI1);
  answerQuestion(q.id, "Archive する ", "human");
  assert.equal(getTask(t.id)?.status, "archived");
});

test("R19-M3 選択肢の JSON が壊れた質問は自由記述として扱い、「Archive する」で片付ける(画面と同じ)", () => {
  const t = aiTask("M3");
  const q = askQuestion(t.id, "片付けますか?", undefined, AI1);
  setQ(q.id, { options: "[broken" });
  answerQuestion(q.id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
});

test("R19-M4 配列でない選択肢の質問も自由記述として扱い、「Archive する」で片付ける", () => {
  const t = aiTask("M4");
  const q = askQuestion(t.id, "片付けますか?", undefined, AI1);
  setQ(q.id, { options: "{}" });
  answerQuestion(q.id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
});

test("R19-M5 2行目以降にだけ「アーカイブ」と書いた回答には、片付けを望んだ印を付けない", () => {
  const t = aiTask("M5");
  const q = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  // 1行目を選択肢と違う言い方にする(「続ける」で始まると、19回目の直しで先に印を外すので壊し方を測れない)
  answerQuestion(q.id, "まだ要ります\n古いログのアーカイブは来月考える", "human");
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "answered");
  assert.equal(it?.detail.archiveRequested, undefined);
});

test("R19-M6 大文字で始まる「Archive して」にも、片付けを望んだ印を付ける", () => {
  const t = aiTask("M6");
  const q = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "Archive して", "human");
  assert.notEqual(getTask(t.id)?.status, "archived");
  assert.equal(bucketOf(AI1, t.id)?.detail.archiveRequested, true);
});

test("R19-M7 「Archive する」を出していない質問への「アーカイブ…」には印を付けない", () => {
  const t = aiTask("M7");
  const q = askQuestion(t.id, "古いログはどこへ?", undefined, AI1);
  answerQuestion(q.id, "アーカイブフォルダに移して", "human");
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "answered");
  assert.equal(it?.detail.archiveRequested, undefined);
});

test("R19-M8 別のAIが後から質問して取り下げられても、先に質問したAIへの回答は届ける", () => {
  const t = aiTask("M8");
  const q1 = askQuestion(t.id, "形式は?", undefined, AI1);
  answerQuestion(q1.id, "CSV", "human");
  setQ(q1.id, { createdAt: new Date(Date.now() - 120_000).toISOString(), answeredAt: new Date(Date.now() - 60_000).toISOString() });
  askQuestion(t.id, "区切りは?", undefined, AI2);
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(bucketOf(AI1, t.id)?.bucket, "answered");
});

test("R19-M9 回答の前に重ねていた質問を人間が取り下げても、先の質問への回答は届ける", () => {
  const t = aiTask("M9");
  const q1 = askQuestion(t.id, "形式は?", undefined, AI1);
  const q2 = askQuestion(t.id, "区切りは?", undefined, AI1);
  setQ(q1.id, { createdAt: new Date(Date.now() - 120_000).toISOString() });
  setQ(q2.id, { createdAt: new Date(Date.now() - 90_000).toISOString() });
  answerQuestion(q1.id, "CSV", "human");
  updateTask(t.id, { status: "todo" }, "human");
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "answered");
});

test("R19-M10 選択肢の質問に自由記述で答えた「アーカイブ」(フォルダ名)は、回答としてAIに届ける", () => {
  const t = aiTask("M10");
  const q = askQuestion(t.id, "ログはどのフォルダに?", ["tmp", "logs"], AI1);
  answerQuestion(q.id, "アーカイブ", "human");
  assert.notEqual(getTask(t.id)?.status, "archived");
  assert.equal(bucketOf(AI1, t.id)?.bucket, "answered");
});

test("R19-M11 先に「続ける」、後で「Archive する」と答えて片付けた物を戻したら、片付けの取り消しの印を付ける", () => {
  const t = aiTask("M11");
  const q1 = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  answerQuestion(q1.id, "続ける", "human");
  setQ(q1.id, { answeredAt: new Date(Date.now() - 60_000).toISOString() });
  updateTask(t.id, { status: "doing" }, AI1);
  const q2 = askQuestion(t.id, "やはり片付けますか?", ["Archive する", "続ける"], AI1);
  answerQuestion(q2.id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
  revertStatus(t.id, "human", "archived");
  assert.equal(silentHumanTurn(t.id).archiveReverted, true);
});

test("R19-M12 フォルダ名の「アーカイブ」と答えた後に手で片付けて戻しても、片付けの取り消しの印を付けない", () => {
  const t = aiTask("M12");
  const q = askQuestion(t.id, "ログはどのフォルダに?", ["tmp", "logs"], AI1);
  answerQuestion(q.id, "アーカイブ", "human");
  updateTask(t.id, { status: "archived" }, "human");
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(silentHumanTurn(t.id).archiveReverted, undefined);
});

test("R19-M13 取り下げの後に人間がコメントしても、AIが受け止めた印にはしない", () => {
  const t = aiTask("M13");
  askQuestion(t.id, "形式は?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  addComment(t.id, "やっぱり後で決める", "human");
  assert.equal(silentHumanTurn(t.id).withdrawnQuestion, "形式は?");
});

test("R19-M14 取り下げの後にAIが作業中にしていれば(コメントが無くても)、取り下げの印を付けない", () => {
  const t = aiTask("M14");
  askQuestion(t.id, "形式は?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(silentHumanTurn(t.id).withdrawnQuestion, undefined);
});

test("R19-M15 報告の後に人間の指摘があっても、作業中の返していない指示を差し戻しの欄に添える", () => {
  const t = aiTask("M15");
  addComment(t.id, "列名は日本語にして", "human");
  completeTask(t.id, "やった", AI1);
  addComment(t.id, "単位も入れて", "human");
  reviewTask(t.id, "reject", "直して", "human");
  spreadLogs(t.id);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "rejected");
  assert.deepEqual(it?.detail.unansweredInstructions, ["列名は日本語にして"]);
});

test("R19-M16 AI担当の占有中に人間が作業中にしても、humanStarted は人間担当の手伝いだけに付ける", () => {
  const t = createTask({ title: "M16", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  getDb().update(tasksT).set({ claimedAt: new Date(Date.now() - 60_000).toISOString() }).where(eq(tasksT.id, t.id)).run();
  updateTask(t.id, { status: "doing" }, "human");
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "inProgress");
  assert.equal(it?.detail.humanStarted, undefined);
});

test("R19-M17 人間が作業中にした後から claim して手伝うAIには、humanStarted を付けない", () => {
  const t = createTask({ title: "M17", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  spreadLogs(t.id);
  claimTask(t.id, AI1);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "inProgress");
  assert.equal(it?.detail.humanStarted, undefined);
});

test("R19-M18 作業中から Todo へ戻した時は、手を引いた記録(unclaim)を重ねない", () => {
  const t = aiTask("M18");
  updateTask(t.id, { status: "todo" }, AI1);
  assert.equal(getTaskActivity(t.id).filter((a) => a.action === "unclaim").length, 0);
});

test("R19-M19 status=todo で手を引いたら、占有の時刻も消す", () => {
  const t = createTask({ title: "M19", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  const row = getTask(t.id)!;
  assert.equal(row.claimedBy, null);
  assert.equal(row.claimedAt, null);
});
