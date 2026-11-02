/**
 * 17回目のレビュー対応のテスト。
 * 占有の手放し・名指しの「来た」の数え方・引き継いだ差し戻しの指摘・片付けの取り消し・回答の表記ゆれを固定する
 */
import "./setup";
import { reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, getTask, reviewTask, silentHumanTurn, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion, isArchiveAnswer } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};

test("占有したまま着手していない Todo を、AIが status=todo で返したら占有を外す", () => {
  const t = createTask({ title: "手を引く", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  assert.equal(updateTask(t.id, { status: "todo" }, AI1)?.claimedBy, null);
});

test("名指しのセッションが claim だけして止まった回は「来なかった」に数え、2回続けば名指しを外す", () => {
  const db = getDb();
  const release = (id: string) =>
    db.insert(activityLog).values({ taskId: id, actor: "system", action: "release", detail: JSON.stringify({ releasedAssignee: "claude-code:alpha" }), createdAt: new Date().toISOString() }).run();
  const first = createTask({ title: "claim だけの日課", status: "todo", assigneeType: "ai", assigneeId: "claude-code:alpha", recur: "day" }, "human");
  claimTask(first.id, AI1);
  release(first.id);
  updateTask(first.id, { assigneeId: "" }, "system");
  updateTask(first.id, { status: "done" }, "human");
  const second = db.select().from(tasks).where(eq(tasks.recurFrom, first.id)).get()!;
  updateTask(second.id, { status: "todo" }, "human");
  claimTask(second.id, AI1);
  release(second.id);
  updateTask(second.id, { assigneeId: "" }, "system");
  updateTask(second.id, { status: "done" }, "human");
  const third = db.select().from(tasks).where(eq(tasks.recurFrom, second.id)).get()!;
  assert.equal(third.assigneeId, null);
});

test("日課の差し戻しを次回分へ引き継ぐ時、完了報告の後の指摘も理由に添える", () => {
  const t = createTask({ title: "引き継ぐ指摘", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  reportWithOpenNext(t.id, AI1, "やった");
  addComment(t.id, "ログの添付が無い", "human");
  spreadLogs(t.id);
  reviewTask(t.id, "reject", "コメント参照", "human");
  const next = getDb().select().from(tasks).where(eq(tasks.recurFrom, t.id)).get()!;
  const item = sessionView(AI1).buckets.rejected.find((i) => i.id === next.id);
  assert.match(String(item?.detail?.reason ?? ""), /ログの添付が無い/);
});

test("「Archive する」で片付けた後に人間が戻したら、古い回答を届けず、取り消した印を添える", () => {
  const t = createTask({ title: "片付けの取り消し", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1).id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
  updateTask(t.id, { status: "todo" }, "human");
  assert.ok(!sessionView(AI1).buckets.answered.some((i) => i.id === t.id));
  assert.equal(silentHumanTurn(t.id).archiveReverted, true);
});

test("「Archive する。」「アーカイブする」「Archive」も片付けの回答として受ける。似た語は受けない", () => {
  for (const a of ["Archive する。", "アーカイブする", "Archive", "archive!"]) assert.ok(isArchiveAnswer(a), a);
  for (const a of ["Archive しない", "Archive するのはまだ早い", "続ける"]) assert.ok(!isArchiveAnswer(a), a);
});

test("人間の Todo を claim して質問したAIが取り下げたら、占有も戻す", () => {
  const t = createTask({ title: "手伝いの取り下げ", status: "todo" }, "human");
  claimTask(t.id, AI1);
  askQuestion(t.id, "?", undefined, AI1);
  const after = updateTask(t.id, { status: "todo" }, AI1)!;
  assert.equal(after.status, "todo");
  assert.equal(after.claimedBy, AI1);
});

test("他者待ちで重ねた質問の1問目に「Archive する」と答えたら、待ち相手を残して片付ける(取り消すと他者待ちへ戻る)", () => {
  const t = createTask({ title: "他者待ちの片付け", status: "waiting_ext", waitingFor: "取引先", assigneeType: "ai" }, "human");
  const q1 = askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "続けるなら?", ["A", "B"], AI1);
  answerQuestion(q1.id, "Archive する", "human");
  const after = getTask(t.id)!;
  assert.equal(after.status, "archived");
  assert.equal(after.waitingFor, "取引先");
});

test("空の選択肢は、空と分かる文言で断る", () => {
  const t = createTask({ title: "空の選択肢", status: "todo", assigneeType: "ai" }, "human");
  assert.throws(() => askQuestion(t.id, "?", ["A", " "], AI1), /空の選択肢/);
});

test("差し戻しの欄に、作業中に書かれて返していない指示を添える。答えずに取り下げた質問の印も", () => {
  const t = createTask({ title: "返していない指示", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "ログも確認して", "human");
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "コメント参照", "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.rejected.find((i) => i.id === t.id);
  assert.deepEqual(item?.detail?.unansweredInstructions, ["ログも確認して"]);
});
