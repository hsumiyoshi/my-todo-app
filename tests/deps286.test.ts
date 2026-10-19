/**
 * #286: 依存図は、つながった塊(計画)に終わっていない物があれば、終わった段も一緒に出す。
 * #162 は前提の #154・#161 と共に終わり、#154 から先の段がまだ動いているのに、図から消えた
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTask, updateTask } from "../lib/tasks";
import { dependencyGraph, setPrerequisites } from "../lib/deps";

const AI = "ai:claude-code:private";
const mk = (title: string) => createTask({ title, status: "todo", project: "d286" }, "human");
const seqs = (g: ReturnType<typeof dependencyGraph>) => g.nodes.map((n) => n.seq ?? 0).sort((a, b) => a - b);

test("動いている計画では、終わった段と、その終わった前提も図に残す", () => {
  const t1 = mk("T1 決める");
  const t8 = mk("T8 確かめる");
  const t9 = mk("T9 決める");
  const t6 = mk("T6 申し込む");
  setPrerequisites(t9.id, [t1.id, t8.id], AI);
  setPrerequisites(t6.id, [t1.id], AI);
  for (const t of [t1, t8, t9]) updateTask(t.id, { status: "done" }, "human");

  const g = dependencyGraph({ project: "d286" });
  assert.deepEqual(seqs(g), [t1.seq, t8.seq, t9.seq, t6.seq].map((s) => s ?? 0).sort((a, b) => a - b), "T9 と T8 も残る");
  assert.equal(g.edges.length, 3);
  assert.equal(g.nodes.find((n) => n.id === t6.id)!.ready, true, "前提が終わった段は着手可");

  // 計画がまるごと終わったら、図から外す
  updateTask(t6.id, { status: "done" }, "human");
  assert.equal(dependencyGraph({ project: "d286" }).edges.length, 0);
  assert.equal(dependencyGraph({ project: "d286", includeDone: true }).edges.length, 3);
});

test("つながっていない別の塊は、それぞれで決める", () => {
  const a1 = mk("A 前提");
  const a2 = mk("A 後続");
  const b1 = mk("B 前提");
  const b2 = mk("B 後続");
  setPrerequisites(a2.id, [a1.id], AI);
  setPrerequisites(b2.id, [b1.id], AI);
  for (const t of [a1, a2, b1]) updateTask(t.id, { status: "done" }, "human");
  const ids = dependencyGraph({ project: "d286" }).nodes.map((n) => n.id);
  assert.ok(ids.includes(b1.id) && ids.includes(b2.id), "B は動いているので残る");
  assert.ok(!ids.includes(a1.id) && !ids.includes(a2.id), "A は片付いたので外す");
});
