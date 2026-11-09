/**
 * #119 タスクの依存関係(前提)の登録・輪の拒否・待ちの判定・図・削除の後始末を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTask, deleteTask, getTaskActivity, updateTask } from "../lib/tasks";
import { queueLengthOf, sessionView } from "../lib/aiView";
import { dependencyGraph, dependentsOf, hasDeps, openPrerequisiteMap, prerequisitesOf, resolveTaskRef, setPrerequisites } from "../lib/deps";

const AI = "ai:claude-code:t119";

const mk = (title: string, extra: Record<string, unknown> = {}) => createTask({ title, status: "todo", ...extra }, AI);

test("#119 前提は #番号・番号・UUID のどれでも登録でき、履歴に1行残る", () => {
  const x = mk("Xアカウントを作る");
  const d = mk("ドメインを移す");
  const post = mk("初投稿");
  const r = setPrerequisites(post.id, [`#${x.seq}`, String(d.seq)], AI);
  assert.deepEqual(r.added.map((t) => t.id).sort(), [x.id, d.id].sort());
  assert.deepEqual(prerequisitesOf(post.id).map((t) => t.id).sort(), [x.id, d.id].sort());
  assert.deepEqual(dependentsOf(x.id).map((t) => t.id), [post.id]);
  const log = getTaskActivity(post.id).find((a) => a.action === "deps");
  assert.match(log!.detail!, /前提に #\d+・#\d+ を追加/);
  assert.equal(resolveTaskRef(post.id)!.id, post.id);
});

test("#119 前提はそろえる操作。外した物は履歴に残り、同じ並びの再登録では何も書かない", () => {
  const a = mk("A");
  const b = mk("B");
  const c = mk("C");
  setPrerequisites(c.id, [a.id, b.id], AI);
  // AIが前提を減らすのは replaceAll の時だけ(29回目)
  const r = setPrerequisites(c.id, [b.id], AI, { replaceAll: true });
  assert.deepEqual(r.removed.map((t) => t.id), [a.id]);
  assert.deepEqual(prerequisitesOf(c.id).map((t) => t.id), [b.id]);
  const before = getTaskActivity(c.id).filter((x) => x.action === "deps").length;
  setPrerequisites(c.id, [b.id], AI);
  assert.equal(getTaskActivity(c.id).filter((x) => x.action === "deps").length, before);
  setPrerequisites(c.id, [], AI, { replaceAll: true });
  assert.equal(prerequisitesOf(c.id).length, 0);
});

test("#119 自分自身・存在しないタスク・輪(間接も)は断る。付け替えなら輪にならない", () => {
  const a = mk("A");
  const b = mk("B");
  const c = mk("C");
  assert.throws(() => setPrerequisites(a.id, [a.id], AI), /自分自身/);
  assert.throws(() => setPrerequisites(a.id, ["#999999"], AI), /見つかりません/);
  setPrerequisites(b.id, [a.id], AI); // B は A を待つ
  setPrerequisites(c.id, [b.id], AI); // C は B を待つ
  assert.throws(() => setPrerequisites(a.id, [c.id], AI), /輪になります/); // A が C を待つと A→C→B→A
  assert.equal(prerequisitesOf(a.id).length, 0, "断った時は何も書かない");
  // 同じ登録の中で、2つ足すと輪になる組み合わせも断る
  const p = mk("P");
  const q = mk("Q");
  setPrerequisites(q.id, [p.id], AI);
  assert.throws(() => setPrerequisites(p.id, [q.id, b.id], AI), /輪になります/);
});

test("#119 前提が Done か Archive なら待ちは解け、図で「着手可」になる", () => {
  const pre1 = mk("前提1", { project: "t119" });
  const pre2 = mk("前提2", { project: "t119" });
  const main = mk("本体", { project: "t119" });
  setPrerequisites(main.id, [pre1.id, pre2.id], AI);
  assert.deepEqual(openPrerequisiteMap().get(main.id), [pre1.seq, pre2.seq].sort((x, y) => x! - y!));
  let g = dependencyGraph({ project: "t119" });
  assert.equal(g.nodes.find((n) => n.id === main.id)!.blocked, true);
  assert.equal(g.edges.length, 2);
  updateTask(pre1.id, { status: "done" }, "human");
  updateTask(pre2.id, { status: "archived" }, "human");
  assert.equal(openPrerequisiteMap().get(main.id), undefined);
  g = dependencyGraph({ project: "t119" });
  const node = g.nodes.find((n) => n.id === main.id)!;
  assert.deepEqual([node.blocked, node.doing, node.held, node.ready], [false, false, false, true]);
  // 誰かを待っている Todo は「待ち」に分け、「着手可」には数えない
  updateTask(main.id, { waitingFor: "A社" }, "human");
  const held = dependencyGraph({ project: "t119" }).nodes.find((n) => n.id === main.id)!;
  assert.deepEqual([held.held, held.ready], [true, false]);
  updateTask(main.id, { waitingFor: "" }, "human");
  // 手を付けたら「着手中」に分け、「着手可」には数えない
  updateTask(main.id, { status: "doing" }, "human");
  const doing = dependencyGraph({ project: "t119" }).nodes.find((n) => n.id === main.id)!;
  assert.deepEqual([doing.blocked, doing.doing, doing.ready], [false, true, false]);
  // 両端とも片付いた矢印は図から外す
  updateTask(main.id, { status: "done" }, "human");
  assert.equal(dependencyGraph({ project: "t119" }).edges.length, 0);
  assert.equal(dependencyGraph({ project: "t119", includeDone: true }).edges.length, 2);
});

test("#119 タスクを消すと、その依存関係も消える", () => {
  const a = createTask({ title: "消す前提", status: "todo" }, AI);
  const b = mk("残る");
  setPrerequisites(b.id, [a.id], AI);
  assert.equal(hasDeps(a.id), true);
  deleteTask(a.id, AI);
  assert.equal(hasDeps(a.id), false);
  assert.equal(prerequisitesOf(b.id).length, 0);
});

test("#119 作業指示書に前提と後続が出て、終わっていない前提があれば着手しないよう書く", async () => {
  const { buildBriefing } = await import("../lib/briefing");
  const pre = mk("前提の作業");
  const main = mk("本体の作業");
  const after = mk("後続の作業");
  setPrerequisites(main.id, [pre.id], AI);
  setPrerequisites(after.id, [main.id], AI);
  let md = buildBriefing(main.id)!.markdown;
  assert.match(md, /## 前提タスク\(⚠ 1件が終わっていない/);
  assert.match(md, new RegExp(`⏳ #${pre.seq} 前提の作業`));
  assert.match(md, new RegExp(`## このタスクを待っているタスク[\\s\\S]*#${after.seq} 後続の作業`));
  updateTask(pre.id, { status: "done" }, "human");
  md = buildBriefing(main.id)!.markdown;
  assert.match(md, /## 前提タスク\(すべて終わっている\)/);
});

test("#119 前提の無い未完了も「着手可」で、後ろで待っている数(間接も)を持つ", () => {
  const root = mk("屋号", { project: "t119w" });
  const mid = mk("ドメイン", { project: "t119w" });
  const leaf1 = mk("移行", { project: "t119w" });
  const leaf2 = mk("送付", { project: "t119w" });
  setPrerequisites(mid.id, [root.id], AI);
  setPrerequisites(leaf1.id, [mid.id], AI);
  setPrerequisites(leaf2.id, [mid.id], AI);
  const g = dependencyGraph({ project: "t119w" });
  const r = g.nodes.find((n) => n.id === root.id)!;
  assert.deepEqual([r.ready, r.blocked, r.waiting], [true, false, 3]);
  assert.equal(g.nodes.find((n) => n.id === mid.id)!.waiting, 2);
  updateTask(leaf2.id, { status: "done" }, "human");
  assert.equal(dependencyGraph({ project: "t119w" }).nodes.find((n) => n.id === root.id)!.waiting, 2, "終わった後続は数えない");
});

test("25回目: 前提待ちの委任は作業キューの末尾に回り、blockedBy を添え、順番待ちの件数に数えない", () => {
  const soon = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const pre = createTask({ title: "R25 人間がやる前提", status: "todo" }, "human");
  const waiting = mk("R25 前提待ちの委任(締切が近い)", { assigneeType: "ai", dueDate: soon, priority: 1 });
  const free = mk("R25 すぐ着手できる委任", { assigneeType: "ai", priority: 3 });
  setPrerequisites(waiting.id, [pre.id], AI);
  const before = sessionView(AI);
  const ids = before.buckets.delegatedTodo.map((v) => v.id);
  assert.ok(ids.indexOf(free.id) >= 0 && ids.indexOf(waiting.id) > ids.indexOf(free.id));
  const w = before.buckets.delegatedTodo.find((v) => v.id === waiting.id)!;
  assert.deepEqual(w.detail?.blockedBy, [pre.seq]);
  // 順番待ちの件数は共有プール(名指しなし)の委任で数える
  const poolWaiting = createTask({ title: "R25 共有プールの前提待ち", status: "todo", assigneeType: "ai" }, "human");
  const poolFree = createTask({ title: "R25 共有プールの着手可", status: "todo", assigneeType: "ai" }, "human");
  setPrerequisites(poolWaiting.id, [pre.id], AI);
  assert.equal(queueLengthOf([poolWaiting, poolFree]), 1);
  // 前提が終われば着手できる委任に戻り、件数にも入る
  updateTask(pre.id, { status: "done" }, "human");
  assert.equal(queueLengthOf([poolWaiting, poolFree]), 2);
  const after = sessionView(AI).buckets.delegatedTodo.find((v) => v.id === waiting.id)!;
  assert.equal(after.detail?.blockedBy, undefined);
});
