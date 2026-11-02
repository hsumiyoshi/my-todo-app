/**
 * #214・#227: 走っている計画(親子・題名の頭の【名前】・前提のつながり)と、段のタスクの「計画名 4/7」
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { completeTask, createTask, listTasks, reviewTask, updateTask } from "../lib/tasks";
import { planLabel, runningPlans } from "../lib/plans";
import { setPrerequisites } from "../lib/deps";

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
const find = (key: string) => runningPlans().find((x) => x.key === key);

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
  // 報告待ちの段は、人間が完了にするまで済みに数えない(#459)
  assert.deepEqual([find(p.id)!.done, find(p.id)!.next?.title], [0, "調べる"]);
  reviewTask(kids[0].id, "approve", undefined, "human");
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

test("走っている計画(#227): 題名の頭の【名前】が同じタスクを1つの計画にまとめる。名前は頭の【】の中身", () => {
  const a = createTask({ title: "【引っ越し】見積もりを取る", status: "todo", dueDate: "2027-02-01" }, "human");
  tick();
  const b = createTask({ title: "【引っ越し】業者を決める", status: "todo", dueDate: "2027-01-20" }, "human");
  tick();
  createTask({ title: "【引っ越し】住所変更", status: "todo" }, "human");
  const got = find("label:引っ越し")!;
  assert.equal(got.kind, "label");
  assert.deepEqual([got.title, got.total, got.done], ["引っ越し", 3, 0]);
  // 次の段は、前提の済んだ段のうち締切が近い物
  assert.equal(got.next?.id, b.id);
  // 前提を付けると、前提待ちの段は次の段に選ばない
  setPrerequisites(b.id, [a.id], "human");
  const after = find("label:引っ越し")!;
  assert.equal(after.next?.id, a.id);
  assert.equal(after.steps.find((s) => s.id === b.id)?.blocked, true);
  updateTask(a.id, { status: "done" }, "human");
  assert.equal(find("label:引っ越し")!.next?.id, b.id);
  assert.equal(find("label:引っ越し")!.done, 1);
});

test("走っている計画(#227): 【名前】が1件だけの物・繰り返しのタスク・全部済んだ物は出さない", () => {
  createTask({ title: "【ひとつだけ】これだけ", status: "todo" }, "human");
  assert.equal(find("label:ひとつだけ"), undefined);
  createTask({ title: "【毎週】ゴミ出し", status: "todo", recur: "week" }, "human");
  createTask({ title: "【毎週】掃除", status: "todo", recur: "week" }, "human");
  assert.equal(find("label:毎週"), undefined);
  const x = createTask({ title: "【済んだ計画】一", status: "todo" }, "human");
  const y = createTask({ title: "【済んだ計画】二", status: "todo" }, "human");
  updateTask(x.id, { status: "done" }, "human");
  updateTask(y.id, { status: "done" }, "human");
  assert.equal(find("label:済んだ計画"), undefined);
  assert.equal(planLabel("【家族NISA】T9【判断】扱いを決める"), "家族NISA");
  assert.equal(planLabel("頭に無い【名前】"), null);
});

test("走っている計画(#227): 【名前】の無いタスクは、前提でつながった物を1つの計画にする。名前は最後の段の題名", () => {
  const p1 = createTask({ title: "書類を集める", status: "todo" }, "human");
  tick();
  const p2 = createTask({ title: "税理士に送る", status: "todo" }, "human");
  tick();
  const p3 = createTask({ title: "申告を出す", status: "todo" }, "human");
  setPrerequisites(p2.id, [p1.id], "human");
  setPrerequisites(p3.id, [p2.id], "human");
  const got = runningPlans().find((x) => x.kind === "deps" && x.steps.some((s) => s.id === p1.id))!;
  assert.deepEqual([got.title, got.total, got.next?.id], ["申告を出す", 3, p1.id]);
  assert.deepEqual(got.steps.map((s) => s.blocked), [false, true, true]);
});
