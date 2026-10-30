/** #397 選んだタスクをまとめる: 同じ物として1つにする(mergeTasks)と、計画として束ねる(bundleTasks) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { createTask, getChildren, getTask, getTaskActivity, updateTask } from "../lib/tasks";
import { prerequisitesOf, setPrerequisites } from "../lib/deps";
import { bundleTasks, mergeTasks, MERGE_MAX } from "../lib/merge";
import { POST as mergeRoute } from "../app/api/tasks/merge/route";
import { POST as bundleRoute } from "../app/api/tasks/bundle/route";

const H = "human";
const add = (title: string, o: Record<string, unknown> = {}) => createTask({ title, status: "todo", assigneeType: "human", ...o }, H);
const comments = (id: string) =>
  getTaskActivity(id)
    .filter((a) => a.action === "comment")
    .map((a) => (JSON.parse(a.detail ?? "{}") as { text: string }).text);

test("同じ物として1つにする: 説明・タグ・リンクを写し、締切は早い方、優先度は高い方。ほかは統合の印を残して Archive", () => {
  const keep = add("MG397 歯医者の予約", { description: "前回は3月", tags: ["health"], links: ["https://a.example"], dueDate: "2031-05-20", priority: 2 });
  const dup = add("MG397 歯医者を予約する", { description: "午前がよい", tags: ["health", "電話"], links: ["https://b.example"], dueDate: "2031-05-10", priority: 1 });
  const bare = add("MG397 歯医者");
  const { kept, merged } = mergeTasks(keep.id, [keep.id, dup.id, bare.id], H);
  assert.equal(kept.id, keep.id);
  assert.equal(kept.title, "MG397 歯医者の予約", "題名は残す1件のまま");
  assert.equal(kept.description, `前回は3月\n\n---\n#${dup.seq} から統合: MG397 歯医者を予約する\n午前がよい\n\n---\n#${bare.seq} から統合: MG397 歯医者`);
  assert.deepEqual(kept.tags, ["health", "電話"]);
  assert.deepEqual(kept.links, ["https://a.example", "https://b.example"]);
  assert.equal(kept.dueDate, "2031-05-10");
  assert.equal(kept.priority, 1);
  assert.deepEqual(merged.map((m) => m.status), ["archived", "archived"]);
  assert.ok(comments(dup.id).includes(`#${keep.seq}「MG397 歯医者の予約」に統合しました`));
  assert.ok(comments(keep.id).includes(`統合しました: #${dup.seq}「MG397 歯医者を予約する」、#${bare.seq}「MG397 歯医者」`));
});

test("同じ物として1つにする: 締切も優先度も無ければ、そのまま", () => {
  const a = add("MG397 何もない1");
  const b = add("MG397 何もない2");
  const { kept } = mergeTasks(a.id, [a.id, b.id], H);
  assert.equal(kept.dueDate, null);
  assert.equal(kept.priority, null);
  assert.equal(kept.description, `---\n#${b.seq} から統合: MG397 何もない2`);
});

test("同じ物として1つにする: 子タスクと前提のつながりを、残す1件へ付け替える", () => {
  const keep = add("MG397 引っ越し");
  const dup = add("MG397 引越し");
  const child = add("MG397 業者を決める", { parentId: dup.id });
  const before = add("MG397 見積もりを取る");
  const after = add("MG397 荷造り");
  setPrerequisites(dup.id, [before.id], H);
  setPrerequisites(after.id, [dup.id], H);
  setPrerequisites(keep.id, [dup.id], H);
  mergeTasks(keep.id, [keep.id, dup.id], H);
  assert.equal(getTask(child.id)?.parentId, keep.id, "子は残す1件の子になる");
  assert.deepEqual(getChildren(dup.id), []);
  assert.deepEqual(prerequisitesOf(after.id).map((p) => p.id), [keep.id], "統合した物を待っていた物は、残す1件を待つ");
  assert.deepEqual(prerequisitesOf(keep.id).map((p) => p.id), [before.id], "統合した物の前提を引き継ぎ、統合した物は前提から外す");
});

test("同じ物として1つにする: 残す1件が統合する物の子なら、その上の親へ付け替える", () => {
  const top = add("MG397 大きな計画");
  const mid = add("MG397 中の段", { parentId: top.id });
  const leaf = add("MG397 中の段の手順", { parentId: mid.id });
  mergeTasks(leaf.id, [leaf.id, mid.id], H);
  assert.equal(getTask(leaf.id)?.parentId, top.id);
  const lone = add("MG397 親");
  const kid = add("MG397 子", { parentId: lone.id });
  mergeTasks(kid.id, [kid.id, lone.id], H);
  assert.equal(getTask(kid.id)?.parentId, null, "親が無ければ外す");
});

test("まとめられない物: 済み・Archive・判断待ち・AI担当。件数の上下限と、選んだ中に無い残す1件", () => {
  const a = add("MG397 ふつう");
  const done = add("MG397 済み");
  updateTask(done.id, { status: "done" }, H);
  const ai = createTask({ title: "MG397 AIの物", status: "todo", assigneeType: "ai" }, H);
  assert.throws(() => mergeTasks(a.id, [a.id, done.id], H), /済みなので/);
  assert.throws(() => mergeTasks(a.id, [a.id, ai.id], H), /AI担当なので/);
  assert.throws(() => mergeTasks(a.id, [a.id], H), /2件以上/);
  assert.throws(() => mergeTasks(a.id, [a.id, a.id], H), /2件以上/, "同じIDは1件と数える");
  assert.throws(() => mergeTasks(done.id, [a.id, ai.id], H), /選んだ中から/);
  assert.throws(() => mergeTasks(a.id, Array.from({ length: MERGE_MAX + 1 }, (_, i) => `x${i}`), H), new RegExp(`${MERGE_MAX}件まで`));
  assert.throws(() => mergeTasks(a.id, [a.id, "no-such-id"], H), /見つかりません/);
  assert.throws(() => mergeTasks(a.id, "x", H), /配列/);
  assert.equal(getTask(a.id)?.status, "todo", "断った時は何も変えない");
});

test("計画として束ねる: 新しい計画を作って子にする。プロジェクトがそろっていれば計画にも付ける", () => {
  const a = add("MG397 役所に届ける", { project: "MG397家" });
  const b = add("MG397 鍵を返す", { project: "MG397家" });
  const { parent, children } = bundleTasks([a.id, b.id], { title: " MG397 引っ越しの手続き " }, H);
  assert.equal(parent.title, "MG397 引っ越しの手続き");
  assert.equal(parent.project, "MG397家");
  assert.equal(parent.status, "todo");
  assert.deepEqual(children.map((c) => c.parentId), [parent.id, parent.id]);
  assert.deepEqual(children.map((c) => c.status), ["todo", "todo"], "どのタスクも残る");
  const c = add("MG397 別の物", { project: "MG397仕事" });
  const d = add("MG397 もう1つ");
  assert.equal(bundleTasks([c.id, d.id], { title: "MG397 混ざった計画" }, H).parent.project, null, "プロジェクトが違えば付けない");
});

test("計画として束ねる: 走っている計画の子にする。計画の親そのものは子にしない。束ねる先が無ければ断る", () => {
  const plan = add("MG397 既にある計画");
  add("MG397 既にある段", { parentId: plan.id });
  const a = add("MG397 足す段");
  const { parent, children } = bundleTasks([a.id, plan.id], { parentId: plan.id }, H);
  assert.equal(parent.id, plan.id);
  assert.deepEqual(children.map((c) => c.id), [a.id]);
  assert.equal(getTask(plan.id)?.parentId, null);
  assert.throws(() => bundleTasks([a.id], {}, H), /束ねる先/);
  assert.throws(() => bundleTasks([a.id], { title: "  " }, H), /束ねる先/);
  const closed = add("MG397 済んだ計画");
  updateTask(closed.id, { status: "done" }, H);
  assert.throws(() => bundleTasks([a.id], { parentId: closed.id }, H), /済みなので、入れられません/);
});

test("画面の口は人間だけ。断る理由を返す", async () => {
  const a = add("MG397 口1");
  const b = add("MG397 口2");
  const req = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  process.env.API_TOKEN = "mg-397";
  try {
    const ai = { authorization: "Bearer mg-397", "x-actor-id": "claude-code:private" };
    assert.equal((await mergeRoute(req("/api/tasks/merge", { keepId: a.id, ids: [a.id, b.id] }, ai))).status, 403);
    assert.equal((await bundleRoute(req("/api/tasks/bundle", { ids: [a.id], title: "x" }, ai))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  const bad = await mergeRoute(req("/api/tasks/merge", { keepId: a.id, ids: [a.id] }));
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as { error: string }).error, /2件以上/);
  const ok = await mergeRoute(req("/api/tasks/merge", { keepId: a.id, ids: [a.id, b.id] }));
  assert.equal(ok.status, 200);
  assert.equal(getTask(b.id)?.status, "archived");
  const bundled = await bundleRoute(req("/api/tasks/bundle", { ids: [a.id], title: "MG397 口の計画" }));
  assert.equal(((await bundled.json()) as { parent: { title: string } }).parent.title, "MG397 口の計画");
});
