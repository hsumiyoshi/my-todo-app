/**
 * #878: 少し先の段を、日々の画面に出す。
 * - 走っている計画に「その次」の段を足す(ホームの「走っている計画」で、次と並べる)
 * - 今日の3つの1つごとに「済むと → 次」の段を返す
 * - 計画の次の段で、自分が今すぐ始められる物を、今日の3つの候補に「計画の次の段」として足す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTask, updateTask } from "../lib/tasks";
import { setPrerequisites } from "../lib/deps";
import { afterStep, readyNextSteps, runningPlans, unlocksFor, type PlanStep } from "../lib/plans";
import { PLAN_NEXT_REASON, rankOf, suggest, type ThreeTask } from "../lib/todayThree";
import { threeOverview } from "../lib/three/overview";
import { decideDay } from "../lib/three/store";

const tick = () => {
  const end = Date.now() + 3;
  while (Date.now() < end);
};
const mk = (title: string, extra: Record<string, unknown> = {}) => {
  tick();
  return createTask({ title, status: "todo", ...extra }, "human");
};
const find = (pred: (p: ReturnType<typeof runningPlans>[number]) => boolean) => runningPlans().find(pred)!;

test("親子の計画: その次は、作った順で次の段の後の、済んでいない段", () => {
  const p = mk("N878 親子");
  const [a, b, c] = ["段a", "段b", "段c"].map((t) => mk(t, { parentId: p.id }));
  let plan = find((x) => x.key === p.id);
  assert.deepEqual([plan.next?.id, plan.after?.id], [a.id, b.id]);
  // 途中の段の「済むと → 次」は、その段より後の段(前の段には戻らない)
  assert.equal(afterStep(plan, b.id)?.id, c.id);
  updateTask(b.id, { status: "done" }, "human");
  plan = find((x) => x.key === p.id);
  assert.deepEqual([plan.next?.id, plan.after?.id], [a.id, c.id], "済んだ段は飛ばす");
  updateTask(a.id, { status: "done" }, "human");
  plan = find((x) => x.key === p.id);
  assert.deepEqual([plan.next?.id, plan.after], [c.id, null], "最後の段の次は無い");
});

test("前提のつながり: その次は、次の段が済むと始められる段。次の段を前提に持つ物を先に出す", () => {
  // 【N878鎖】1 → 2 → 3。4 は前提なしで、締切が近い
  const s1 = mk("【N878鎖】1 下調べ", { dueDate: "2031-01-10" });
  const s2 = mk("【N878鎖】2 作る", { dueDate: "2031-01-20" });
  const s3 = mk("【N878鎖】3 出す", { dueDate: "2031-01-30" });
  const s4 = mk("【N878鎖】4 ついで", { dueDate: "2031-01-12" });
  setPrerequisites(s2.id, [s1.id], "human");
  setPrerequisites(s3.id, [s2.id], "human");
  const plan = find((x) => x.key === "label:N878鎖");
  assert.equal(plan.next?.id, s1.id);
  assert.equal(plan.after?.id, s2.id, "締切の近い 4 より、1 を前提に持つ 2 を先に");
  // 3 は 2 を待つので、1 が済んでも始められない。2 の次は 3
  assert.equal(afterStep(plan, s2.id)?.id, s3.id);
  // 3 の次: 3 が済む時には 1・2 も済んでいる。残る段のうち、前提の済んだ物
  assert.equal(afterStep(plan, s3.id)?.id, s4.id);
  // 2 の次に、2 の前提の 1 を出さない
  assert.notEqual(afterStep(plan, s2.id)?.id, s1.id);
  // 計画に無い段は null
  assert.equal(afterStep(plan, "no-such"), null);
});

test("済むと → 次: 段ごとに、次の段と計画の名前・ほかの前提が残るかを返す。計画に無いタスクは入らない", () => {
  const a = mk("【N878二】a");
  const b = mk("【N878二】b");
  const other = mk("N878 ほかの前提");
  const c = mk("【N878二】c", { assigneeType: "ai", assigneeId: "claude-code:haruki" });
  setPrerequisites(b.id, [a.id], "human");
  setPrerequisites(c.id, [b.id, other.id], "human");
  const lone = mk("N878 ひとり");
  const u = unlocksFor([a.id, b.id, lone.id]);
  assert.deepEqual([u[a.id]?.id, u[a.id]?.title, u[a.id]?.plan, u[a.id]?.blocked], [b.id, "b", "N878二", false]);
  assert.deepEqual([u[b.id]?.id, u[b.id]?.assigneeId, u[b.id]?.blocked], [c.id, "claude-code:haruki", true], "c は b のほかに、計画の外の前提も待つ");
  assert.equal(u[lone.id], undefined);
});

test("候補: 計画の次の段で、自分が今すぐ始められる物だけ。AI の段・前提待ち・Backlog は入れない", () => {
  const p = mk("N878 候補の親");
  const mine = mk("N878 自分の段", { parentId: p.id });
  mk("N878 二段目", { parentId: p.id });
  const q = mk("N878 AIの親");
  mk("N878 AIの段", { parentId: q.id, assigneeType: "ai" });
  mk("N878 AIの二段目", { parentId: q.id });
  const r = mk("N878 Backlogの親");
  mk("N878 寝かせた段", { parentId: r.id, status: "backlog" });
  mk("N878 寝かせた二段目", { parentId: r.id });
  const ready = new Set(readyNextSteps());
  assert.ok(ready.has(mine.id));
  const titles = runningPlans()
    .filter((x) => x.next && ready.has(x.next.id))
    .map((x) => x.next!.title);
  assert.ok(!titles.includes("N878 AIの段") && !titles.includes("N878 寝かせた段"));
  // 前提待ちの段は、計画の次の段に選ばれても、始められないので入れない
  const blocked = { ...find((x) => x.key === p.id), next: { ...(find((x) => x.key === p.id).next as PlanStep), blocked: true } };
  assert.equal(readyNextSteps([blocked]).length, 0);
});

const T = (id: string, extra: Partial<ThreeTask> = {}): ThreeTask => ({
  id,
  seq: 1,
  title: id,
  status: "todo",
  assigneeType: "human",
  waitingFor: null,
  dueDate: null,
  scheduledDate: null,
  timeBlockStart: null,
  priority: null,
  createdAt: "2026-01-01T00:00:00Z",
  ...extra,
});

test("今日の3つの案: 計画の次の段は、今週の目標の後・作業中の前。日付の無い段も候補に出る", () => {
  const date = "2031-02-03";
  const next = new Set(["n"]);
  assert.deepEqual(rankOf(T("n"), date, new Set(), [], next), { rank: 3.5, reason: PLAN_NEXT_REASON });
  assert.equal(rankOf(T("n"), date, new Set(), []), null, "渡さなければ今までどおり");
  assert.equal(rankOf(T("n", { dueDate: date }), date, new Set(), [], next)?.reason, "締切 今日", "ほかの理由が先");
  const out = suggest([T("doing", { status: "doing" }), T("n"), T("due", { dueDate: date })], {
    date,
    leftover: [],
    weekGoals: [],
    dumps: [],
    categoryOf: () => null,
    planNext: ["n"],
  });
  assert.deepEqual(
    out.picks.map((p) => [p.taskId, p.reason]),
    [
      ["due", "締切 今日"],
      ["n", PLAN_NEXT_REASON],
      ["doing", "作業中"],
    ]
  );
});

test("今日の3つ(サーバー): 案に計画の次の段が入り、3つと候補ごとに「済むと → 次」を返す", () => {
  const date = "2031-03-05";
  const p = mk("N878 今日の親");
  const first = mk("N878 今日の一段目", { parentId: p.id });
  const second = mk("N878 今日の二段目", { parentId: p.id, assigneeType: "ai", assigneeId: "claude-code:app-dev" });
  const o = threeOverview(date, false);
  const all = [...(o.suggestion?.picks ?? []), ...(o.suggestion?.more ?? [])];
  const pick = all.find((x) => x.taskId === first.id);
  assert.equal(pick?.reason, PLAN_NEXT_REASON);
  assert.equal(o.unlocks[first.id]?.id, second.id);
  // 案に入らない計画の次の段にも返す(ホームの「今日に入れる」で入った時に出すため)
  const q = mk("N878 案に無い親");
  const qa = mk("N878 案に無い一段目", { parentId: q.id, status: "backlog" });
  mk("N878 案に無い二段目", { parentId: q.id });
  assert.ok(!all.some((x) => x.taskId === qa.id));
  assert.equal(threeOverview(date, false).unlocks[qa.id]?.title, "N878 案に無い二段目");
  // 決めた後も、決めた3つの「済むと → 次」を返す。計画の次の段でない段(途中の段)を選んだ時も
  const r = mk("N878 途中の親");
  mk("N878 途中の一段目", { parentId: r.id });
  const mid = mk("N878 途中の二段目", { parentId: r.id });
  mk("N878 途中の三段目", { parentId: r.id });
  decideDay(date, [pick, { taskId: mid.id, title: mid.title, reason: "", category: null, goal: false }]);
  const after = threeOverview(date, false);
  assert.equal(after.suggestion, null);
  assert.equal(after.unlocks[first.id]?.title, "N878 今日の二段目");
  assert.equal(after.unlocks[mid.id]?.title, "N878 途中の三段目");
});
