/**
 * #214: 走っている計画(サブタスクを持つタスク)と、段のタスクの「計画名 4/7」
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { completeTask, createTask, listTasks, updateTask } from "../lib/tasks";
import { runningPlans } from "../lib/plans";

// 同じミリ秒に並ぶと作った順が決まらないので、少し待つ
const tick = () => {
  const end = Date.now() + 3;
  while (Date.now() < end);
};
const plan = (title: string, steps: string[]) => {
  const p = createTask({ title, status: "todo" }, "human");
  const kids = steps.map((s) => {
    tick();
    return createTask({ title: s, status: "todo", parentId: p.id }, "human");
  });
  return { p, kids };
};
const find = (id: string) => runningPlans().find((x) => x.id === id);

test("走っている計画: 段の数・済んだ数・次の段(作った順で最初の済んでいない段)を返す", () => {
  const { p, kids } = plan("計画A", ["段1", "段2", "段3"]);
  updateTask(kids[0].id, { status: "done" }, "human");
  const got = find(p.id)!;
  assert.deepEqual([got.total, got.done, got.next?.title, got.next?.step], [3, 1, "段2", 2]);
});

test("走っている計画: 全段が済んだ計画・済んだ親・サブタスクの無いタスクは出さない", () => {
  const all = plan("全部済み", ["a", "b"]);
  for (const k of all.kids) updateTask(k.id, { status: "done" }, "human");
  assert.equal(find(all.p.id), undefined);
  const closed = plan("親が済んだ", ["a"]);
  updateTask(closed.p.id, { status: "done" }, "human");
  assert.equal(find(closed.p.id), undefined);
  const lone = createTask({ title: "ただのタスク", status: "todo" }, "human");
  assert.equal(find(lone.id), undefined);
});

test("走っている計画: Archive した段は数えない(分母が膨らまない)。全段を Archive すると出ない", () => {
  const { p, kids } = plan("やめた段あり", ["a", "b", "c"]);
  updateTask(kids[1].id, { status: "archived" }, "human");
  const got = find(p.id)!;
  assert.deepEqual([got.total, got.done], [2, 0]);
  updateTask(kids[0].id, { status: "archived" }, "human");
  updateTask(kids[2].id, { status: "archived" }, "human");
  assert.equal(find(p.id), undefined);
});

test("走っている計画: 次の段がAIの名指しなら、担当のAIを返す。AIが完了した段は済みに数える", () => {
  const { p, kids } = plan("AIの段", ["調べる", "書く"]);
  updateTask(kids[0].id, { assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  assert.deepEqual([find(p.id)!.next?.assigneeType, find(p.id)!.next?.assigneeId], ["ai", "claude-code:app-dev"]);
  completeTask(kids[0].id, "調べた", "ai:claude-code:app-dev");
  assert.deepEqual([find(p.id)!.done, find(p.id)!.next?.title], [1, "書く"]);
});

test("一覧: 段のタスクに、計画の題名と何段目か(Archive を除く)を付ける。親の n/m も Archive を除く", () => {
  const { p, kids } = plan("計画の札", ["一", "二", "三"]);
  updateTask(kids[0].id, { status: "archived" }, "human");
  const rows = listTasks({ statuses: ["todo"] });
  const two = rows.find((t) => t.id === kids[1].id)!;
  const three = rows.find((t) => t.id === kids[2].id)!;
  assert.deepEqual([two.parentTitle, two.parentStep, two.parentTotal], ["計画の札", 1, 2]);
  assert.deepEqual([three.parentStep, three.parentTotal], [2, 2]);
  const parent = rows.find((t) => t.id === p.id)!;
  assert.deepEqual([parent.subtaskDone, parent.subtaskTotal], [0, 2]);
});
