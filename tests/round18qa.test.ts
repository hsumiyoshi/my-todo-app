/**
 * 18回目のQAが考えた壊し方(scratchpad/r18/r18mutants.mjs)のうち、既存テストを素通りした物を塞ぐテスト。
 * 17回目に足した判定(回答で Archive・返していない指示・取り下げの占有・名指しの「来た」・日課の指摘の引き継ぎ)を固定する
 */
import "./setup";
import { reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment,
  addNote,
  claimTask,
  completeTask,
  createTask,
  getTask,
  humanThreadByTask,
  revertStatus,
  reviewTask,
  silentHumanTurn,
  updateTask,
} from "../lib/tasks";
import { answerQuestion, askQuestion, isArchiveAnswer } from "../lib/questions";
import { claimActive } from "../lib/transitions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
/** 同じミリ秒の記録の並びを、書いた順に1秒ずつずらす */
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

// --- 回答で Archive する経路

test("R18-M1/M22 重ねた質問の1問目に「Archive する」と答えたら、取り下げた質問の数をすべて返す", () => {
  const t = createTask({ title: "3問の片付け", status: "todo", assigneeType: "ai" }, "human");
  const q1 = askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "続けるなら形式は?", undefined, AI1);
  askQuestion(t.id, "続けるなら期限は?", undefined, AI1);
  const r = answerQuestion(q1.id, "Archive する", "human");
  assert.equal(r.task?.status, "archived");
  assert.equal(r.withdrawnOthers, 2);
});

test("R18-M5 片付けで一緒に取り下げた質問は、戻しても「答えずに取り下げた質問」に数えない", () => {
  const t = createTask({ title: "片付けの取り下げ", status: "todo", assigneeType: "ai" }, "human");
  const q1 = askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "続けるなら?", undefined, AI1);
  answerQuestion(q1.id, "Archive する", "human");
  revertStatus(t.id, "human", "archived");
  assert.equal(silentHumanTurn(t.id).withdrawnQuestion, undefined);
});

test("R18-M6/M7 末尾のピリオド・「アーカイブ」だけの回答も「Archive する」と同じ語として扱う", () => {
  for (const a of ["Archive する.", "archive.", "アーカイブ", "アーカイブ。"]) assert.ok(isArchiveAnswer(a), a);
});

test("R18-M8 片付けを取り消した後に新しい質問へ答えたら、その回答は回答済みに届く", () => {
  const t = createTask({ title: "片付けの後の新しい回答", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1).id, "Archive する", "human");
  revertStatus(t.id, "human", "archived");
  answerQuestion(askQuestion(t.id, "では何を続けますか?", undefined, AI1).id, "CSV の出力を続けて", "human");
  spreadLogs(t.id);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "answered", JSON.stringify(it));
});

test("R18-M9 普通の回答の後に人間が手で Archive して戻しても「片付けの取り消し」の印は付けない", () => {
  const t = createTask({ title: "手の片付け", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "形式は?", undefined, AI1).id, "CSV", "human");
  updateTask(t.id, { status: "archived" }, "human");
  revertStatus(t.id, "human", "archived");
  assert.equal(silentHumanTurn(t.id).archiveReverted, undefined);
});

// --- 差し戻しの欄の「返していない指示」

test("R18-M10 AIが返した指示は、差し戻しの欄の返していない指示に入れない", () => {
  const t = createTask({ title: "返した指示", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "ログも確認して", "human");
  addComment(t.id, "ログも確認しました", AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "列名が違う", "human");
  spreadLogs(t.id);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "rejected");
  assert.equal(it?.detail.unansweredInstructions, undefined);
});

test("R18-M11 AIが自分の質問を取り下げた記録は返事と数えない(その前の指示を落とさない)", () => {
  const t = createTask({ title: "取り下げの前の指示", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "テストも足して", "human");
  askQuestion(t.id, "形式は?", undefined, AI1);
  updateTask(t.id, { status: "doing" }, AI1); // 自分の質問を取り下げて続ける
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "足りない", "human");
  spreadLogs(t.id);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "rejected");
  assert.deepEqual(it?.detail.unansweredInstructions, ["テストも足して"]);
});

// --- 回答済みの欄の印

