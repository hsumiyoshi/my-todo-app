/**
 * 18回目のレビュー対応のテスト。
 * 回答で片付ける条件(選択肢)・片付けを望んだらしい回答・手伝いの占有・手を引いた記録・差し戻しの欄の重複を固定する
 */
import "./setup";
import { reportAndApprove } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, getTask, reviewTask, silentHumanTurn, startedAt, updateTask } from "../lib/tasks";
import { answerQuestion, answerViaComment, archivesTask, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r18a";
const AI2 = "ai:claude-code:r18b";
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};

test("作業の中身を聞く質問の選択肢「ログをアーカイブする」を選んでも、委任は片付けない(紛らわしい「アーカイブする」は断る)", () => {
  const t = createTask({ title: "古いログの扱い", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.throws(() => askQuestion(t.id, "古いログは?", ["削除する", "アーカイブする"], AI1), /紛らわしい/);
  const q = askQuestion(t.id, "古いログは?", ["削除する", "ログをアーカイブする"], AI1);
  answerQuestion(q.id, "ログをアーカイブする", "human");
  assert.notEqual(getTask(t.id)!.status, "archived");
  assert.ok(sessionView(AI1).buckets.answered.some((i) => i.id === t.id));
});

test("選択肢の無い質問・「Archive する」を出した質問への「Archive する」は片付ける", () => {
  assert.equal(archivesTask(null, "Archive する"), true);
  assert.equal(archivesTask(JSON.stringify(["Archive する", "続ける"]), "アーカイブする"), true);
  assert.equal(archivesTask(JSON.stringify(["削除する", "アーカイブする"]), "アーカイブする"), false);
  assert.equal(archivesTask(JSON.stringify(["続ける", "やめる"]), "Archive する"), false);
});

test("「Archive する」を出した質問に「アーカイブして」と答えたら、片付けず再開もさせない印を付ける", () => {
  const t = createTask({ title: "片付けの言い回し", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "アーカイブして", "human");
  assert.equal(getTask(t.id)!.status, "todo");
  const item = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.equal(item?.detail?.archiveRequested, true);
});

test("「続ける」と答えた時は片付けの印を付けない", () => {
  const t = createTask({ title: "続ける", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "続ける", "human");
  const item = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.ok(item);
  assert.equal(item?.detail?.archiveRequested, undefined);
});

test("手伝いのAIが占有した後で人間が自分で作業中にしたら、作業中の欄に印を付ける", () => {
  const t = createTask({ title: "人間が着手", status: "todo" }, "human");
  claimTask(t.id, AI1);
  spreadLogs(t.id);
  updateTask(t.id, { status: "doing" }, "human");
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.equal(item?.detail?.humanStarted, true);
});

test("AIが自分で作業中にした人間担当には、人間が着手した印を付けない", () => {
  const t = createTask({ title: "AIが着手", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.ok(item);
  assert.equal(item?.detail?.humanStarted, undefined);
});

test("Todo のまま手を引いたら記録を残し、前のセッションの claim まで着手を遡らない", () => {
  const t = createTask({ title: "手を引く記録", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  const logs = getDb().select().from(activityLog).where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "unclaim"))).all();
  assert.equal(logs.length, 1);
  spreadLogs(t.id);
  claimTask(t.id, AI2);
  const claims = getDb().select().from(activityLog).where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "claim"))).all();
  assert.equal(startedAt(t.id), claims.sort((a, b) => a.id - b.id).at(-1)!.createdAt);
});

test("差し戻しの欄で、完了報告の後の指摘を返していない指示に重ねない", () => {
  const t = createTask({ title: "重複しない指摘", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "作業中の指示", "human");
  completeTask(t.id, "やった", AI1);
  addComment(t.id, "報告後の指摘", "human");
  reviewTask(t.id, "reject", "コメント参照", "human");
  spreadLogs(t.id);
  const item = sessionView(AI1).buckets.rejected.find((i) => i.id === t.id);
  assert.deepEqual(item?.detail?.unansweredInstructions, ["作業中の指示"]);
  assert.equal(item?.detail?.humanComment, "報告後の指摘");
});

test("重ねた質問をコメント欄の「Archive する」で片付けて取り消したら、取り消しの印を付ける", () => {
  const t = createTask({ title: "コメントで片付けて戻す", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "続けるなら?", ["A", "B"], AI1);
  answerViaComment(t.id, "Archive する", "human");
  assert.equal(getTask(t.id)!.status, "archived");
  spreadLogs(t.id);
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(silentHumanTurn(t.id).archiveReverted, true);
});

test("前の回で名指しが来なかった日課でも、今回遅れて来て完了したら、次回分へ名指しを引き継ぐ", () => {
  const db = getDb();
  const release = (id: string) =>
    db.insert(activityLog).values({ taskId: id, actor: "system", action: "release", detail: JSON.stringify({ releasedAssignee: "claude-code:r18a" }), createdAt: new Date().toISOString() }).run();
  const first = createTask({ title: "遅れて来る日課", status: "todo", assigneeType: "ai", assigneeId: "claude-code:r18a", recur: "day" }, "human");
  release(first.id);
  updateTask(first.id, { assigneeId: "" }, "system");
  updateTask(first.id, { status: "done" }, "human");
  const second = db.select().from(tasks).where(eq(tasks.recurFrom, first.id)).get()!;
  updateTask(second.id, { status: "todo", assigneeId: "claude-code:r18a" }, "human");
  release(second.id);
  updateTask(second.id, { assigneeId: "" }, "system");
  // 今回は遅れて来て、着手して完了した
  updateTask(second.id, { status: "doing" }, AI1);
  reportAndApprove(second.id, AI1, "やった");
  const third = db.select().from(tasks).where(eq(tasks.recurFrom, second.id)).get()!;
  assert.equal(third.assigneeId, "claude-code:r18a");
});

test("人間が作業中にした人間担当を手伝うAIの作業中の欄に、claim より前の古いメモを添えない", () => {
  const t = createTask({ title: "古いメモ", status: "todo" }, "human");
  addComment(t.id, "古いメモ", "human");
  spreadLogs(t.id);
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, "human");
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.ok(item);
  assert.equal(item?.detail?.humanComment, undefined);
});
