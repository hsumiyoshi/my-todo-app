/**
 * #1092: もの・こと・人のカードに、関わり方(毎日関わる・間をあけて確かめる・日付が来たら・必要な時だけ)を出す。
 * 人間が「定期的に確かめる物か、日々関わるから意識して確かめる物かを見分けたい。これなんだっけ、もある」と頼んだ。
 * - 関わり方は項目の欄。人間は画面で、AI は item_update で決める
 * - 決めていない項目は、間があれば「間をあけて確かめる」、日付があれば「日付が来たら」と読む
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { todayStr } from "../lib/tasks";
import { setupItems } from "../lib/items/schema";
import { addItem, cleanItemInput, getItem, ItemInputError, listItems, relationOf, updateItem } from "../lib/items/store";
import { registerItemTools } from "../lib/items/mcp";
import { PATCH as patchRoute } from "../app/api/items/[id]/route";
import { POST as addRoute } from "../app/api/items/route";

const clear = () => {
  const db = getDb();
  db.run(sql`DELETE FROM life_items`);
  db.run(sql`DELETE FROM item_links`);
  db.run(sql`DELETE FROM item_marks`);
};

test("カードの印: 決めた関わり方を先に出す。決めていない物は、間、次に日付から読む", () => {
  const dates = [{ label: "誕生日", date: "05-12" }];
  assert.deepEqual(relationOf({ relation: "daily", intervalDays: 30, dates }), { key: "daily", label: "毎日関わる", auto: false }, "決めた物が先");
  assert.deepEqual(relationOf({ relation: null, intervalDays: 30, dates }), { key: "interval", label: "1か月ごとに確かめる", auto: true }, "間は日付より先");
  assert.deepEqual(relationOf({ relation: null, intervalDays: 21, dates: [] }), { key: "interval", label: "21日ごとに確かめる", auto: true });
  assert.deepEqual(relationOf({ relation: null, intervalDays: null, dates }), { key: "dates", label: "日付が来たら", auto: true });
  assert.equal(relationOf({ relation: null, intervalDays: null, dates: [] }), null, "どれも無ければ印を出さない");
  assert.deepEqual(relationOf({ relation: "interval", intervalDays: null, dates: [] }), { key: "interval", label: "間をあけて確かめる", auto: false }, "間が無ければ間を言わない");
  assert.deepEqual(relationOf({ relation: "interval", intervalDays: 7, dates: [] }), { key: "interval", label: "1週ごとに確かめる", auto: false });
  assert.deepEqual(relationOf({ relation: "asNeeded", intervalDays: 14, dates }), { key: "asNeeded", label: "必要な時だけ", auto: false });
  assert.deepEqual(relationOf({ relation: "dates", intervalDays: 14, dates: [] }), { key: "dates", label: "日付が来たら", auto: false });
});

test("送られた関わり方を確かめる: 4つのどれか。空と null で外す。ほかは断る", () => {
  assert.equal(cleanItemInput({ relation: "daily" }, false).relation, "daily");
  assert.equal(cleanItemInput({ relation: "asNeeded" }, false).relation, "asNeeded");
  assert.equal(cleanItemInput({ relation: "" }, false).relation, null);
  assert.equal(cleanItemInput({ relation: null }, false).relation, null);
  assert.equal("relation" in cleanItemInput({ now: "x" }, false), false, "送らなければ触らない");
  for (const bad of ["毎日", "DAILY", 1, ["daily"], "toString"]) {
    assert.throws(
      () => cleanItemInput({ relation: bad }, false),
      (e: unknown) => e instanceof ItemInputError && /関わり方は daily\(毎日関わる\)・interval\(間をあけて確かめる\)・dates\(日付が来たら\)・asNeeded\(必要な時だけ\) のどれかです/.test(e.message),
      String(bad)
    );
  }
});

test("台帳: 足す・直す・外すで残り、一覧に出る。知らない値は決めていない物として読む", () => {
  clear();
  const it = addItem({ name: "母", category: "家族", relation: "daily", intervalDays: 30 }, "human");
  assert.equal(it.relation, "daily");
  assert.equal(updateItem(it.id, { now: "元気" }, "human").relation, "daily", "ほかの欄を直しても残る");
  assert.equal(updateItem(it.id, { relation: "asNeeded" }, "human").relation, "asNeeded");
  assert.equal(listItems(todayStr())[0].relation, "asNeeded");
  assert.equal(updateItem(it.id, { relation: "" }, "human").relation, null, "空で外す");
  assert.equal(relationOf(getItem(it.id)!)?.label, "1か月ごとに確かめる", "外すと間から読む");
  getDb().run(sql`UPDATE life_items SET relation = 'weekly' WHERE id = ${it.id}`);
  assert.equal(getItem(it.id)!.relation, null);
  assert.equal(addItem({ name: "車" }, "human").relation, null, "足す時に送らなければ決めていない");
});

test("前からある表には、関わり方の欄を足す。前の項目は残り、決めていない物になる", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE life_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT, kind TEXT, what TEXT, want TEXT, measure TEXT, now TEXT,
    interval_days INTEGER, next_move TEXT, refs TEXT NOT NULL DEFAULT '[]', dates TEXT NOT NULL DEFAULT '[]', fields TEXT NOT NULL DEFAULT '[]',
    plan TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'active', rest_until TEXT, skip_date TEXT,
    created_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)`);
  db.exec("INSERT INTO life_items (name, created_at, created_by, updated_at, updated_by) VALUES ('母', 'x', 'human', 'x', 'human')");
  setupItems(db);
  setupItems(db);
  assert.deepEqual(db.prepare("SELECT name, relation FROM life_items").all(), [{ name: "母", relation: null }]);
  db.close();
});

test("AI は item_update で関わり方を決め、空文字で外す。読めない値は断る", async () => {
  clear();
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>>();
  const shapes = new Map<string, Record<string, { description?: string }>>();
  const server = {
    registerTool: (name: string, meta: { inputSchema: Record<string, { description?: string }> }, fn: never) => (tools.set(name, fn), shapes.set(name, meta.inputSchema)),
  };
  registerItemTools(server as never, { actor: () => "ai:claude-code:private", today: todayStr });
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await tools.get(name)!(args);
    return r.isError ? { error: r.content[0].text } : (JSON.parse(r.content[0].text) as { item: { id: number; relation: string | null } });
  };
  assert.match(String(shapes.get("item_update")!.relation.description), /daily=毎日関わる.*空文字で外す/);
  const added = (await call("item_add", { name: "父", relation: "daily" })) as { item: { id: number; relation: string } };
  assert.equal(added.item.relation, "daily");
  const id = added.item.id;
  assert.equal(((await call("item_update", { id, relation: "dates" })) as { item: { relation: string } }).item.relation, "dates");
  assert.equal(((await call("item_update", { id, now: "元気" })) as { item: { relation: string } }).item.relation, "dates", "送らなければ触らない");
  assert.equal(((await call("item_update", { id, relation: "" })) as { item: { relation: null } }).item.relation, null);
  assert.match(String(((await call("item_update", { id, relation: "often" })) as { error: string }).error), /関わり方は daily/);
});

test("人間の画面: 足す時と直す時に関わり方を送れる。読めない値は 400", async () => {
  clear();
  const req = (method: string, url: string, body?: unknown) =>
    new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ctx = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
  const created = (await (await addRoute(req("POST", "/api/items", { name: "母", relation: "daily" }))).json()) as { item: { id: number; relation: string } };
  assert.equal(created.item.relation, "daily");
  const id = created.item.id;
  const patched = (await (await patchRoute(req("PATCH", `/api/items/${id}`, { relation: "interval", intervalDays: 14 }), ctx(id))).json()) as {
    item: { relation: string };
  };
  assert.equal(patched.item.relation, "interval");
  assert.equal((await patchRoute(req("PATCH", `/api/items/${id}`, { relation: "everyday" }), ctx(id))).status, 400);
  assert.equal(getItem(id)!.relation, "interval", "断った時は変えない");
});
