/**
 * ピン留め(#705)。人間がタスクを一時の作業台に置く。
 * - 状態・担当・やる日は変えない。タスクの更新に数えない(更新日時・履歴を動かさない)
 * - 付け外しは人間だけ。AIは REST でも MCP の update_task でも付けられない
 * - 完了・Archive の間は列から消え、開き直すと戻る。起票・繰り返しの次の回には付かない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, getTask, getTaskActivity, revertStatus, updateTask, ValidationError } from "../lib/tasks";
import { isPinned, pinnedTasks, setPinned } from "../lib/pins";
import { PATCH as patchRoute } from "../app/api/tasks/[id]/route";
import { GET as countsRoute } from "../app/api/counts/route";

const AI = "ai:claude-code:app-dev";
const clear = () => getDb().run(sql`DELETE FROM tasks`);
const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

test("付け外しは更新に数えない。付け直しても最初の時刻のまま", async () => {
  clear();
  const t = createTask({ title: "見積りを書く", status: "todo" }, "human");
  assert.equal(t.pinnedAt, null, "起票では付かない");
  const before = getTask(t.id)!;
  const logs = getTaskActivity(t.id).length;
  await new Promise((r) => setTimeout(r, 5));
  const pinned = setPinned(t.id, true, "human")!;
  assert.ok(pinned.pinnedAt, "付いた");
  const after = getTask(t.id)!;
  assert.equal(after.pinnedAt, pinned.pinnedAt);
  assert.equal(after.updatedAt, before.updatedAt, "更新日時は動かさない(停滞の数え方を変えない)");
  assert.equal(after.updatedBy, before.updatedBy);
  assert.equal(after.status, "todo", "状態は変えない");
  assert.equal(getTaskActivity(t.id).length, logs, "履歴にも残さない");
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(setPinned(t.id, true, "human")!.pinnedAt, pinned.pinnedAt, "付け直しても並びが動かない");
  assert.equal(setPinned(t.id, false, "human")!.pinnedAt, null);
  assert.equal(getTask(t.id)!.pinnedAt, null);
  assert.equal(setPinned("no-such-id", true, "human"), null);
});

test("AIは付け外しできない(関数・REST・MCP の update_task のどれでも)", async () => {
  clear();
  const t = createTask({ title: "AIに頼んだ調べ物", status: "todo", assigneeType: "ai" }, "human");
  assert.throws(() => setPinned(t.id, true, AI), ValidationError);
  // update_task と同じ関数に欄を混ぜても、ピンは書かれない
  updateTask(t.id, { pinnedAt: "2026-01-01T00:00:00.000Z", pinned: true } as never, AI);
  assert.equal(getTask(t.id)!.pinnedAt, null);
  process.env.API_TOKEN = "pin-705-route";
  try {
    const ai = { authorization: "Bearer pin-705-route", "x-actor-id": "claude-code:app-dev" };
    const res = await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { pinned: true }, ai), ctx(t.id));
    assert.equal(res.status, 403);
    assert.equal(getTask(t.id)!.pinnedAt, null);
    // AIの件数の取得には、ピンの列を返さない(人間の画面だけが使う)
    const counts = (await (await countsRoute(req("GET", "/api/counts?stale=0", undefined, ai))).json()) as { pins?: unknown };
    assert.equal(counts.pins, undefined);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("REST: 人間はピンを付け外しできる。AIに頼んだタスクにも付く。形の違う値は断る", async () => {
  clear();
  const t = createTask({ title: "AIの報告を待つ", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
  const on = await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { pinned: true }), ctx(t.id));
  assert.equal(on.status, 200);
  const body = (await on.json()) as { task: { pinnedAt: string | null; assigneeType: string; status: string } };
  assert.ok(body.task.pinnedAt);
  assert.equal(body.task.assigneeType, "ai", "担当は変えない");
  assert.equal(body.task.status, "todo");
  assert.equal(getTask(t.id)!.claimedBy, null, "占有もしない");
  assert.equal((await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { pinned: "yes" }), ctx(t.id))).status, 400);
  assert.equal((await patchRoute(req("PATCH", "/api/tasks/no-such", { pinned: true }), ctx("no-such"))).status, 404);
  // ピンとほかの欄を一緒に送ったら、両方とも効く
  const both = await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { pinned: false, priority: 1 }), ctx(t.id));
  assert.equal(both.status, 200);
  const after = getTask(t.id)!;
  assert.equal(after.pinnedAt, null);
  assert.equal(after.priority, 1);
});

test("完了・Archive の間は列から消え、取り消して開き直すと戻る。完了の物には付けられない", async () => {
  clear();
  const a = createTask({ title: "一つ目", status: "todo" }, "human");
  const b = createTask({ title: "二つ目", status: "doing" }, "human");
  const c = createTask({ title: "三つ目", status: "inbox" }, "human");
  createTask({ title: "ピン無し", status: "todo" }, "human");
  setPinned(b.id, true, "human");
  await new Promise((r) => setTimeout(r, 5));
  setPinned(a.id, true, "human");
  await new Promise((r) => setTimeout(r, 5));
  setPinned(c.id, true, "human");
  assert.deepEqual(pinnedTasks().map((p) => p.title), ["二つ目", "一つ目", "三つ目"], "付けた順");
  updateTask(a.id, { status: "done" }, "human");
  assert.deepEqual(pinnedTasks().map((p) => p.title), ["二つ目", "三つ目"], "完了は列から消える");
  assert.equal(isPinned(getTask(a.id)!), false);
  updateTask(c.id, { status: "archived" }, "human");
  assert.deepEqual(pinnedTasks().map((p) => p.title), ["二つ目"], "Archive も消える");
  assert.throws(() => setPinned(c.id, true, "human"), /完了・Archive/);
  const res = await patchRoute(req("PATCH", `/api/tasks/${a.id}`, { pinned: true }), ctx(a.id));
  assert.equal(res.status, 400, "完了の物に付けようとしたら断る");
  // 外すのは、完了の物でもできる
  assert.equal(setPinned(a.id, false, "human")!.pinnedAt, null);
  // 取り消して開き直すと、付けていたピンが戻る
  revertStatus(c.id, "human", "archived");
  assert.deepEqual(pinnedTasks().map((p) => p.title), ["二つ目", "三つ目"]);
  const item = pinnedTasks()[0];
  assert.deepEqual(Object.keys(item).sort(), ["assigneeType", "id", "pinnedAt", "seq", "status", "title"], "列には開くのに要る物だけ");
});

test("繰り返しの次の回には、ピンを引き継がない", () => {
  clear();
  const t = createTask({ title: "週の振り返り", status: "todo", recur: "week", scheduledDate: "2026-11-16" }, "human");
  setPinned(t.id, true, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = getDb().all<{ id: string; pinned_at: string | null }>(sql`SELECT id, pinned_at FROM tasks WHERE recur_from = ${t.id}`);
  assert.equal(next.length, 1, "次の回ができた");
  assert.equal(next[0].pinned_at, null);
  assert.deepEqual(pinnedTasks(), []);
});

test("件数の取得(人間)は、担当の絞り込みに関わらずピンを全部返す", async () => {
  clear();
  const mine = createTask({ title: "自分の", status: "todo" }, "human");
  const ais = createTask({ title: "AIの", status: "todo", assigneeType: "ai" }, "human");
  setPinned(mine.id, true, "human");
  await new Promise((r) => setTimeout(r, 5));
  setPinned(ais.id, true, "human");
  const res = await countsRoute(req("GET", "/api/counts?assignee_type=human&stale=0"));
  const body = (await res.json()) as { pins: { title: string }[] };
  assert.deepEqual(body.pins.map((p) => p.title), ["自分の", "AIの"]);
});
