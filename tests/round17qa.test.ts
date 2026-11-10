/**
 * 17回目のQAが考えた壊し方(scratchpad/r17/r17mutants.mjs)のうち、既存テストを素通りした物を塞ぐテスト。
 * 16回目に足した判定(回答で Archive・引き取り・差し戻しの欄に添える指摘・発言の区切り・名指しの記録)を固定する
 */
import "./setup";
import { reportAndApprove } from "./reports";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment,
  claimTask,
  completeTask,
  createTask,
  getTask,
  listRejectedOpen,
  revertStatus,
  reviewTask,
  silentHumanTurn,
  updateTask,
  releaseStaleAssignments,
} from "../lib/tasks";
import { answerQuestion, askQuestion, isArchiveAnswer } from "../lib/questions";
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

test("R17-M1 先頭が空行でも「Archive する」で片付ける(トリムしてから先頭の行を見る)", () => {
  assert.equal(isArchiveAnswer("\n\nArchive する\n理由"), true);
  const t = createTask({ title: "空行つき", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "\nArchive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
});

test("R17-M31/M32 小文字・全角空白の「Archive する」でも片付ける", () => {
  assert.equal(isArchiveAnswer("archive する"), true);
  assert.equal(isArchiveAnswer("Archive\u3000する"), true);
  assert.equal(isArchiveAnswer("ARCHIVE\u3000する\n理由"), true);
});

test("R17-M4 「Archive する」の回答は、Archive 済みのタスクを応答に返す(画面が片付いたと知らせて閉じる)", () => {
  const t = createTask({ title: "応答で片付きを知る", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  const r = answerQuestion(q.id, "Archive する", "human");
  assert.equal(r.task?.status, "archived");
});

// --- 人間担当の差し戻しの引き取り

test("R17-M10 差し戻しより前に人間が動かした記録では「引き取った」と数えない(完了したAIに差し戻しが届く)", () => {
  const t = createTask({ title: "人間が作業中にしてから手伝わせた", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "足りない", "human");
  assert.ok(listRejectedOpen().some((r) => r.task.id === t.id), "差し戻しが消えた");
  assert.equal(bucketOf(AI1, t.id)?.bucket, "rejected");
});

test("R17-M33 差し戻しの後に完了したAI自身が動かしても「人間が引き取った」とは数えない", () => {
  const t = createTask({ title: "人間担当をAIがやり直す", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "足りない", "human");
  updateTask(t.id, { status: "doing" }, AI1); // やり直しに着手
  updateTask(t.id, { status: "todo" }, AI1); // いったん手を離す
  assert.equal(bucketOf(AI1, t.id)?.bucket, "rejected", "AI自身の移動で差し戻しが消えた");
});

// --- 名指しの日課の記録

const releaseLog = (id: string, name: string) =>
  getDb()
    .insert(activityLog)
    .values({ taskId: id, actor: "system", action: "release", detail: JSON.stringify({ releasedAssignee: name }), createdAt: new Date().toISOString() })
    .run();
const notesOf = (id: string) =>
  getDb()
    .select()
    .from(activityLog)
    .where(eq(activityLog.taskId, id))
    .all()
    .filter((l) => l.action === "comment")
    .map((l) => String(JSON.parse(l.detail ?? "{}").text ?? ""));

test("R17-M14 名指しを引き継いだ次回分には「名指しを外した」と記録しない", () => {
  const first = createTask({ title: "遅れて来た日課", status: "todo", assigneeType: "ai", assigneeId: "claude-code:alpha", recur: "day" }, "human");
  releaseLog(first.id, "claude-code:alpha");
  updateTask(first.id, { assigneeId: "" }, "system");
  updateTask(first.id, { status: "doing" }, AI1);
  reportAndApprove(first.id, AI1, "遅れたがやった");
  const second = getDb().select().from(tasks).where(eq(tasks.recurFrom, first.id)).get()!;
  assert.equal(second.assigneeId, "claude-code:alpha");
  assert.ok(!notesOf(second.id).some((t) => t.includes("名指しを外して")), `引き継いだのに外したと記録した: ${notesOf(second.id).join(" / ")}`);
});

test("R17-M15 前の回に名指しが遅れて来ていたら、戻しの記録は「次回分も同じ名指しで作る」と書く", () => {
  const first = createTask({ title: "一度遅れた日課", status: "todo", assigneeType: "ai", assigneeId: "claude-code:alpha", recur: "day" }, "human");
  releaseLog(first.id, "claude-code:alpha");
  updateTask(first.id, { assigneeId: "" }, "system");
  updateTask(first.id, { status: "doing" }, AI1);
  reportAndApprove(first.id, AI1, "遅れたがやった");
  const second = getDb().select().from(tasks).where(eq(tasks.recurFrom, first.id)).get()!;
  // 2回目は今日の分として Todo に出し、24時間以上触られていない状態にする
  updateTask(second.id, { status: "todo" }, "human");
  // 予定日はおととい(今日だと、24時間は予定日の0時から数えるので戻らない)
  const ago = new Date(Date.now() - 50 * 3600_000).toISOString();
  const twoDaysAgo = new Date(Date.now() - 48 * 3600_000).toLocaleDateString("sv-SE");
  getDb().update(tasks).set({ scheduledDate: twoDaysAgo, updatedAt: ago, createdAt: ago }).where(eq(tasks.id, second.id)).run();
  releaseStaleAssignments();
  const note = notesOf(second.id).find((t) => t.startsWith("🔓"));
  assert.ok(note, "戻しの記録が無い");
  assert.ok(note!.includes("次回分も同じ名指しで作り"), `前の回は遅れて来たのに: ${note}`);
  assert.ok(!note!.includes("前の回も来なかった"), note);
});

test("R17-M35 別のAIが代わりに完了しても、名指しのAIが「来た」とは数えない(2回続けば名指しを外す)", () => {
  const first = createTask({ title: "来ない名指しの日課", status: "todo", assigneeType: "ai", assigneeId: "claude-code:alpha", recur: "day" }, "human");
  releaseLog(first.id, "claude-code:alpha");
  updateTask(first.id, { assigneeId: "" }, "system");
  updateTask(first.id, { status: "doing" }, AI2);
  reportAndApprove(first.id, AI2, "代わりにやった");
  const second = getDb().select().from(tasks).where(eq(tasks.recurFrom, first.id)).get()!;
  assert.equal(second.assigneeId, "claude-code:alpha", "1回目の戻しでは名指しを引き継ぐ");
  updateTask(second.id, { status: "todo" }, "human");
  releaseLog(second.id, "claude-code:alpha");
  updateTask(second.id, { assigneeId: "" }, "system");
  updateTask(second.id, { status: "doing" }, AI2);
  reportAndApprove(second.id, AI2, "また代わりにやった");
  const third = getDb().select().from(tasks).where(eq(tasks.recurFrom, second.id)).get()!;
  assert.equal(third.assigneeId, null, "2回続けて来なかったのに名指しが残った");
  assert.ok(notesOf(third.id).some((x) => x.includes("2回続けて来なかった")), notesOf(third.id).join(" / "));
});

// --- 黙って動かした印

test("R17-M17 差し戻しで Todo へ戻した移動には「完了を取り消した」印を付けない", () => {
  const t = createTask({ title: "差し戻された委任", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "足りない", "human");
  assert.equal(silentHumanTurn(t.id).completionReverted, undefined);
  // 本当に取り消した時だけ付く
  updateTask(t.id, { status: "doing" }, AI1);
  reportAndApprove(t.id, AI1, "直した");
  // 完了を手で開き直す(取り消しのトーストは報告待ちへ戻すので、状態を選んで戻す。#459)
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(silentHumanTurn(t.id).completionReverted, true);
});

test("R17-M17 完了と取り消しが同じミリ秒でも、取り消した印を付ける(CI で落ちた)", () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2031-01-01T00:00:00.000Z") });
  try {
    const t = createTask({ title: "同じ時刻の取り消し", status: "todo", assigneeType: "ai" }, "human");
    updateTask(t.id, { status: "doing" }, AI1);
    reportAndApprove(t.id, AI1, "やった");
    updateTask(t.id, { status: "todo" }, "human");
    assert.equal(silentHumanTurn(t.id).completionReverted, true);
  } finally {
    mock.timers.reset();
  }
});
