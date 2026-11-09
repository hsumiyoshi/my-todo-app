/**
 * 29回目のレビューで直した高の指摘。
 * - 報告待ち(#459)を状態の選択で開いた置き場へ動かすと、報告が黙って消えた(達人)
 * - 待っている(#460)の質問に答える・報告で選ぶと、待ちで足した前提が残り、AIが手を止めた(達人)
 * - 曜日指定・第N◯曜日の繰り返しで、予定日が型の曜日に無いと次の回がずれた(達人)
 * - set_dependencies で1件足すつもりの呼び出しが、人間の付けた前提を黙って外した(QA)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { onCalendarDay } from "../lib/recur";
import {
  completeTask,
  createTask,
  getTask,
  isReportPending,
  listTasks,
  projectRecurrences,
  reviewTask,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { prerequisitesOf, setPrerequisites } from "../lib/deps";
import { waitOn } from "../lib/waitOn";
import { PUT as depsRoute } from "../app/api/tasks/[id]/deps/route";

const ME = "claude-code:r29";
const AI = `ai:${ME}`;
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

/** AIが報告した、人間が選ぶ前の項目 */
function reported(title: string) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "調べた。結果を報告する", AI);
  return t;
}

test("報告待ち: 状態の選択で Inbox・Backlog・Todo・他者待ちへは動かせず、報告の4択へ案内する。報告の印は残る", () => {
  const t = reported("R29 報告待ちを状態で動かす");
  for (const patch of [{ status: "todo" }, { status: "backlog" }, { status: "inbox" }, { status: "todo", waitingFor: "銀行" }] as const) {
    throwsWith(() => updateTask(t.id, patch, "human"), /報告で「完了にする・続けて依頼する・自分で続ける・取り下げる」/);
  }
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.ok(isReportPending({ status: after.status, reportedAt: after.reportedAt }), "報告の印は残る");
  // 見積りなど、状態以外は今どおり直せる
  assert.equal(updateTask(t.id, { estimateMin: 30 }, "human")?.estimateMin, 30);
  // 報告の4択は今どおり通る(続けて依頼する = 差し戻し)
  const rejected = reviewTask(t.id, "reject", "表も付けて", "human")!;
  assert.equal(rejected.status, "todo");
  assert.equal(rejected.reportedAt, null);
});

test("報告待ち: 完了・Archive への移動は「完了にする」「取り下げる」と同じく通る", () => {
  const a = reported("R29 報告待ちを完了へ");
  assert.equal(updateTask(a.id, { status: "done" }, "human")?.status, "done");
  const b = reported("R29 報告待ちを Archive へ");
  assert.equal(updateTask(b.id, { status: "archived" }, "human")?.status, "archived");
});

