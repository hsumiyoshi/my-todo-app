/**
 * #1122 の C: 計画の現在地。人間は「間が開くと状況忘れちゃう」と書いた。
 * 走っている計画ごとに、止まっている段(誰の何を待っているか)と、最後に動いた日を出す(lib/plans.ts・lib/planNow.ts)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { completeTask, createTask } from "../lib/tasks";
import { runningPlans, stuckSteps, waitingOnOf, type PlanStep } from "../lib/plans";
import { IDLE_WARN_DAYS, idleDays, idleLabel } from "../lib/planNow";

test("段が誰の何を待っているか: 報告・質問・ほかの人。済んだ段と、動いている段は止まっていない", () => {
  assert.equal(waitingOnOf({ status: "doing", reportedAt: "2031-01-01T00:00:00Z", waitingFor: null }), "report");
  assert.equal(waitingOnOf({ status: "waiting", reportedAt: null, waitingFor: null }), "question");
  assert.equal(waitingOnOf({ status: "todo", reportedAt: null, waitingFor: "管理会社" }), "other");
  assert.equal(waitingOnOf({ status: "doing", reportedAt: null, waitingFor: null }), null, "作業中は止まっていない");
  assert.equal(waitingOnOf({ status: "todo", reportedAt: null, waitingFor: null }), null);
  assert.equal(waitingOnOf({ status: "done", reportedAt: "2031-01-01T00:00:00Z", waitingFor: "x" }), null, "済んだ段");
});

const step = (n: number, waitingOn: PlanStep["waitingOn"]): PlanStep => ({
  id: `s${n}`,
  seq: n,
  title: `段${n}`,
  step: n,
  status: "todo",
  assigneeType: "human",
  assigneeId: null,
  claimedBy: null,
  dueDate: null,
  scheduledDate: null,
  blocked: false,
  openPrereqs: [],
  waitingOn,
  waitingFor: null,
  reportedAt: null,
  reportedBy: null,
});

test("止まっている段は、あなたの番(報告・質問)を先に、他者待ちを後に。同じ中は段の順", () => {
  const out = stuckSteps([step(1, "other"), step(2, null), step(3, "question"), step(4, "report"), step(5, "other")]);
  assert.deepEqual(
    out.map((s) => s.id),
    ["s3", "s4", "s1", "s5"]
  );
});

test("走っている計画に、止まっている段と、最後に動いた時刻が付く", () => {
  const parent = createTask({ title: "PN 引っ越しの準備", status: "todo" }, "human");
  const a = createTask({ title: "PN 見積りを集める", status: "todo", assigneeType: "ai", parentId: parent.id }, "human");
  const b = createTask({ title: "PN 管理会社に聞く", status: "todo", parentId: parent.id, waitingFor: "管理会社" }, "human");
  const c = createTask({ title: "PN 荷物を減らす", status: "todo", parentId: parent.id }, "human");
  completeTask(a.id, "3社から集めました", "ai:claude-code:pn");
  getDb().run(sql`UPDATE tasks SET updated_at = '2031-02-01T00:00:00.000Z' WHERE id IN (${b.id}, ${c.id}, ${parent.id})`);
  getDb().run(sql`UPDATE tasks SET updated_at = '2031-02-03T05:00:00.000Z' WHERE id = ${a.id}`);
  const plan = runningPlans().find((p) => p.parentId === parent.id);
  assert.ok(plan);
  assert.deepEqual(
    plan.stuck.map((s) => [s.title, s.waitingOn, s.waitingFor]),
    [
      ["PN 見積りを集める", "report", null],
      ["PN 管理会社に聞く", "other", "管理会社"],
    ]
  );
  assert.equal(plan.lastMovedAt, "2031-02-03T05:00:00.000Z", "段のどれかが最後に動いた時刻");
  // 報告待ちの段は、報告した AI と時刻を持つ(#1524。カードに「事業AI が今日報告」と出す)。ほかの段は持たない
  const rep = plan.stuck[0];
  assert.equal(rep.reportedBy, "ai:claude-code:pn");
  assert.ok(rep.reportedAt && !Number.isNaN(Date.parse(rep.reportedAt)), "報告した時刻");
  assert.deepEqual([plan.stuck[1].reportedAt, plan.stuck[1].reportedBy], [null, null], "他者待ちの段は報告の欄を持たない");
  assert.equal(plan.steps.find((s) => s.title === "PN 荷物を減らす")?.waitingOn, null);
});

test("動いていない日数は、日付で数える。7日から目立たせる", () => {
  const now = new Date(2031, 1, 10, 9, 0);
  assert.equal(idleDays(new Date(2031, 1, 10, 0, 5).toISOString(), now), 0);
  assert.equal(idleDays(new Date(2031, 1, 9, 23, 50).toISOString(), now), 1, "昨日の夜は、10分前でも昨日");
  assert.equal(idleDays(new Date(2031, 1, 3, 12, 0).toISOString(), now), 7);
  assert.equal(idleDays(new Date(2031, 1, 12).toISOString(), now), 0, "先の日付は 0");
  assert.equal(idleLabel(0), "今日");
  assert.equal(idleLabel(1), "昨日");
  assert.equal(idleLabel(5), "5日前");
  assert.equal(IDLE_WARN_DAYS, 7);
});
