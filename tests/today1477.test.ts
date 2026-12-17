/**
 * 今日やる(#1477)。一覧で旗を付け、上がった物の丸を押すと、押した順に 1, 2, 3… が付く。
 * - 旗と番号はその日だけ(朝4時で区切る)。前の日の旗は無い物として扱う
 * - 番号を外すと、後ろの番号が1つずつ詰まる。旗を外すと番号も外れる
 * - 付け外しは人間だけ。タスクの更新に数えない
 * - 並びは番号の順、番号の無い物は旗を付けた順。見積の合計・空き・時間の順の食い違い
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, getTask, getTaskActivity, updateTask, ValidationError } from "../lib/tasks";
import { clearTodayNos, setToday, todayTasks, toggleTodayNo } from "../lib/todayMark";
import { busyBlocks, estimateTotal, freeMinutes, isTodayOn, orderMismatch, sortToday, todayKey, todayNoOf } from "../lib/todayMarkRules";
import { PATCH as patchRoute } from "../app/api/tasks/[id]/route";
import { GET as todayGet, POST as todayPost } from "../app/api/today/route";

const AI = "ai:claude-code:app-dev";
const clear = () => getDb().run(sql`DELETE FROM tasks`);
const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const at = (s: string) => new Date(s);
const nos = (day: Date) => todayTasks(day).map((t) => [t.title, t.todayNo]);

test("日は朝4時で区切る。前の日の旗は、無い物として扱う", () => {
  assert.equal(todayKey(at("2026-12-17T03:59:00")), "2026-12-16");
  assert.equal(todayKey(at("2026-12-17T04:00:00")), "2026-12-17");
  assert.equal(isTodayOn({ todayOn: "2026-12-16" }, "2026-12-17"), false);
  assert.equal(isTodayOn({ todayOn: "2026-12-17" }, "2026-12-17"), true);
  assert.equal(todayNoOf({ todayOn: "2026-12-16", todayNo: 2 }, "2026-12-17"), null, "前の日の番号は無い");
  assert.equal(todayNoOf({ todayOn: "2026-12-17", todayNo: 2 }, "2026-12-17"), 2);
  assert.equal(todayNoOf({ todayOn: "2026-12-17", todayNo: 0 }, "2026-12-17"), null);
});

test("押した順に 1, 2, 3 が付く。外すと後ろが詰まる。旗を外すと番号も外れる", () => {
  clear();
  const now = at("2026-12-17T08:30:00");
  const a = createTask({ title: "A", status: "todo" }, "human");
  const b = createTask({ title: "B", status: "todo" }, "human");
  const c = createTask({ title: "C", status: "todo" }, "human");
  for (const t of [a, b, c]) setToday(t.id, true, "human", now);
  assert.throws(() => toggleTodayNo(createTask({ title: "旗なし", status: "todo" }, "human").id, "human", now), ValidationError, "旗の無い物には番号を付けない");
  toggleTodayNo(c.id, "human", now);
  toggleTodayNo(a.id, "human", now);
  toggleTodayNo(b.id, "human", now);
  assert.deepEqual(nos(now), [["C", 1], ["A", 2], ["B", 3]]);
  // 1番を外すと、2・3番が 1・2番に詰まる
  toggleTodayNo(c.id, "human", now);
  assert.deepEqual(nos(now), [["A", 1], ["B", 2], ["C", null]]);
  // 外した物をもう一度押すと、いちばん後ろの番号
  toggleTodayNo(c.id, "human", now);
  assert.deepEqual(nos(now), [["A", 1], ["B", 2], ["C", 3]]);
  // 旗を外すと番号も外れ、後ろが詰まる
  setToday(a.id, false, "human", now);
  assert.equal(getTask(a.id)!.todayOn, null);
  assert.equal(getTask(a.id)!.todayNo, null);
  assert.deepEqual(nos(now), [["B", 1], ["C", 2]]);
  // 番号を全部外しても、旗は残る
  assert.equal(clearTodayNos("human", now), 2);
  assert.deepEqual(nos(now), [["B", null], ["C", null]]);
});

test("次の日の朝には、旗も番号も無い。前の日の番号は、次の日の番号に数えない", () => {
  clear();
  const day1 = at("2026-12-17T09:00:00");
  const day2 = at("2026-12-18T05:00:00");
  const a = createTask({ title: "A", status: "todo" }, "human");
  setToday(a.id, true, "human", day1);
  toggleTodayNo(a.id, "human", day1);
  toggleTodayNo(a.id, "human", day1);
  toggleTodayNo(a.id, "human", day1);
  assert.equal(getTask(a.id)!.todayNo, 1);
  assert.deepEqual(todayTasks(day2), [], "次の日の今日やるは空");
  const b = createTask({ title: "B", status: "todo" }, "human");
  setToday(b.id, true, "human", day2);
  toggleTodayNo(b.id, "human", day2);
  assert.equal(getTask(b.id)!.todayNo, 1, "前の日の番号から続けない");
  // 前の日の旗のまま番号を押すと断る(付け直してから)
  assert.throws(() => toggleTodayNo(a.id, "human", day2), ValidationError);
  // 付け直すと、その日の旗になり、番号は無い
  const again = setToday(a.id, true, "human", day2)!;
  assert.equal(again.todayOn, "2026-12-18");
  assert.equal(again.todayNo, null);
  // 前の日の旗を外しても、その日の番号は動かない
  const c = createTask({ title: "C", status: "todo" }, "human");
  setToday(c.id, true, "human", day1);
  toggleTodayNo(c.id, "human", day1);
  setToday(c.id, false, "human", day2);
  assert.equal(getTask(b.id)!.todayNo, 1);
});

test("付け外しは更新に数えない。付け直しても最初の時刻のまま。済んだ物には付けない", async () => {
  clear();
  const now = at("2026-12-17T08:30:00");
  const t = createTask({ title: "見積を書く", status: "todo" }, "human");
  assert.equal(t.todayOn, null, "起票では付かない");
  const before = getTask(t.id)!;
  const logs = getTaskActivity(t.id).length;
  const first = setToday(t.id, true, "human", now)!;
  setToday(t.id, true, "human", at("2026-12-17T10:00:00"));
  assert.equal(getTask(t.id)!.todayAt, first.todayAt, "付け直しても最初の時刻");
  toggleTodayNo(t.id, "human", now);
  const after = getTask(t.id)!;
  assert.equal(after.updatedAt, before.updatedAt, "更新日時は動かさない");
  assert.equal(getTaskActivity(t.id).length, logs, "履歴に残さない");
  // 済んだ後も旗は残る(何件済んだかに数える)。済んだ物に新しく付けるのは断る
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(todayTasks(now).length, 1);
  const done = createTask({ title: "済んだ物", status: "done" }, "human");
  assert.throws(() => setToday(done.id, true, "human", now), ValidationError);
  // Archive は今日やるに出さない
  updateTask(t.id, { status: "archived" }, "human");
  assert.equal(todayTasks(now).length, 0);
});

test("AIは付け外しできない(関数・REST・update_task のどれでも)。AIは一覧の口も読めない", async () => {
  clear();
  const t = createTask({ title: "AIに頼んだ調べ物", status: "todo", assigneeType: "ai" }, "human");
  assert.throws(() => setToday(t.id, true, AI), ValidationError);
  assert.throws(() => toggleTodayNo(t.id, AI), ValidationError);
  assert.throws(() => clearTodayNos(AI), ValidationError);
  updateTask(t.id, { todayOn: "2026-12-17", todayNo: 1, today: true } as never, AI);
  assert.equal(getTask(t.id)!.todayOn, null, "update_task に欄を混ぜても書かれない");
  process.env.API_TOKEN = "today-1477-route";
  try {
    const ai = { authorization: "Bearer today-1477-route", "x-actor-id": "claude-code:app-dev" };
    assert.equal((await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { today: true }, ai), ctx(t.id))).status, 403);
    assert.equal((await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { todayNo: "toggle" }, ai), ctx(t.id))).status, 403);
    assert.equal((await todayGet(req("GET", "/api/today", undefined, ai))).status, 403);
    assert.equal((await todayPost(req("POST", "/api/today", { clearNumbers: true }, ai))).status, 403);
    assert.equal(getTask(t.id)!.todayOn, null);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("REST: 人間は旗と番号を付け外しできる。形の違う値は断る", async () => {
  clear();
  const t = createTask({ title: "提案を直す", status: "todo" }, "human");
  assert.equal((await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { today: "yes" }), ctx(t.id))).status, 400);
  assert.equal((await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { todayNo: 3 }), ctx(t.id))).status, 400);
  const on = await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { today: true }), ctx(t.id));
  assert.equal(on.status, 200);
  assert.ok(((await on.json()) as { task: { todayOn: string } }).task.todayOn);
  const no = await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { todayNo: "toggle" }), ctx(t.id));
  assert.equal(((await no.json()) as { task: { todayNo: number } }).task.todayNo, 1);
  const list = (await (await todayGet(req("GET", "/api/today"))).json()) as { date: string; tasks: { id: string }[] };
  assert.equal(list.date, todayKey());
  assert.deepEqual(list.tasks.map((x) => x.id), [t.id]);
  assert.equal((await todayPost(req("POST", "/api/today", {}))).status, 400);
  const cleared = (await (await todayPost(req("POST", "/api/today", { clearNumbers: true }))).json()) as { cleared: number };
  assert.equal(cleared.cleared, 1);
  assert.equal(getTask(t.id)!.todayNo, null);
  const off = await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { today: false }), ctx(t.id));
  assert.equal(((await off.json()) as { task: { todayOn: string | null } }).task.todayOn, null);
  // 旗と一緒に送った、ほかの欄も書く
  const both = await patchRoute(req("PATCH", `/api/tasks/${t.id}`, { today: true, priority: 1 }), ctx(t.id));
  assert.equal(both.status, 200);
  assert.equal(getTask(t.id)!.priority, 1);
  assert.ok(getTask(t.id)!.todayOn);
  assert.equal((await patchRoute(req("PATCH", `/api/tasks/nope`, { today: true }), ctx("nope"))).status, 404);
});

test("並び: 番号の順、番号の無い物は旗を付けた順。優先度は効かない", () => {
  const day = "2026-12-17";
  const list = [
    { id: "a", seq: 1, todayOn: day, todayNo: null, todayAt: "2026-12-17T01:00:00Z", priority: 0 },
    { id: "b", seq: 2, todayOn: day, todayNo: 2, todayAt: "2026-12-17T02:00:00Z", priority: 3 },
    { id: "c", seq: 3, todayOn: day, todayNo: null, todayAt: "2026-12-17T00:30:00Z", priority: 3 },
    { id: "d", seq: 4, todayOn: day, todayNo: 1, todayAt: "2026-12-17T03:00:00Z", priority: 3 },
    { id: "e", seq: 5, todayOn: day, todayNo: null, todayAt: "2026-12-17T00:30:00Z", priority: 3 },
  ];
  assert.deepEqual(sortToday(list, day).map((t) => t.id), ["d", "b", "c", "e", "a"]);
});

test("時間の順の食い違い: 番号の順に見て、上の物より早い時刻の行に印", () => {
  const day = "2026-12-17";
  const rows = (spec: [string, number | null, string | null][]) =>
    spec.map(([id, todayNo, time]) => ({ id, todayOn: day, todayNo, timeBlockStart: time ? `${day}T${time}:00` : null }));
  assert.deepEqual([...orderMismatch(rows([["a", 1, "13:00"], ["b", 2, "10:30"], ["c", 3, null], ["d", 4, "20:00"]]), day)], ["b"]);
  assert.deepEqual([...orderMismatch(rows([["a", 1, "10:30"], ["b", 2, "13:00"]]), day)], [], "順なら印なし");
  assert.deepEqual([...orderMismatch(rows([["a", 1, "13:00"], ["b", null, "10:00"]]), day)], [], "番号の無い物は比べない");
  assert.deepEqual([...orderMismatch(rows([["a", 1, "13:00"], ["b", 2, "13:00"]]), day)], [], "同じ時刻は食い違いでない");
  // ほかの日の時間枠は比べない
  const other = [
    { id: "a", todayOn: day, todayNo: 1, timeBlockStart: `${day}T13:00:00` },
    { id: "b", todayOn: day, todayNo: 2, timeBlockStart: "2026-12-18T09:00:00" },
  ];
  assert.deepEqual([...orderMismatch(other, day)], []);
});

test("見積の合計と空き", () => {
  assert.deepEqual(
    estimateTotal([
      { status: "todo", estimateMin: 90 },
      { status: "doing", estimateMin: null },
      { status: "done", estimateMin: 45 },
      { status: "todo", estimateMin: 0 },
    ]),
    { total: 90 + 60 + 60, noEstimate: 2, open: 3 },
    "済んだ物は数えない。見積の無い物は1時間"
  );
  // 11:00 から 22:00 まで。12-13 と 12:30-14:00 は重なるので 2時間。21:30-23:00 は 22時で切る
  assert.equal(freeMinutes(11 * 60, [[12 * 60, 13 * 60], [12 * 60 + 30, 14 * 60], [21 * 60 + 30, 23 * 60]]), 11 * 60 - 120 - 30);
  assert.equal(freeMinutes(11 * 60, [[8 * 60, 10 * 60]]), 11 * 60, "済んだ時間の予定は引かない");
  assert.equal(freeMinutes(22 * 60, []), 0);
  assert.equal(freeMinutes(23 * 60, []), 0);
  assert.equal(freeMinutes(10 * 60, [[11 * 60, 12 * 60], [11 * 60 + 15, 11 * 60 + 30]]), 12 * 60 - 60, "中に入る予定は1回だけ");
  const day = "2026-12-17";
  const list = [
    { id: "meet", status: "todo", timeBlockStart: `${day}T15:00:00`, timeBlockEnd: `${day}T16:00:00` },
    { id: "mine", status: "todo", timeBlockStart: `${day}T10:00:00`, timeBlockEnd: `${day}T11:00:00` },
    { id: "open", status: "todo", timeBlockStart: `${day}T18:00:00`, timeBlockEnd: null },
    // 次の日へまたがる予定は、その日の 24:00 まで(1時間で切らない)
    { id: "late", status: "todo", timeBlockStart: `${day}T22:30:00`, timeBlockEnd: "2026-12-18T01:00:00" },
    { id: "gone", status: "archived", timeBlockStart: `${day}T09:00:00`, timeBlockEnd: `${day}T10:00:00` },
    { id: "fin", status: "done", timeBlockStart: `${day}T09:00:00`, timeBlockEnd: `${day}T10:00:00` },
    { id: "tmr", status: "todo", timeBlockStart: "2026-12-18T09:00:00", timeBlockEnd: "2026-12-18T10:00:00" },
  ];
  assert.deepEqual(busyBlocks(list, day, new Set(["mine"])), [
    [900, 960],
    [1080, 1140],
    [1350, 1440],
  ]);
});
