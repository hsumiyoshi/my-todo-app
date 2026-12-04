/**
 * #893: もの・こと・人。暮らしの項目から計画を立て、タスクを起こす。
 * - 項目とタスクを、はっきり結び付ける(題名とタグの決まりで拾う形はやめた。人間が決めた)
 * - 結び付いたタスクとやったの記録から、最後に関わった日・次の日付・間が空いているかを数える
 * - 週の見直しの選択(動かす・寝かせる・外す・準備する・今回は何もしない)は、人間が画面で選ぶ
 * - どの AI も読み書きできる(人間が決めた)。消すのは人間だけ
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, deleteTask, getTask, todayStr, updateTask } from "../lib/tasks";
import { setupItems } from "../lib/items/schema";
import {
  addItem,
  addMark,
  deleteItem,
  deleteMark,
  getItem,
  itemChoices,
  itemDetail,
  itemOfTask,
  linkTask,
  listItems,
  nextAnnual,
  reviewItem,
  startStepTask,
  updateItem,
  viewOf,
  wakeRested,
  categoryOrder,
  type LifeItem,
  type LinkedTask,
} from "../lib/items/store";
import { registerItemTools } from "../lib/items/mcp";
import { GET as listRoute, POST as addRoute } from "../app/api/items/route";
import { DELETE as deleteRoute, GET as getRoute, PATCH as patchRoute } from "../app/api/items/[id]/route";
import { POST as markRoute } from "../app/api/items/[id]/marks/route";
import { POST as reviewRoute } from "../app/api/items/[id]/review/route";
import { POST as stepRoute } from "../app/api/items/[id]/steps/route";
import { GET as linkGet, PUT as linkPut } from "../app/api/items/link/route";

const PRIV = "ai:claude-code:private";
const clear = () => {
  const db = getDb();
  db.run(sql`DELETE FROM life_items`);
  db.run(sql`DELETE FROM item_links`);
  db.run(sql`DELETE FROM item_marks`);
};
const task = (title: string, extra: Record<string, unknown> = {}) => createTask({ title, status: "todo", ...extra }, "human");

test("表は何度作っても同じ。前の項目は残る", () => {
  const db = new Database(":memory:");
  setupItems(db);
  db.exec("INSERT INTO life_items (name, created_at, created_by, updated_at, updated_by) VALUES ('母', 'x', 'human', 'x', 'human')");
  setupItems(db);
  assert.deepEqual(db.prepare("SELECT name, state, refs, plan FROM life_items").all(), [{ name: "母", state: "active", refs: "[]", plan: "[]" }]);
  db.close();
});

test("足す: 名前が要る。分類と型は1行。日付はその日か毎年。段取りは5つまで", () => {
  clear();
  const it = addItem(
    {
      name: " 英語 ",
      category: " 自分 ",
      kind: "学び\n",
      want: "旅先で困らない",
      measure: "英語で30分話せる",
      intervalDays: "14",
      dates: [{ label: "試験", date: "2027-03-01" }, { label: "始めた日", date: "02-29" }],
      fields: [{ label: "教材", value: "単語帳" }],
      plan: ["単語帳を1冊やる", { text: "話す練習を週1回" }],
      refs: ["https://example.com/eng"],
    },
    PRIV
  );
  assert.deepEqual(
    [it.name, it.category, it.kind, it.intervalDays, it.dates.length, it.fields[0].value, it.plan.map((s) => s.text), it.plan[0].taskId, it.refs, it.state, it.createdBy],
    ["英語", "自分", "学び", 14, 2, "単語帳", ["単語帳を1冊やる", "話す練習を週1回"], null, ["https://example.com/eng"], "active", PRIV]
  );
  for (const [raw, re] of [
    [{}, /名前を書いて/],
    [{ name: "x", dates: [{ label: "誕生日", date: "2026-02-30" }] }, /「誕生日」の日付は YYYY-MM-DD/],
    [{ name: "x", dates: [{ label: "誕生日", date: "13-01" }] }, /MM-DD\(毎年\)/],
    [{ name: "x", dates: [{ label: "", date: "05-12" }] }, /日付の名前/],
    [{ name: "x", plan: ["1", "2", "3", "4", "5", "6"] }, /段取りは5個まで/],
    [{ name: "x", intervalDays: 0 }, /間は1〜3650の日数/],
    [{ name: "x", intervalDays: 2.5 }, /間は1〜3650/],
    [{ name: "x", state: "gone" }, /状態は active\(見ている\)/],
    [{ name: "x", refs: "https://a" }, /資料は並び/],
    [{ name: "あ".repeat(61) }, /名前は60字まで/],
  ] as const)
    assert.throws(() => addItem(raw, "human"), re, JSON.stringify(raw));
  assert.equal(listItems(todayStr()).length, 1, "断った物は足さない");
  const one = addItem({ name: "家", category: "住まい\nと物", kind: "物\t 手入れ" }, "human");
  assert.deepEqual([one.category, one.kind], ["住まい と物", "物 手入れ"], "見出しに使う分類と型は、中の改行も1行にする");
});

test("毎年の日: 今日以降の次の回。2月29日は、無い年は2月28日", () => {
  assert.equal(nextAnnual("05-12", "2026-11-27"), "2027-05-12");
  assert.equal(nextAnnual("12-01", "2026-11-27"), "2026-12-01");
  assert.equal(nextAnnual("11-27", "2026-11-27"), "2026-11-27", "今日はその回");
  assert.equal(nextAnnual("02-29", "2026-11-27"), "2027-02-28");
  assert.equal(nextAnnual("02-29", "2027-11-27"), "2028-02-29");
});

const base = (extra: Partial<LifeItem> = {}): LifeItem => ({
  id: 1,
  name: "母",
  category: "家族",
  kind: "人",
  what: null,
  want: null,
  measure: null,
  now: null,
  intervalDays: null,
  relation: null,
  nextMove: null,
  refs: [],
  dates: [],
  fields: [],
  plan: [],
  state: "active",
  restUntil: null,
  skipDate: null,
  createdAt: "2026-10-01T03:00:00.000Z",
  createdBy: "human",
  updatedAt: "2026-10-01T03:00:00.000Z",
  updatedBy: "human",
  ...extra,
});
const lt = (extra: Partial<LinkedTask>): LinkedTask => ({ id: "t", seq: 1, title: "電話する", status: "todo", dueDate: null, scheduledDate: null, createdOn: "2026-11-01", completedOn: null, ...extra });
const TODAY = "2026-11-27";

test("最後に関わった日: タスクの作った日・終えた日と、やった日の一番新しい日。先の日付は数えない", () => {
  const v = viewOf(base(), [lt({ createdOn: "2026-11-01", completedOn: "2026-11-20", status: "done" }), lt({ id: "b", createdOn: "2026-11-10" })], ["2026-11-15", "2026-12-01"], TODAY);
  assert.equal(v.lastTouched, "2026-11-20");
  assert.equal(viewOf(base(), [], [], TODAY).lastTouched, null);
  assert.equal(v.openTasks, 1);
});

test("次の日付: 開いているタスクの締切(無ければ予定日)と、項目の日付のうち、一番早い日", () => {
  const dates = [{ label: "誕生日", date: "05-12" }, { label: "車検", date: "2026-12-20" }, { label: "済んだ日", date: "2026-11-01" }];
  const v = viewOf(base({ dates }), [lt({ id: "a", dueDate: "2026-12-30" }), lt({ id: "b", scheduledDate: "2026-12-10" }), lt({ id: "c", dueDate: "2026-12-01", status: "done" })], [], TODAY);
  assert.deepEqual(v.next, { date: "2026-12-10", label: "電話する", taskId: "b" }, "終えたタスクは数えない");
  assert.equal(v.soon, true, "14日の内");
  const only = viewOf(base({ dates }), [], [], TODAY);
  assert.deepEqual(only.next, { date: "2026-12-20", label: "車検", taskId: null }, "過ぎたその日は出さない");
  assert.equal(only.soon, false, "23日先は近くない");
  // 遅れているタスクは、過ぎていても出す
  assert.deepEqual(viewOf(base(), [lt({ dueDate: "2026-11-20" })], [], TODAY).next?.date, "2026-11-20");
  assert.equal(viewOf(base(), [lt({ dueDate: "2026-11-20" })], [], TODAY).soon, true);
  // 今回は何もしない: その日は出さない。毎年の日は次の年の回
  assert.equal(viewOf(base({ dates: [{ label: "車検", date: "2026-12-01" }], skipDate: "2026-12-01" }), [], [], TODAY).next, null);
  assert.equal(viewOf(base({ dates: [{ label: "誕生日", date: "12-01" }], skipDate: "2026-12-01" }), [], [], TODAY).next?.date, "2027-12-01");
  assert.equal(viewOf(base({ dates: [{ label: "誕生日", date: "12-01" }], state: "dropped" }), [], [], TODAY).soon, false, "外した物は近いに出さない");
});

test("間が空いている: 見ている項目で、最後に関わった日(無ければ作った日)から間を越えた日数。寝かせる期限の日までは出さない", () => {
  assert.equal(viewOf(base({ intervalDays: 14 }), [lt({ createdOn: "2026-11-01" })], [], TODAY).overdueDays, 12);
  assert.equal(viewOf(base({ intervalDays: 30 }), [lt({ createdOn: "2026-11-01" })], [], TODAY).overdueDays, null, "まだ間の内");
  assert.equal(viewOf(base({ intervalDays: 26 }), [lt({ createdOn: "2026-11-01" })], [], TODAY).overdueDays, null, "ちょうど間の日は、まだ越えていない");
  assert.equal(viewOf(base({ intervalDays: 30 }), [], [], TODAY).overdueDays, 27, "関わっていなければ、作った日から数える");
  assert.equal(viewOf(base({ intervalDays: 14, restUntil: "2026-11-27" }), [], [], TODAY).overdueDays, null, "寝かせる期限の日まで出さない");
  assert.equal(viewOf(base({ intervalDays: 14, restUntil: "2026-11-26" }), [], [], TODAY).overdueDays, 43);
  assert.equal(viewOf(base({ intervalDays: 14, state: "resting" }), [], [], TODAY).overdueDays, null);
  assert.equal(viewOf(base({ intervalDays: 14, state: "dropped" }), [], [], TODAY).overdueDays, null);
  assert.equal(viewOf(base(), [], [], TODAY).overdueDays, null, "間の無い物は出さない");
});

test("結び付け: 番号・#番号・id で結ぶ。付け替える・外す。消したタスクは数えない", () => {
  clear();
  const a = addItem({ name: "母", category: "家族" }, "human");
  const b = addItem({ name: "父", category: "家族" }, "human");
  const t = task("I893 母に電話");
  assert.deepEqual(linkTask(`#${t.seq}`, a.id, PRIV), { taskId: t.id, itemId: a.id });
  assert.deepEqual(itemOfTask(t.id), { id: a.id, name: "母" });
  linkTask(t.seq, b.id, "human");
  assert.deepEqual(itemOfTask(t.id), { id: b.id, name: "父" }, "1つのタスクは1つの項目");
  linkTask(t.id, null, "human");
  assert.equal(itemOfTask(t.id), null);
  assert.throws(() => linkTask("#99999999", a.id, "human"), /タスク #99999999 が見つかりません/);
  assert.throws(() => linkTask(t.id, 99999, "human"), /項目 99999 が見つかりません/);
  const gone = task("I893 消すタスク");
  linkTask(gone.id, a.id, "human");
  deleteTask(gone.id, "human");
  assert.equal(itemDetail(a.id, todayStr())!.tasks.length, 0, "消したタスクは出さない");
});

test("結び付いたタスクで、最後に関わった日と次の日付が動く", () => {
  clear();
  const today = todayStr();
  const it = addItem({ name: "猫", category: "家族", intervalDays: 30 }, "human");
  assert.equal(listItems(today)[0].lastTouched, null);
  const t = task("I893 猫の予防接種", { dueDate: "2099-01-10" });
  linkTask(t.id, it.id, "human");
  let v = listItems(today)[0];
  assert.deepEqual([v.lastTouched, v.next?.date, v.next?.taskId, v.openTasks], [today, "2099-01-10", t.id, 1]);
  updateTask(t.id, { status: "done" }, "human");
  v = listItems(today)[0];
  assert.deepEqual([v.lastTouched, v.next, v.openTasks], [today, null, 0], "終えたタスクは次の日付から外れる");
});

test("段取りからタスクを起こす: 項目に結び付き、段取りに番号が残る。2度目は起こさない。趣味は hobby", () => {
  clear();
  const it = addItem({ name: "英語", category: "自分", plan: ["単語帳を1冊やる", "話す練習"] }, "human");
  const r = startStepTask(it.id, 1, "human");
  assert.equal(r.existing, false);
  const t = getTask(r.taskId)!;
  assert.deepEqual([t.title, t.status, t.project, t.assigneeType], ["話す練習", "todo", "private", "human"]);
  assert.equal(itemOfTask(t.id)?.id, it.id);
  assert.equal(getItem(it.id)!.plan[1].taskId, t.id);
  assert.deepEqual(startStepTask(it.id, 1, "human"), { task: null, taskId: t.id, existing: true });
  assert.throws(() => startStepTask(it.id, 5, "human"), /段取り 6 が見つかりません/);
  const hobby = addItem({ name: "釣り", category: "趣味", plan: ["竿を直す"] }, "human");
  assert.equal(getTask(startStepTask(hobby.id, 0, "human").taskId)!.project, "hobby");
  // 段取りを直しても、台帳に有るタスクの番号は残り、無い番号は外す
  const n = updateItem(it.id, { plan: [{ text: "単語帳", taskId: "no-such" }, { text: "話す練習(週1)", taskId: t.id }] }, "human");
  assert.deepEqual(n.plan.map((s) => s.taskId), [null, t.id]);
});

test("やった: 日付だけ残す。先の日付は断る。押し間違いは消せる", () => {
  clear();
  const today = todayStr();
  const it = addItem({ name: "掃除", category: "住まいと物", intervalDays: 7 }, "human");
  const m = addMark(it.id, { note: " 窓も " }, "human", today);
  assert.deepEqual([m.onDate, m.note], [today, "窓も"]);
  assert.equal(listItems(today)[0].lastTouched, today);
  assert.throws(() => addMark(it.id, { date: "2999-01-01" }, "human", today), /先の日付は書けません/);
  assert.throws(() => addMark(it.id, { date: "1/2" }, "human", today), /YYYY-MM-DD/);
  assert.equal(deleteMark(it.id, m.id), true);
  assert.equal(listItems(today)[0].lastTouched, null);
});

test("週の見直し: 動かす・寝かせる・外す・戻す・準備する・今回は何もしない", () => {
  clear();
  const today = todayStr();
  const it = addItem({ name: "友だちA", category: "人づきあい", intervalDays: 30, nextMove: "I893 ご飯に誘う" }, "human");
  getDb().run(sql`UPDATE life_items SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ${it.id}`);
  assert.ok(listItems(today)[0].overdueDays! > 0, "間が空いている");
  const moved = reviewItem(it.id, "move", "human", today);
  assert.equal(moved.task?.title, "I893 ご飯に誘う");
  assert.equal(itemOfTask(moved.task!.id)?.id, it.id);
  assert.equal(moved.item.overdueDays, null, "タスクを起こした日が、関わった日になる");
  const quiet = addItem({ name: "古い友だち", intervalDays: 14 }, "human");
  getDb().run(sql`UPDATE life_items SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ${quiet.id}`);
  const rested = reviewItem(quiet.id, "rest", "human", today).item;
  assert.equal(rested.state, "resting");
  assert.equal(rested.overdueDays, null);
  // 寝かせる期限が過ぎると、見ている物に戻る
  assert.equal(wakeRested(rested.restUntil!), 0, "期限の日は、まだ寝かせる");
  const later = new Date(Date.parse(`${rested.restUntil}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  assert.equal(wakeRested(later), 1);
  assert.equal(getItem(quiet.id)!.state, "active");
  assert.equal(reviewItem(quiet.id, "drop", "human", today).item.state, "dropped");
  assert.ok(!itemChoices().some((c) => c.id === quiet.id), "外した物はタスクの画面で選べない");
  assert.ok(!listItems(today).some((x) => x.id === quiet.id) && listItems(today, { includeDropped: true }).some((x) => x.id === quiet.id));
  assert.equal(reviewItem(quiet.id, "restore", "human", today).item.state, "active");
  // 画面や道具で「見ている」に戻した時も、寝かせる期限を外す
  reviewItem(quiet.id, "rest", "human", today);
  const back = updateItem(quiet.id, { state: "active" }, PRIV);
  assert.deepEqual([back.state, back.restUntil], ["active", null]);
  // 日付が近い物
  const near = new Date(Date.parse(`${today}T00:00:00Z`) + 5 * 86_400_000).toISOString().slice(0, 10);
  const bd = addItem({ name: "姪", category: "家族", dates: [{ label: "誕生日", date: near.slice(5) }] }, "human");
  const prep = reviewItem(bd.id, "prepare", "human", today);
  assert.deepEqual([prep.task?.title, prep.task?.dueDate], ["姪: 誕生日の準備", near]);
  // 準備のタスクが一番早い日になったので、もう一度は選べない(タスクを開く)
  assert.throws(() => reviewItem(bd.id, "prepare", "human", today), /項目の日付.*が近い時に選べます/);
  const bd2 = addItem({ name: "甥", category: "家族", dates: [{ label: "誕生日", date: near.slice(5) }] }, "human");
  const skipped = reviewItem(bd2.id, "skip", "human", today).item;
  assert.equal(skipped.skipDate, near);
  assert.equal(skipped.soon, false, "今回は何もしないと、近い物から外れる");
  assert.throws(() => reviewItem(bd2.id, "explode", "human", today), /選び方が読めません/);
});

test("消す: 結び付きとやったの記録も消す。タスクは残る", () => {
  clear();
  const it = addItem({ name: "古い車" }, "human");
  const t = task("I893 車を売る");
  linkTask(t.id, it.id, "human");
  addMark(it.id, {}, "human", todayStr());
  assert.equal(deleteItem(it.id), true);
  assert.equal(getItem(it.id), null);
  assert.equal(itemOfTask(t.id), null);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM item_links WHERE task_id = ${t.id}`)!.n, 0, "結び付きの行も消す");
  assert.ok(getTask(t.id), "タスクは消さない");
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM item_marks WHERE item_id = ${it.id}`)!.n, 0);
});

test("MCP: どの AI も読み書きできる。snake_case で足し・直し・結び付け・やったを残す。消す道具は無い", async () => {
  clear();
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>>();
  const descs = new Map<string, string>();
  const server = { registerTool: (name: string, meta: { description: string }, fn: never) => (tools.set(name, fn), descs.set(name, meta.description)) };
  const call = async (actor: string, name: string, args: Record<string, unknown> = {}) => {
    tools.clear();
    registerItemTools(server as never, { actor: () => actor, today: todayStr });
    const r = await tools.get(name)!(args);
    return r.isError ? { error: r.content[0].text } : (JSON.parse(r.content[0].text) as Record<string, unknown>);
  };
  registerItemTools(server as never, { actor: () => PRIV, today: todayStr });
  assert.deepEqual([...tools.keys()].sort(), ["item_add", "item_get", "item_link", "item_list", "item_mark", "item_update"]);
  assert.match(descs.get("item_list")!, /題名やタグの決まりで拾う形はやめた/);
  const added = (await call(PRIV, "item_add", {
    name: "英語",
    category: "自分",
    interval_days: 14,
    next_move: "単語帳を開く",
    dates: [{ label: "試験", date: "2099-03-01" }],
    plan: [{ text: "単語帳を1冊やる" }],
  })) as { item: { id: number; intervalDays: number; nextMove: string; createdBy: string } };
  assert.deepEqual([added.item.intervalDays, added.item.nextMove, added.item.createdBy], [14, "単語帳を開く", PRIV]);
  const id = added.item.id;
  const step = startStepTask(id, 0, "human");
  const t = task("I893 英語の本を買う");
  assert.deepEqual(await call(PRIV, "item_link", { task_id: String(t.seq), item_id: id }), { taskId: t.id, itemId: id });
  const got = (await call("ai:claude-code:haruki", "item_get", { id })) as { item: { plan: { taskId: string }[] }; tasks: { id: string }[] };
  assert.equal(got.tasks.length, 2, "ほかの AI も読める");
  const upd = (await call(PRIV, "item_update", { id, interval_days: 0, plan: [{ text: "単語帳を1冊やる", task_id: step.taskId }, { text: "話す" }] })) as {
    item: { intervalDays: number | null; plan: { taskId: string | null }[] };
  };
  assert.deepEqual([upd.item.intervalDays, upd.item.plan.map((s) => s.taskId)], [null, [step.taskId, null]], "0 で間を外す・task_id を送れば結び付きは残る");
  const mark = (await call(PRIV, "item_mark", { item_id: id, note: "単語帳を10ページ" })) as { mark: { onDate: string } };
  assert.equal(mark.mark.onDate, todayStr());
  const list = (await call("ai:claude-code:app-dev", "item_list")) as { items: { id: number; lastTouched: string; openTasks: number }[] };
  assert.deepEqual([list.items[0].id, list.items[0].lastTouched, list.items[0].openTasks], [id, todayStr(), 2]);
  assert.deepEqual(await call(PRIV, "item_link", { task_id: t.id }), { taskId: t.id, itemId: null }, "item_id を送らないと外す");
  assert.match(String((await call(PRIV, "item_get", { id: 99999 })).error), /見つかりません/);
  assert.match(String((await call(PRIV, "item_mark", { item_id: id, date: "2999-01-01" })).error), /先の日付/);
});

test("画面の口は人間だけ。一覧・足す・直す・やった・見直し・段取り・結び付け・消す", async () => {
  clear();
  const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ctx = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });
  const created = await addRoute(req("POST", "/api/items", { name: "母", category: "家族", plan: ["電話する"] }));
  assert.equal(created.status, 200);
  const id = ((await created.json()) as { item: { id: number } }).item.id;
  assert.equal((await addRoute(req("POST", "/api/items", { category: "家族" }))).status, 400);
  const listed = (await (await listRoute(req("GET", "/api/items"))).json()) as { items: { name: string }[]; today: string };
  assert.deepEqual([listed.items.map((x) => x.name), listed.today], [["母"], todayStr()]);
  const choices = (await (await listRoute(req("GET", "/api/items?choices=1"))).json()) as { items: { id: number; name: string; category: string }[] };
  assert.deepEqual(choices.items, [{ id, name: "母", category: "家族" }]);
  const patched = (await (await patchRoute(req("PATCH", `/api/items/${id}`, { now: "元気", intervalDays: 14 }), ctx(id))).json()) as { item: { now: string; intervalDays: number } };
  assert.deepEqual([patched.item.now, patched.item.intervalDays], ["元気", 14]);
  assert.equal((await patchRoute(req("PATCH", "/api/items/99999", { now: "x" }), ctx(99999))).status, 404);
  assert.equal((await patchRoute(req("PATCH", `/api/items/${id}`, { intervalDays: -1 }), ctx(id))).status, 400);
  assert.equal((await markRoute(req("POST", `/api/items/${id}/marks`, {}), ctx(id))).status, 200);
  const step = (await (await stepRoute(req("POST", `/api/items/${id}/steps`, { index: 0 }), ctx(id))).json()) as { taskId: string };
  assert.equal(itemOfTask(step.taskId)?.id, id);
  assert.equal((await stepRoute(req("POST", `/api/items/${id}/steps`, { index: "0" }), ctx(id))).status, 400);
  assert.equal((await reviewRoute(req("POST", `/api/items/${id}/review`, { action: "drop" }), ctx(id))).status, 200);
  assert.equal(getItem(id)!.state, "dropped");
  const t = task("I893 画面から結ぶ");
  const linked = (await (await linkPut(req("PUT", "/api/items/link", { taskId: t.id, itemId: id }))).json()) as { item: { id: number; name: string } };
  assert.deepEqual(linked.item, { id, name: "母" });
  assert.deepEqual(((await (await linkGet(req("GET", `/api/items/link?task=${t.id}`))).json()) as { item: unknown }).item, { id, name: "母" });
  assert.equal((await linkPut(req("PUT", "/api/items/link", { taskId: t.id, itemId: "1" }))).status, 400);
  assert.equal((await linkPut(req("PUT", "/api/items/link", { taskId: t.id, itemId: null }))).status, 200);
  assert.equal(itemOfTask(t.id), null);
  const detail = (await (await getRoute(req("GET", `/api/items/${id}`), ctx(id))).json()) as { tasks: unknown[]; marks: unknown[] };
  assert.deepEqual([detail.tasks.length, detail.marks.length], [1, 1]);
  process.env.API_TOKEN = "items-893-route";
  try {
    const ai = { authorization: "Bearer items-893-route", "x-actor-id": "claude-code:private" };
    assert.equal((await listRoute(req("GET", "/api/items", undefined, ai))).status, 403, "AI は MCP を使う");
    assert.equal((await deleteRoute(req("DELETE", `/api/items/${id}`, undefined, ai), ctx(id))).status, 403, "AI は消せない");
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal((await deleteRoute(req("DELETE", `/api/items/${id}`), ctx(id))).status, 200);
  assert.equal((await deleteRoute(req("DELETE", `/api/items/${id}`), ctx(id))).status, 404);
});

test("分類の並び: 決まった分類は決まった順、ほかの名前は後ろ、分類の無い物は最後", () => {
  const cats = [null, "趣味", "旅", "自分", "家族", "あそび"];
  assert.deepEqual([...cats].sort(categoryOrder), ["自分", "家族", "趣味", "あそび", "旅", null]);
  clear();
  for (const [name, category] of [["X1", null], ["X2", "趣味"], ["X3", "自分"]] as const) addItem({ name, category }, "human");
  assert.deepEqual(listItems(todayStr()).map((x) => x.name), ["X3", "X2", "X1"]);
  assert.deepEqual(itemChoices().map((x) => x.name), ["X3", "X2", "X1"]);
});
