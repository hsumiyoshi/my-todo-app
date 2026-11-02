/**
 * 15回目のレビュー対応のテスト。
 * 連投された指示・重ねた質問の回答をすべて届けること、人間の回答で片付けること、
 * 名指しの日課の引き継ぎ、作業中の欄の書き換え、人間の Todo を手伝うAIの占有を固定する
 */
import "./setup";
import { reportAndApprove } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, getTask, revertStatus, updateTask } from "../lib/tasks";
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

test("連投された指示は、返信待ちにすべて届く", () => {
  const t = createTask({ title: "連投", status: "todo", assigneeType: "ai" }, "human");
  addComment(t.id, "A を直して", "human");
  addComment(t.id, "B も", "human");
  addComment(t.id, "C のテストも足して", "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.needsResponse.find((i) => i.id === t.id);
  assert.deepEqual(item?.detail?.comments, ["A を直して", "B も", "C のテストも足して"]);
});

test("作業中に連投された指示も、作業中の項目にすべて添える。AIが返した後の物だけ", () => {
  const t = createTask({ title: "作業中の連投", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "古い指示", "human");
  addComment(t.id, "了解", AI1);
  addComment(t.id, "一つ目", "human");
  addComment(t.id, "二つ目", "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.deepEqual(item?.detail?.humanComments, ["一つ目", "二つ目"]);
});

test("重ねた質問の回答は、すべて回答の欄に添える", () => {
  const t = createTask({ title: "2問", status: "todo", assigneeType: "ai" }, "human");
  const q1 = askQuestion(t.id, "1問目", undefined, AI1);
  const q2 = askQuestion(t.id, "2問目", undefined, AI1);
  answerQuestion(q1.id, "答え1", "human");
  answerQuestion(q2.id, "答え2", "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.equal((item?.detail?.answers as string[] | undefined)?.length, 2);
});

test("「Archive する」を選んで答えると、人間の片付けとして台帳が Archive する", () => {
  const t = createTask({ title: "不要かも", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "不要と思う。片付けてよい?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
  const k = createTask({ title: "続ける", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(k.id, "片付けてよい?", ["Archive する", "続ける"], AI1).id, "続ける", "human");
  assert.equal(getTask(k.id)?.status, "todo");
  // 16回目から: 選択肢に無い質問への自由記述でも、空白を省いた「Archiveする」でも片付ける
  const f = createTask({ title: "自由回答", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(f.id, "どうする?", undefined, AI1).id, "Archiveする", "human");
  assert.equal(getTask(f.id)?.status, "archived");
});

test("着手の後に人間が受け入れ条件を書き換えたら、作業中の項目と完了の結果で知らせる", () => {
  const t = createTask({ title: "条件変更", status: "todo", assigneeType: "ai", acceptance: "A" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  updateTask(t.id, { acceptance: "A と B" }, "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.deepEqual(item?.detail?.changedFields, ["acceptance"]);
  assert.deepEqual(completeTask(t.id, "やった", AI1)?.humanChangedFields, ["acceptance"]);
});

test("人間担当の Todo を claim して質問したAIは、回答後も占有を持つ", () => {
  const t = createTask({ title: "人間の Todo を手伝う", status: "todo" }, "human");
  claimTask(t.id, AI1);
  answerQuestion(askQuestion(t.id, "?", undefined, AI1).id, "A", "human");
  const after = getTask(t.id)!;
  assert.equal(after.status, "todo");
  assert.equal(after.claimedBy, AI1);
});

test("人間が答えずに取り下げた質問・AIの完了を取り消した印を、委任に添える", () => {
  const t = createTask({ title: "取り下げ", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(t.id, "AかBか?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  const w = sessionView(AI1).buckets.delegatedTodo.find((i) => i.id === t.id);
  assert.equal(w?.detail?.withdrawnQuestion, "AかBか?");
  const r = createTask({ title: "完了の取り消し", status: "todo", assigneeType: "ai" }, "human");
  updateTask(r.id, { status: "doing" }, AI1);
  // AIの報告を完了にしてから、取り消した(完了者は報告したAI。#459)
  reportAndApprove(r.id, AI1, "やった");
  // 完了を手で開き直す(取り消しのトーストは報告待ちへ戻すので、状態を選んで戻す。#459)
  updateTask(r.id, { status: "todo" }, "human");
  spreadLogs(r.id);
  const v = sessionView(AI1).buckets.delegatedTodo.find((i) => i.id === r.id);
  assert.equal(v?.detail?.completionReverted, true, JSON.stringify(getTask(r.id)));
});

test("名指しの日課で、前の回も同じ名指しが来ずに戻されていたら、次回分は共有プールにする", () => {
  const first = createTask({ title: "名指しの日課", status: "todo", assigneeType: "ai", assigneeId: "gone", recur: "day" }, "human");
  const db = getDb();
  const release = (id: string) =>
    db.insert(activityLog).values({ taskId: id, actor: "system", action: "release", detail: JSON.stringify({ releasedAssignee: "gone" }), createdAt: new Date().toISOString() }).run();
  release(first.id);
  updateTask(first.id, { assigneeId: "" }, "system");
  updateTask(first.id, { status: "done" }, "human");
  const second = db.select().from(tasks).where(eq(tasks.recurFrom, first.id)).get()!;
  assert.equal(second.assigneeId, "gone", "1回目の戻しの後は名指しを引き継ぐ");
  release(second.id);
  updateTask(second.id, { assigneeId: "" }, "system");
  updateTask(second.id, { status: "done" }, "human");
  const third = db.select().from(tasks).where(eq(tasks.recurFrom, second.id)).get()!;
  assert.equal(third.assigneeId, null, "2回続けて来なければ名指しを外す");
});

test("人間の作業中を claim して重ねて質問したAIは、2問とも答えられた後に占有を戻す", () => {
  const t = createTask({ title: "重ねた質問の占有", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  const q1 = askQuestion(t.id, "1問目", undefined, AI1);
  const q2 = askQuestion(t.id, "2問目", undefined, AI1);
  answerQuestion(q1.id, "A", "human");
  answerQuestion(q2.id, "B", "human");
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.claimedBy, AI1);
});
