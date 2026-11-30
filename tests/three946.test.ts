/**
 * #946: 今日の3つの「替える」の候補が少ない。
 * 人間は「今日の三つの変える候補が少ない、他にもタスク登録されてると思うんだけど」と書いた。
 * 前は理由の付く物(締切・予定・作業中・優先度など)の9件までしか出さず、
 * 日付も優先度も無い Todo は「替える」にも「候補から足す」にも出なかった。
 * いまは「ほかの Todo」(rest)として、一覧と同じ順で全部出す。案の3つには使わない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, updateTask } from "../lib/tasks";
import { threeOverview } from "../lib/three/overview";
import { decideDay, undecideDay } from "../lib/three/store";
import { MORE, PICKS, suggest, type ThreeTask } from "../lib/todayThree";

const DAY = "2026-11-18"; // 水曜
let n = 0;
const task = (title: string, extra: Partial<ThreeTask> = {}): ThreeTask => ({
  id: `t${++n}`,
  seq: 100 + n,
  title,
  status: "todo",
  assigneeType: "human",
  waitingFor: null,
  dueDate: null,
  scheduledDate: null,
  timeBlockStart: null,
  priority: null,
  createdAt: `2026-11-01T00:00:${String(n % 60).padStart(2, "0")}.000Z`,
  reportedAt: null,
  ...extra,
});
const ctx = { date: DAY, leftover: [], weekGoals: [], dumps: [], categoryOf: () => null };
const titles = (list: { title: string }[]) => list.map((p) => p.title);

test("日付も優先度も無い自分の Todo は、案の3つに入れず「ほかの Todo」に出す", () => {
  const due = task("締切が今日", { dueDate: DAY });
  const plain = task("日付の無い Todo");
  const r = suggest([due, plain], ctx);
  assert.deepEqual(titles(r.picks), ["締切が今日"], "理由の無い物は、朝の案に入れない");
  assert.deepEqual(titles(r.more), []);
  assert.deepEqual(titles(r.rest), ["日付の無い Todo"]);
  assert.equal(r.rest[0].reason, "", "見出しの下に出るので、札は付けない");
});

test("ほかの Todo に入れない物: 先の日に予定した物・Backlog・Inbox・他者待ち・AI の担当・報告待ち", () => {
  const list = [
    task("来週から", { scheduledDate: "2026-11-25" }),
    task("いつか", { status: "backlog" }),
    task("未整理", { status: "inbox" }),
    task("返事待ち", { waitingFor: "役所" }),
    task("AIの物", { assigneeType: "ai" }),
    task("ふつうの Todo"),
  ];
  assert.deepEqual(titles(suggest(list, ctx).rest), ["ふつうの Todo"]);
});

test("先の締切(8日より先)は、締切の札を付けて出す", () => {
  const r = suggest([task("月末の締切", { dueDate: "2026-11-30" })], ctx);
  assert.deepEqual(
    r.rest.map((p) => [p.title, p.reason]),
    [["月末の締切", "締切 11/30"]]
  );
});

test("並びは一覧と同じ: 手で並べた順 → 新しい順", () => {
  const old = task("古い", { createdAt: "2026-10-01T00:00:00.000Z" });
  const recent = task("新しい", { createdAt: "2026-11-10T00:00:00.000Z" });
  const second = task("手で2番目", { sortOrder: 2, createdAt: "2026-09-01T00:00:00.000Z" });
  const first = task("手で1番目", { sortOrder: 1, createdAt: "2026-09-02T00:00:00.000Z" });
  assert.deepEqual(titles(suggest([old, recent, second, first], ctx).rest), ["手で1番目", "手で2番目", "新しい", "古い"]);
});

test("理由の付く物が9件を超えた分は、落とさず「ほかの Todo」の頭に入れる", () => {
  const doing = Array.from({ length: PICKS + MORE + 2 }, (_, i) => task(`作業${i}`, { status: "doing" }));
  const plain = task("ふつうの Todo");
  const r = suggest([...doing, plain], ctx);
  assert.equal(r.picks.length, PICKS);
  assert.equal(r.more.length, MORE);
  assert.deepEqual(
    r.rest.map((p) => [p.title, p.reason]),
    [
      [`作業${PICKS + MORE}`, "作業中"],
      [`作業${PICKS + MORE + 1}`, "作業中"],
      ["ふつうの Todo", ""],
    ]
  );
});

test("案・候補・ほかの Todo に、同じタスクは1度だけ出る", () => {
  const list = [
    ...Array.from({ length: 15 }, (_, i) => task(`作業${i}`, { status: "doing" })),
    ...Array.from({ length: 5 }, (_, i) => task(`Todo${i}`)),
  ];
  const r = suggest(list, ctx);
  const ids = [...r.picks, ...r.more, ...r.rest].map((p) => p.taskId);
  assert.equal(ids.length, 20);
  assert.equal(new Set(ids).size, 20);
});

/* ===== データベースから作る案(threeOverview) ===== */

const reset = () => {
  const db = getDb();
  db.run(sql`DELETE FROM tasks`);
  db.run(sql`DELETE FROM day_plans`);
  db.run(sql`DELETE FROM goals`);
};

test("データベースの Todo から: 日付の無い Todo が「ほかの Todo」に出る。手で並べた順も効く", () => {
  reset();
  createTask({ title: "締切が今日", status: "todo", dueDate: DAY }, "human");
  const a = createTask({ title: "日付の無い A", status: "todo" }, "human");
  const b = createTask({ title: "日付の無い B", status: "todo" }, "human");
  createTask({ title: "Backlog の物", status: "backlog" }, "human");
  createTask({ title: "AI の Todo", status: "todo", assigneeType: "ai" }, "human");
  // 新しい順なら B が先。手で A を先に並べたので、A が先に出る
  updateTask(a.id, { sortOrder: 1 }, "human");
  updateTask(b.id, { sortOrder: 2 }, "human");
  const o = threeOverview(DAY, false);
  assert.deepEqual(titles(o.suggestion!.picks), ["締切が今日"]);
  assert.deepEqual(titles(o.suggestion!.rest), ["日付の無い A", "日付の無い B"]);
});

test("決めた後は、ほかの Todo も作らない(案ごと作らない。決め直すと、また出る)", () => {
  reset();
  const t = createTask({ title: "日付の無い Todo", status: "todo" }, "human");
  decideDay(DAY, [{ taskId: t.id, title: t.title, reason: "", category: null, goal: false }]);
  assert.equal(threeOverview(DAY, false).suggestion, null);
  undecideDay(DAY);
  assert.deepEqual(titles(threeOverview(DAY, false).suggestion!.rest), ["日付の無い Todo"], "決め直す時も選べる");
});
