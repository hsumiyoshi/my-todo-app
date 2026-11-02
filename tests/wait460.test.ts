/**
 * #460: あなたの番のうち、手続きを待つ物を「待っている」にたたむ。
 * 待つ手続きを人間のタスクにして前提でつなぎ、手続きが終わるか AI が書くと、あなたの番に戻す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { and, eq, like } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { addComment, completeTask, createTask, getTask, updateTask, ValidationError } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { prerequisitesOf } from "../lib/deps";
import { aiFeedColumn } from "../lib/aiFeed";
import { stopWaiting, waitOn, yourTurnCounts } from "../lib/waitOn";
import { POST as waitRoute } from "../app/api/tasks/[id]/wait/route";

const ME = "claude-code:w460";
const AI = `ai:${ME}`;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const phaseOf = (id: string) => aiFeedColumn(ME, "待ちのAI").threads.find((t) => t.task.id === id);

/** AIが報告した、人間が選ぶ前の項目(あなたの番) */
function reported(title: string) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "書類の要否を調べた。事前審査の結果が出たら続ける", AI);
  return t;
}

test("待ちにする: 手続きを自分のタスクとして作り、前提でつなぎ、「待っている」にたたむ。あなたの番の数から外す", () => {
  const t = reported("W460 ローンの書類をそろえる");
  const before = yourTurnCounts();
  assert.equal(phaseOf(t.id)?.phase, "review");
  const res = waitOn(t.id, { title: "  事前審査の結果を見る  ", scheduledDate: day(10), dueDate: day(14) }, "human")!;
  assert.equal(res.created, true);
  const p = res.procedure;
  assert.equal(p.title, "事前審査の結果を見る");
  assert.equal(p.assigneeType, "human");
  assert.equal(p.status, "todo");
  assert.equal(p.scheduledDate, day(10), "予定日の日のホライズンに自分の予定として出る");
  assert.equal(p.dueDate, day(14));
  assert.deepEqual(prerequisitesOf(t.id).map((x) => x.id), [p.id]);
  const th = phaseOf(t.id)!;
  assert.equal(th.phase, "waiting");
  assert.equal(th.heldPhase, "review", "元の番(報告)を残す");
  assert.deepEqual(th.waitingOn, [p.seq]);
  const after = yourTurnCounts();
  assert.equal(after.review, before.review - 1);
  assert.equal(after.waiting, before.waiting + 1);
  assert.equal(getTask(t.id)?.status, "doing", "報告待ちのまま(選ぶのは手続きの後)");
});

test("待っている物は、手続きを完了(か Archive)にするとあなたの番に戻る", () => {
  const t = reported("W460 完了で戻る");
  const { procedure } = waitOn(t.id, { title: "役所で住民票を取る" }, "human")!;
  assert.equal(phaseOf(t.id)?.phase, "waiting");
  updateTask(procedure.id, { status: "done" }, "human");
  assert.equal(phaseOf(t.id)?.phase, "review");
  const u = reported("W460 Archive で戻る");
  const w = waitOn(u.id, { title: "相手の返事を待つ" }, "human")!;
  updateTask(w.procedure.id, { status: "archived" }, "human");
  assert.equal(phaseOf(u.id)?.phase, "review");
});

test("待っている間に AI が書いたら、あなたの番に戻す(書いた中身を見落とさない)", () => {
  const t = reported("W460 AIが書く");
  waitOn(t.id, { title: "銀行の連絡を待つ" }, "human");
  assert.equal(phaseOf(t.id)?.phase, "waiting");
  // 待ち始めた時刻より後の発言にする
  const later = new Date(Date.now() + 1000).toISOString();
  addComment(t.id, "補足: 銀行の担当者から別の書類も要ると連絡がありました", AI);
  getDb()
    .update(activityLog)
    .set({ createdAt: later })
    .where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "comment"), like(activityLog.detail, "%補足:%")))
    .run();
  assert.equal(phaseOf(t.id)?.phase, "review");
});

test("質問も待ちにできる。未回答の質問の数から外し、手続きが終わると戻る", () => {
  const t = createTask({ title: "W460 質問を待ちにする", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  askQuestion(t.id, "審査は通りましたか?", ["通った", "まだ"], AI);
  const before = yourTurnCounts();
  const { procedure } = waitOn(t.id, { title: "審査の結果を受け取る" }, "human")!;
  const th = phaseOf(t.id)!;
  assert.equal(th.phase, "waiting");
  assert.equal(th.heldPhase, "ask");
  assert.equal(yourTurnCounts().questions, before.questions - 1);
  updateTask(procedure.id, { status: "done" }, "human");
  assert.equal(phaseOf(t.id)?.phase, "ask");
});

test("既にあるタスクを番号で待てる。終わったタスク・自分自身・AIからは断る", () => {
  const t = reported("W460 番号で待つ");
  const other = createTask({ title: "W460 既にある手続き", status: "todo" }, "human");
  const res = waitOn(t.id, { ref: `#${other.seq}` }, "human")!;
  assert.equal(res.created, false);
  assert.equal(res.procedure.id, other.id);
  assert.equal(phaseOf(t.id)?.phase, "waiting");
  const closed = createTask({ title: "W460 終わった手続き", status: "todo" }, "human");
  updateTask(closed.id, { status: "done" }, "human");
  throwsWith(() => waitOn(t.id, { ref: `#${closed.seq}` }, "human"), /終わっている/);
  throwsWith(() => waitOn(t.id, { ref: `#${t.seq}` }, "human"), /自分自身/);
  throwsWith(() => waitOn(t.id, { title: "x" }, AI), /人間だけ/);
  throwsWith(() => waitOn(t.id, { title: "  " }, "human"), /何を待つか/);
  throwsWith(() => waitOn(t.id, { title: "x", scheduledDate: "11/15" }, "human"), /YYYY-MM-DD/);
});

test("待つのをやめると、終わっていない前提を外してあなたの番に戻す", () => {
  const t = reported("W460 やめる");
  const { procedure } = waitOn(t.id, { title: "電話を待つ" }, "human")!;
  stopWaiting(t.id, "human");
  assert.equal(phaseOf(t.id)?.phase, "review");
  assert.deepEqual(prerequisitesOf(t.id), []);
  assert.ok(getTask(procedure.id), "手続きのタスクは消さない(自分の予定として残る)");
  throwsWith(() => stopWaiting(t.id, "human"), /待っている物がありません/);
  // 終わった前提は記録として残し、終わっていない前提だけを外す
  const u = reported("W460 終わった前提を残す");
  const done = waitOn(u.id, { title: "先に済んだ手続き" }, "human")!.procedure;
  updateTask(done.id, { status: "done" }, "human");
  waitOn(u.id, { title: "まだの手続き" }, "human");
  stopWaiting(u.id, "human");
  assert.deepEqual(prerequisitesOf(u.id).map((x) => x.id), [done.id]);
});

test("窓口: 待ちにするのは人間だけ(AIの鍵は 403)", async () => {
  process.env.API_TOKEN = "w460-token";
  const t = reported("W460 窓口");
  const req = (headers: Record<string, string>) =>
    new NextRequest(`http://localhost/api/tasks/${t.id}/wait`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ title: "審査を待つ" }),
    });
  const ai = await waitRoute(req({ authorization: "Bearer w460-token", "x-actor-id": ME }), { params: Promise.resolve({ id: t.id }) });
  assert.equal(ai.status, 403);
  assert.deepEqual(prerequisitesOf(t.id), []);
});
