/**
 * #275: #108 の件から直した3つの決まりを固定する
 * 1. 作業中は「いま手を動かしている」だけ。予定日を今日より先へ動かしたら、作業中を解いて Todo に戻す
 * 2. AI画面の「AIが作業中」は、そのAIが占有している時だけ(working)
 * 3. 占有中のタスクにも、ほかのAIはコメントを書ける。占有しているAIへの申し送りになる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { addComment, claimTask, completeTask, createTask, getTask, updateTask, ValidationError } from "../lib/tasks";
import { sessionView } from "../lib/aiView";
import { aiFeedColumn } from "../lib/aiFeed";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const statusLogs = (id: string) =>
  getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "status_change")))
    .all()
    .map((l) => JSON.parse(l.detail ?? "{}"));

test("予定日を今日より先へ動かすと、作業中を解いて Todo に戻し、占有も外す(AI・人間とも)", () => {
  const t = createTask({ title: "R275 延ばす作業", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  const u = updateTask(t.id, { scheduledDate: day(14) }, `ai:${BIZ}`)!;
  assert.equal(u.status, "todo");
  assert.equal(u.claimedBy, null);
  assert.equal(u.scheduledDate, day(14));
  assert.deepEqual(statusLogs(t.id).at(-1), { from: "doing", to: "todo", reason: "defer" });

  const h = createTask({ title: "R275 人間が延ばす", status: "doing" }, "human");
  assert.equal(updateTask(h.id, { scheduledDate: day(3) }, "human")?.status, "todo");
});

test("予定日を今日以前にする・作業中を明示する・Todo の予定日を動かす時は、状態を変えない", () => {
  const a = createTask({ title: "R275 今日へ", status: "doing" }, "human");
  assert.equal(updateTask(a.id, { scheduledDate: day(0) }, "human")?.status, "doing");
  const b = createTask({ title: "R275 先に始める", status: "todo", scheduledDate: day(5) }, "human");
  assert.equal(updateTask(b.id, { status: "doing", scheduledDate: day(7) }, "human")?.status, "doing");
  const c = createTask({ title: "R275 Todo を延ばす", status: "todo" }, "human");
  assert.equal(updateTask(c.id, { scheduledDate: day(7) }, "human")?.status, "todo");
});

test("AI画面: 「AIが作業中」(working)は占有している時だけ。人間が作業中にしただけでは受け取りにも数えない", () => {
  const held = createTask({ title: "R275 占有して作業", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  claimTask(held.id, `ai:${BIZ}`);
  updateTask(held.id, { status: "doing" }, `ai:${BIZ}`);
  addComment(held.id, "進めています", "human");
  const col = () => aiFeedColumn(BIZ, "事業AI").threads;
  const h = col().find((x) => x.task.id === held.id)!;
  assert.equal(h.working, true);

  const humanDoing = createTask({ title: "R275 人間が作業中にした", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  updateTask(humanDoing.id, { status: "doing" }, "human");
  const d = col().find((x) => x.task.id === humanDoing.id)!;
  assert.equal(d.working, false);
  assert.equal(d.started, false, "AIが何もしていなければ受け取り待ち");

  addComment(humanDoing.id, "受け取りました", `ai:${BIZ}`);
  const r = col().find((x) => x.task.id === humanDoing.id)!;
  assert.equal(r.working, false);
  assert.equal(r.started, true, "AIが返した後は受け取り済み");
});

test("占有中のタスクにも、ほかのAIはコメントを書ける。占有しているAIの着手中の欄に申し送りとして届く", () => {
  const t = createTask({ title: "R275 占有中への手がかり", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  claimTask(t.id, `ai:${DEV}`);
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  addComment(t.id, "どうなってる？", "human");
  assert.equal(addComment(t.id, "#108 は事業AIが作業中のまま置いていた", `ai:${BIZ}`), true);

  const ip = sessionView(`ai:${DEV}`).buckets.inProgress.find((v) => v.id === t.id)!;
  assert.deepEqual(
    (ip.detail?.otherAiComments as { from: string; text: string }[]).map((c) => [c.from, c.text]),
    [[`ai:${BIZ}`, "#108 は事業AIが作業中のまま置いていた"]]
  );
  // 申し送りは人間への返事に数えない(人間の指示は、占有しているAIに届いたまま)
  assert.equal(ip.detail?.humanComment, "どうなってる？");

  // 状態や欄は、今までどおり変えられない。完了もできない
  assert.throws(() => updateTask(t.id, { priority: 1 }, `ai:${BIZ}`), ValidationError);
  assert.throws(() => completeTask(t.id, "代わりに終えた", `ai:${BIZ}`), ValidationError);
  assert.equal(getTask(t.id)?.claimedBy, `ai:${DEV}`, "申し送りで占有は動かない");
});