test("待っている: 質問に答えると、待ちで足した前提だけを外す。手続きのタスクと、依存図で付けた前提は残る", () => {
  const t = createTask({ title: "R29 質問を待ちにする", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  const q = askQuestion(t.id, "どの幅にしますか", ["24px", "28px"], AI);
  const other = createTask({ title: "R29 先に終わる別の作業", status: "todo" }, "human");
  setPrerequisites(t.id, [other.id], "human");
  const { procedure } = waitOn(t.id, { title: "デザイナーの意見を聞く" }, "human")!;
  assert.deepEqual(prerequisitesOf(t.id).map((p) => p.id).sort(), [other.id, procedure.id].sort());
  answerQuestion(q.id, "28px", "human");
  assert.deepEqual(prerequisitesOf(t.id).map((p) => p.id), [other.id], "待ちで足した前提だけが外れる");
  assert.equal(getTask(procedure.id)?.status, "todo", "手続きのタスクは残る");
});

test("待っている: 報告で「続けて依頼する」「自分で続ける」を選ぶと、待ちで足した前提を外す", () => {
  const a = reported("R29 報告を待ちにして続けて依頼する");
  const wa = waitOn(a.id, { title: "見積りが届くのを待つ" }, "human")!;
  reviewTask(a.id, "reject", "見積りの額で進めて", "human");
  assert.deepEqual(prerequisitesOf(a.id), [], "AIは前提待ちで止まらない");
  assert.equal(getTask(wa.procedure.id)?.status, "todo");
  const b = reported("R29 報告を待ちにして自分で続ける");
  waitOn(b.id, { title: "窓口に電話する" }, "human");
  reviewTask(b.id, "takeover", undefined, "human");
  assert.deepEqual(prerequisitesOf(b.id), []);
});

test("待っている: 終わった手続きの前提は、記録として残す", () => {
  const t = reported("R29 終わった手続き");
  const { procedure } = waitOn(t.id, { title: "書類を出す" }, "human")!;
  updateTask(procedure.id, { status: "done" }, "human");
  reviewTask(t.id, "reject", "続けて", "human");
  assert.deepEqual(prerequisitesOf(t.id).map((p) => p.id), [procedure.id]);
});

const nextOf = (title: string, from: string) => listTasks({}).find((x) => x.title === title && x.recurFrom === from);

test("繰り返し: 第N◯曜日で、予定日が型の曜日に無い回(予定 金・締切 第2火曜)は、締切で次の回を決める", () => {
  // 2099-11-10 は第2火曜。前の金曜 11/06 に準備する
  assert.equal(onCalendarDay("2099-11-10", "nth:22"), true);
  assert.equal(onCalendarDay("2099-11-06", "nth:22"), false);
  const t = createTask({ title: "R29 第2火曜の会議", status: "todo", recur: "nth:22", scheduledDate: "2099-11-06", dueDate: "2099-11-10" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf("R29 第2火曜の会議", t.id);
  // 12月の第2火曜は 12/08。準備はその4日前の金曜
  assert.deepEqual([next?.scheduledDate, next?.dueDate], ["2099-12-04", "2099-12-08"]);
});

test("繰り返し: 毎週月曜で、予定 金・締切 月の回は、次の月曜を締切にして予定日は差を保つ", () => {
  // 2099-11-09 は月曜
  const t = createTask({ title: "R29 毎週月曜", status: "todo", recur: "dow:1", scheduledDate: "2099-11-06", dueDate: "2099-11-09" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf("R29 毎週月曜", t.id);
  assert.deepEqual([next?.scheduledDate, next?.dueDate], ["2099-11-13", "2099-11-16"]);
});

test("繰り返し: 予定日が型の曜日にある回は、今どおり予定日で決める(予定 月・締切 水)", () => {
  const t = createTask({ title: "R29 月曜に始める", status: "todo", recur: "dow:1", scheduledDate: "2099-11-09", dueDate: "2099-11-11" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf("R29 月曜に始める", t.id);
  assert.deepEqual([next?.scheduledDate, next?.dueDate], ["2099-11-16", "2099-11-18"]);
});

test("繰り返し: 予定日も締切も型の曜日にある回(月・金で、予定 月・締切 金)は、今どおり予定日で決める", () => {
  const t = createTask({ title: "R29 月金の両方", status: "todo", recur: "dow:15", scheduledDate: "2099-11-02", dueDate: "2099-11-06" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf("R29 月金の両方", t.id);
  assert.deepEqual([next?.scheduledDate, next?.dueDate], ["2099-11-06", "2099-11-10"]);
});

test("繰り返し: 予定日も締切も型の曜日に無い回(毎週月曜で、予定 金・締切 土)は、今どおり予定日で決める", () => {
  const t = createTask({ title: "R29 どちらも外れ", status: "todo", recur: "dow:1", scheduledDate: "2099-11-06", dueDate: "2099-11-07" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf("R29 どちらも外れ", t.id);
  assert.deepEqual([next?.scheduledDate, next?.dueDate], ["2099-11-09", "2099-11-10"]);
});

test("繰り返し: タイムラインの先の回も、締切で数えて予定日を前に置く", () => {
  createTask({ title: "R29 先の回の第2火曜", status: "todo", recur: "nth:22", scheduledDate: "2099-11-06", dueDate: "2099-11-10" }, "human");
  const p = projectRecurrences("2099-11-07", "2100-01-31", "2026-11-08").find((r) => r.task.title === "R29 先の回の第2火曜");
  // 12/08 と 1/12 が第2火曜。予定日はそれぞれ4日前
  assert.deepEqual(p?.dates, ["2099-12-04", "2100-01-08"]);
});

test("前提: AIの呼び出しで前提が減る時は断る。今の前提ごと渡せば足せる。replaceAll なら外せる", () => {
  const human = createTask({ title: "R29 人間が付けた前提", status: "todo" }, "human");
  const added = createTask({ title: "R29 AIが足す前提", status: "todo" }, "human");
  const t = createTask({ title: "R29 後続", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  setPrerequisites(t.id, [human.id], "human");
  throwsWith(() => setPrerequisites(t.id, [added.id], AI), new RegExp(`前提から #${human.seq} が外れます`));
  assert.deepEqual(prerequisitesOf(t.id).map((p) => p.id), [human.id], "断った時は何も変えない");
  setPrerequisites(t.id, [human.id, added.id], AI);
  assert.deepEqual(prerequisitesOf(t.id).map((p) => p.id).sort(), [human.id, added.id].sort());
  const r = setPrerequisites(t.id, [added.id], AI, { replaceAll: true });
  assert.deepEqual(r.removed.map((p) => p.id), [human.id]);
  // 人間は今どおり、並びに置き換える
  assert.deepEqual(setPrerequisites(t.id, [], "human").removed.map((p) => p.id), [added.id]);
});

test("前提: REST でも、AIが前提を減らすには replaceAll: true が要る", async () => {
  const pre = createTask({ title: "R29 REST の前提", status: "todo" }, "human");
  const t = createTask({ title: "R29 REST の後続", status: "todo" }, "human");
  setPrerequisites(t.id, [pre.id], "human");
  const put = (body: unknown) =>
    depsRoute(
      new NextRequest(`http://localhost/api/tasks/${t.id}/deps`, {
        method: "PUT",
        headers: { authorization: "Bearer r29-deps", "x-actor-id": ME, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: t.id }) }
    );
  const saved = process.env.API_TOKEN;
  process.env.API_TOKEN = "r29-deps";
  try {
    const refused = await put({ dependsOn: [] });
    assert.equal(refused.status, 400);
    assert.deepEqual(prerequisitesOf(t.id).map((p) => p.id), [pre.id]);
    const ok = await put({ dependsOn: [], replaceAll: true });
    assert.equal(ok.status, 200);
    assert.deepEqual(prerequisitesOf(t.id), []);
  } finally {
    if (saved === undefined) delete process.env.API_TOKEN;
    else process.env.API_TOKEN = saved;
  }
});