test("R18-M13 重ねた質問の片方に答えた後、人間が残りを手で取り下げたら、回答と一緒に取り下げの印を届ける", () => {
  const t = createTask({ title: "片方だけ答えた", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const q1 = askQuestion(t.id, "形式は?", undefined, AI1);
  askQuestion(t.id, "期限は?", undefined, AI1);
  answerQuestion(q1.id, "CSV", "human");
  updateTask(t.id, { status: "todo" }, "human");
  spreadLogs(t.id);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "answered", JSON.stringify(it));
  assert.equal(it?.detail.withdrawnQuestion, "期限は?");
});

// --- 名指しの「来た」

const releaseLog = (id: string, name: string) =>
  getDb()
    .insert(activityLog)
    .values({ taskId: id, actor: "system", action: "release", detail: JSON.stringify({ releasedAssignee: name }), createdAt: new Date().toISOString() })
    .run();
const nextOf = (id: string) => getDb().select().from(tasks).where(eq(tasks.recurFrom, id)).get()!;

test("R18-M14 名指しのAIが質問して取り下げただけ(Todo へ戻しただけ)の回は「来た」に数えない", () => {
  const first = createTask({ title: "質問だけの日課", status: "todo", assigneeType: "ai", assigneeId: "claude-code:alpha", recur: "day" }, "human");
  releaseLog(first.id, "claude-code:alpha");
  updateTask(first.id, { assigneeId: "" }, "system");
  askQuestion(first.id, "今日もやる?", undefined, AI1);
  updateTask(first.id, { status: "todo" }, AI1); // 取り下げ(waiting → todo)
  updateTask(first.id, { status: "done" }, "human");
  const second = nextOf(first.id);
  assert.equal(second.assigneeId, "claude-code:alpha", "1回目の戻しでは名指しを引き継ぐ");
  updateTask(second.id, { status: "todo" }, "human");
  releaseLog(second.id, "claude-code:alpha");
  updateTask(second.id, { assigneeId: "" }, "system");
  updateTask(second.id, { status: "done" }, "human");
  assert.equal(nextOf(second.id).assigneeId, null, "2回続けて着手しなかったのに名指しが残った");
});

test("R18-M15 名指しのAIが作業中にした回は、完了を人間がしても「来た」に数える", () => {
  const first = createTask({ title: "作業中まで来た日課", status: "todo", assigneeType: "ai", assigneeId: "claude-code:alpha", recur: "day" }, "human");
  releaseLog(first.id, "claude-code:alpha");
  updateTask(first.id, { assigneeId: "" }, "system");
  updateTask(first.id, { status: "doing" }, AI1);
  updateTask(first.id, { status: "done" }, "human");
  const second = nextOf(first.id);
  updateTask(second.id, { status: "todo" }, "human");
  releaseLog(second.id, "claude-code:alpha");
  updateTask(second.id, { assigneeId: "" }, "system");
  updateTask(second.id, { status: "done" }, "human");
  assert.equal(nextOf(second.id).assigneeId, "claude-code:alpha", "前の回は来ていたのに、2回続けて来なかったと数えた");
});

// --- 取り下げで戻す占有・Todo の手放し

test("R18-M16 claim せずに人間の Todo へ質問したAIが取り下げても、占有は付けない", () => {
  const t = createTask({ title: "占有なしの手伝い", status: "todo" }, "human");
  askQuestion(t.id, "?", undefined, AI1);
  const after = updateTask(t.id, { status: "todo" }, AI1)!;
  assert.equal(after.status, "todo");
  assert.equal(after.claimedBy, null);
});

test("R18-M17 取り下げで戻した人間の Todo の占有は、有効な占有として効く(他のセッションを止める)", () => {
  const t = createTask({ title: "戻した占有の時刻", status: "todo" }, "human");
  claimTask(t.id, AI1);
  askQuestion(t.id, "?", undefined, AI1);
  const after = updateTask(t.id, { status: "todo" }, AI1)!;
  assert.ok(after.claimedAt, "占有の時刻が無い");
  assert.ok(claimActive(after), "戻した占有が効いていない");
  assert.equal(claimTask(t.id, AI2).ok, false);
});

test("R18-M21 人間の Todo を claim したAIも、status=todo で占有を外せる", () => {
  const t = createTask({ title: "人間の Todo の手放し", status: "todo" }, "human");
  claimTask(t.id, AI1);
  assert.equal(updateTask(t.id, { status: "todo" }, AI1)?.claimedBy, null);
});

// --- 日課の差し戻しで引き継ぐ指摘

test("R18-M18/M19 日課の差し戻しで引き継ぐ指摘は、人間の会話のコメントだけ(定型の記録・AIの返事は入れない)", () => {
  const t = createTask({ title: "引き継ぐ指摘の範囲", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  reportWithOpenNext(t.id, AI1, "やった");
  addNote(t.id, "📅 予定に合わせて締切を変更", "human");
  addComment(t.id, "ログの添付が無い", "human");
  addComment(t.id, "AIの返事: 添付します", AI1);
  spreadLogs(t.id);
  reviewTask(t.id, "reject", "コメント参照", "human");
  const next = nextOf(t.id);
  const reason = String(bucketOf(AI1, next.id)?.detail.reason ?? "");
  assert.match(reason, /ログの添付が無い/);
  assert.ok(!reason.includes("📅"), reason);
  assert.ok(!reason.includes("AIの返事"), reason);
});

// --- 発言の区切り

test("R18-M20 他のセッションの claim だけでは、それより前の人間の発言を区切らない", () => {
  const t = createTask({ title: "claim は区切りでない", status: "todo", assigneeType: "ai" }, "human");
  addComment(t.id, "1つめの指示", "human");
  claimTask(t.id, AI2);
  addComment(t.id, "2つめの指示", "human");
  spreadLogs(t.id);
  const thread = humanThreadByTask().threads.get(t.id) ?? [];
  assert.deepEqual(thread.map((c) => c.text), ["1つめの指示", "2つめの指示"]);
});
