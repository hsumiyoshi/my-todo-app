/**
 * #1018: 事業AI が、ブックマークを日々のやり取りに合わせて新しく保てるようにする(本人の頼み #1017 から)。
 * - A: 作業用の子(親の名前-札)も、親と前の子が足したブックマークを読み・直せる。今は子が名前を親に替えて直していた
 * - B: complete_task の返り値に、そのタスクに結び付いたブックマークを出す。出し直したページの状態が古いまま残った
 * - C: 棚の入口のカードを、棚の先頭に置ける
 * - D: いまの状態を書いた日を持ち、14日より古ければカードに印を付ける
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { aiFamilyRoot, setAiAlias } from "../lib/aliases";
import { createTask } from "../lib/tasks";
import { setupBookmarks } from "../lib/bookmarks/schema";
import { addBookmark, bookmarksForTask, getBookmark, listBookmarks, ownsBookmark, updateBookmark } from "../lib/bookmarks/store";
import { registerBookmarkTools } from "../lib/bookmarks/mcp";
import { PATCH as patchRoute } from "../app/api/bookmarks/[id]/route";
import { groupByShelf, isStateStale, stateDay } from "../components/bookmarkShelves";
import { addDays } from "../components/dates";

const BIZ = "ai:claude-code:haruki";
const KID = "ai:claude-code:haruki-w1017";
const OLD_KID = "ai:claude-code:haruki-w1015";
const DEV = "ai:claude-code:app-dev";
const OTHER = "ai:claude-code:private";
const clear = () => getDb().run(sql`DELETE FROM bookmarks`);

type ToolResult = { isError?: boolean; content: { text: string }[] };
const tools = new Map<string, (a: Record<string, unknown>) => Promise<ToolResult>>();
const server = { registerTool: (name: string, _meta: unknown, fn: never) => tools.set(name, fn) };
const call = async (actor: string, name: string, args: Record<string, unknown> = {}) => {
  tools.clear();
  registerBookmarkTools(server as never, { actor: () => actor });
  const r = await tools.get(name)!(args);
  return r.isError ? { error: r.content[0].text } : (JSON.parse(r.content[0].text) as Record<string, unknown>);
};

test("家族の親: 子(親-札)と孫(親-札-札)は、呼び名の表にある親へ戻る。- を含むだけの名前は、別の AI の子にしない", () => {
  assert.equal(aiFamilyRoot(KID), BIZ);
  assert.equal(aiFamilyRoot(`${KID}-x`), BIZ, "孫も、表にある一番長い名前へ戻る");
  assert.equal(aiFamilyRoot(BIZ), BIZ);
  assert.equal(aiFamilyRoot(DEV), DEV, "claude-code:app-dev は、claude-code:app の子ではない");
  assert.equal(aiFamilyRoot("ai:claude-code:app-dev-work"), DEV, "開発AI の子は、開発AI へ戻る");
  assert.equal(aiFamilyRoot("ai:claude-code:harukix"), "ai:claude-code:harukix", "名前の頭が同じだけで - の無い物は別の AI");
  assert.equal(aiFamilyRoot("ai:claude-code:haruki-"), "ai:claude-code:haruki-", "札の無い - は子ではない");
  assert.equal(aiFamilyRoot("ai:someone-w1"), "ai:someone-w1", "表に無い名前の子は、自分のまま");
  assert.equal(aiFamilyRoot("human"), "human");
  assert.equal(aiFamilyRoot("xx:claude-code:haruki-w1"), "xx:claude-code:haruki-w1", "ai: で始まらない名前は、AI の家族にしない");
  // 人間が呼び名を付けた AI の子も戻る。呼び名を外しても(空文字)、親として認める
  setAiAlias("claude-code:kakei", "家計AI");
  assert.equal(aiFamilyRoot("ai:claude-code:kakei-w3"), "ai:claude-code:kakei");
  setAiAlias("claude-code:kakei", "");
  assert.equal(aiFamilyRoot("ai:claude-code:kakei-w3"), "ai:claude-code:kakei", "呼び名を外しても、表にある名前は親");
  // 表にある名前は、それ自体が1つの AI。頭の名前(claude-code:app)が表に増えても、claude-code:app-dev はその子にならない
  setAiAlias("claude-code:app", "仮のAI");
  assert.equal(aiFamilyRoot(DEV), DEV, "表にある自分の名前が先");
  assert.equal(aiFamilyRoot("ai:claude-code:app-dev-work"), DEV, "子は、表にある一番長い名前へ戻る");
  getDb().run(sql`DELETE FROM meta WHERE key = 'ai_aliases'`);
});

test("A: 子は、親と前の子が足した物を読み・直せる。直した記録は子の名前のまま。ほかの AI と似た名前は触れない", () => {
  clear();
  const parent = addBookmark({ title: "親の入口", url: "https://p.example", state: "11/29 の今" }, BIZ).bookmark;
  const older = addBookmark({ title: "前の子のページ", url: "https://o.example" }, OLD_KID).bookmark;
  addBookmark({ title: "私用", url: "https://x.example" }, OTHER);
  addBookmark({ title: "似た名前", url: "https://s.example" }, "ai:claude-code:harukix");
  addBookmark({ title: "人間の物", url: "https://h.example" }, "human");
  assert.deepEqual(listBookmarks({ owner: KID }).map((b) => b.title).sort(), ["前の子のページ", "親の入口"]);
  assert.deepEqual(listBookmarks({ owner: BIZ }).map((b) => b.title).sort(), ["前の子のページ", "親の入口"], "親の見え方は今までどおり");
  const fixed = updateBookmark(parent.id, { state: "11/30 の結果を載せた" }, KID, { owner: KID });
  assert.equal(fixed.state, "11/30 の結果を載せた");
  assert.equal(fixed.updatedBy, KID, "名前を親に替えずに直せる");
  assert.equal(updateBookmark(older.id, { shelf: "ロボット" }, KID, { owner: KID }).shelf, "ロボット", "前の子の物も直せる");
  assert.throws(() => updateBookmark(parent.id, { state: "x" }, OTHER, { owner: OTHER }), /見つかりません/);
  assert.throws(() => updateBookmark(parent.id, { state: "x" }, "ai:claude-code:harukix", { owner: "ai:claude-code:harukix" }), /見つかりません/);
  assert.equal(getBookmark(parent.id, KID)?.id, parent.id);
  assert.equal(getBookmark(parent.id, OTHER), null);
  assert.equal(ownsBookmark(BIZ, KID), true);
  assert.equal(ownsBookmark(OTHER, KID), false);
  assert.equal(ownsBookmark("human", KID), false, "人間が足した物は、AI の家族の物ではない");
  assert.equal(ownsBookmark(OTHER), true, "owner を渡さない(人間の画面)なら、全部");
});

test("A: MCP でも、子から親の物が返り、直せる。同じ URL を子が足すと、親の物の中身を返す", async () => {
  clear();
  const added = (await call(BIZ, "bookmark_add", { title: "構成の図鑑", url: "https://claude.ai/artifact/z1018", state: "古い" })) as { bookmark: { id: number } };
  const list = (await call(KID, "bookmark_list")) as { bookmarks: { id: number; stateAt: string | null }[] };
  assert.deepEqual(list.bookmarks.map((b) => b.id), [added.bookmark.id]);
  assert.ok(list.bookmarks[0].stateAt, "状態を書いた時刻も返す");
  const fixed = (await call(KID, "bookmark_update", { id: added.bookmark.id, state: "新しい" })) as { bookmark: { state: string; updatedBy: string } };
  assert.equal(fixed.bookmark.state, "新しい");
  assert.equal(fixed.bookmark.updatedBy, KID);
  const again = (await call(KID, "bookmark_add", { title: "x", url: "https://claude.ai/artifact/z1018" })) as { existing: boolean; bookmark?: { title: string } };
  assert.equal(again.existing, true);
  assert.equal(again.bookmark?.title, "構成の図鑑", "家族の物なら、その1件を返す");
  const other = (await call(OTHER, "bookmark_add", { title: "x", url: "https://claude.ai/artifact/z1018" })) as Record<string, unknown>;
  assert.equal(other.bookmark, undefined, "ほかの AI には、あることだけ");
  assert.match(String((await call(OTHER, "bookmark_update", { id: added.bookmark.id, state: "乗っ取り" })).error), /見つかりません/);
});

test("B: タスクに結び付いた物を、家族の分だけ返す。しまった物・ほかのタスク・ほかの AI の物は返さない", () => {
  clear();
  const t = createTask({ title: "B1018 ページを出し直す", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
  const t2 = createTask({ title: "B1018 別のタスク", status: "todo" }, "human");
  const a = addBookmark({ title: "親が結んだ", url: "https://b1.example", task: t.id, state: "11/29 の今" }, BIZ).bookmark;
  const b = addBookmark({ title: "前の子が結んだ", url: "https://b2.example", task: t.id, phase: "wip" }, OLD_KID).bookmark;
  addBookmark({ title: "しまった", url: "https://b3.example", task: t.id, phase: "shelved" }, BIZ);
  addBookmark({ title: "別のタスク", url: "https://b4.example", task: t2.id }, BIZ);
  addBookmark({ title: "ほかの AI", url: "https://b5.example", task: t.id }, OTHER);
  addBookmark({ title: "人間", url: "https://b6.example", task: t.id }, "human");
  addBookmark({ title: "結んでいない", url: "https://b7.example" }, BIZ);
  assert.deepEqual(bookmarksForTask(t.id, KID).map((x) => x.id).sort(), [a.id, b.id].sort());
  assert.deepEqual(bookmarksForTask(t.id, OTHER).map((x) => x.title), ["ほかの AI"]);
  assert.deepEqual(bookmarksForTask(t2.id, DEV), [], "ほかの家族の物は返さない");
  assert.deepEqual(bookmarksForTask("no-such-task", BIZ), []);
});

test("D: 状態を書くと時刻が付く。同じ文で書き直しても進む。ほかの欄だけ直すと進まない。空で消すと時刻も消える", () => {
  clear();
  const t0 = new Date("2026-11-29T10:00:00Z");
  const t1 = new Date("2026-11-30T10:00:00Z");
  const t2 = new Date("2026-12-01T10:00:00Z");
  const bm = addBookmark({ title: "日付", url: "https://d.example", state: "注文待ち" }, BIZ, t0).bookmark;
  assert.equal(bm.stateAt, t0.toISOString());
  assert.equal(addBookmark({ title: "状態なし", url: "https://d2.example" }, BIZ).bookmark.stateAt, null);
  assert.equal(updateBookmark(bm.id, { title: "日付(直した)" }, BIZ, {}, t1).stateAt, t0.toISOString(), "ほかの欄だけなら進まない");
  assert.equal(updateBookmark(bm.id, { state: "注文待ち" }, BIZ, {}, t1).stateAt, t1.toISOString(), "同じ文でも、書き直せば進む");
  const cleared = updateBookmark(bm.id, { state: "" }, BIZ, {}, t2);
  assert.equal(cleared.state, null);
  assert.equal(cleared.stateAt, null);
});

test("D: 人間の画面の口でも、状態を送った時だけ時刻が進む", async () => {
  clear();
  const bm = addBookmark({ title: "口", url: "https://r.example", state: "前の状態" }, BIZ, new Date("2026-11-01T00:00:00Z")).bookmark;
  const patch = (body: unknown) =>
    patchRoute(new NextRequest(`http://localhost/api/bookmarks/${bm.id}`, { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ id: String(bm.id) }) });
  let res = await patch({ title: "題名だけ" });
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { bookmark: { stateAt: string } }).bookmark.stateAt, "2026-11-01T00:00:00.000Z");
  res = await patch({ state: "人間が書いた" });
  const after = ((await res.json()) as { bookmark: { stateAt: string; updatedBy: string } }).bookmark;
  assert.notEqual(after.stateAt, "2026-11-01T00:00:00.000Z");
  assert.equal(after.updatedBy, "human");
});

test("D: 前の表に欄を足す時だけ、状態の有る行の時刻を、最後に直した時刻で埋める。2度目は何もしない", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE bookmarks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, url TEXT NOT NULL, note TEXT,
    created_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
    open_when TEXT, state TEXT, phase TEXT NOT NULL DEFAULT 'live', page_updated_on TEXT, shelf TEXT, task_id TEXT)`);
  db.exec(`INSERT INTO bookmarks (title, url, state, created_at, created_by, updated_at, updated_by) VALUES
    ('状態あり', 'https://a.example', '注文待ち', 'c', 'ai:x', '2026-11-20T00:00:00.000Z', 'ai:x'),
    ('状態なし', 'https://b.example', NULL, 'c', 'ai:x', '2026-11-21T00:00:00.000Z', 'ai:x')`);
  setupBookmarks(db);
  assert.deepEqual(db.prepare("SELECT title, state_at, entrance FROM bookmarks ORDER BY id").all(), [
    { title: "状態あり", state_at: "2026-11-20T00:00:00.000Z", entrance: 0 },
    { title: "状態なし", state_at: null, entrance: 0 },
  ]);
  db.exec("UPDATE bookmarks SET state_at = NULL, updated_at = '2026-12-01T00:00:00.000Z'");
  setupBookmarks(db);
  assert.equal((db.prepare("SELECT state_at FROM bookmarks WHERE id = 1").get() as { state_at: string | null }).state_at, null, "2度目は埋め直さない");
  db.close();
});

test("D: 古い印は14日より前。ちょうど14日前は付けない。状態が無い・時刻が無い物には付けない", () => {
  const today = "2026-12-15";
  const at = (day: string) => new Date(`${day}T12:00:00`).toISOString();
  assert.equal(isStateStale({ state: "x", stateAt: at(addDays(today, -14)) }, today), false);
  assert.equal(isStateStale({ state: "x", stateAt: at(addDays(today, -15)) }, today), true);
  assert.equal(isStateStale({ state: null, stateAt: at("2026-01-01") }, today), false);
  assert.equal(isStateStale({ state: "x", stateAt: null }, today), false);
  assert.equal(stateDay({ state: "x", stateAt: at("2026-12-01") }), "2026-12-01");
  assert.equal(stateDay({ state: null, stateAt: at("2026-12-01") }), null);
});

test("C: 入口は、足す・直すで付け外しでき、棚の先頭に並ぶ。true か false 以外は断る", async () => {
  clear();
  const a = addBookmark({ title: "新しいカード", url: "https://c1.example", shelf: "ロボット" }, BIZ, new Date("2026-11-30T00:00:00Z")).bookmark;
  const door = addBookmark({ title: "入口", url: "https://c0.example", shelf: "ロボット", entrance: true }, BIZ, new Date("2026-11-20T00:00:00Z")).bookmark;
  assert.equal(door.entrance, true);
  assert.equal(a.entrance, false);
  assert.equal(updateBookmark(a.id, { note: "x" }, BIZ).entrance, false, "ほかの欄だけ直しても、入口は変わらない");
  assert.equal(updateBookmark(door.id, { note: "x" }, BIZ).entrance, true);
  assert.throws(() => updateBookmark(a.id, { entrance: "yes" }, BIZ), /true か false/);
  // 新しく足した順でも、入口が先頭
  const groups = groupByShelf(listBookmarks());
  assert.deepEqual(groups[0].items.map((b) => b.title), ["入口", "新しいカード"]);
  // MCP で付け外し
  const off = (await call(KID, "bookmark_update", { id: door.id, entrance: false })) as { bookmark: { entrance: boolean } };
  assert.equal(off.bookmark.entrance, false);
  assert.deepEqual(groupByShelf(listBookmarks())[0].items.map((b) => b.title), ["新しいカード", "入口"]);
});

test("C: 棚の中は、入口を先頭に、ほかは渡された順のまま。入口が2つなら、2つとも渡された順で先頭", () => {
  const mk = (title: string, shelf: string | null, entrance = false) => ({ title, shelf, entrance, createdAt: "2026-11-01T00:00:00Z" });
  const groups = groupByShelf([mk("a", "棚"), mk("b", "棚", true), mk("c", null, true), mk("d", "棚"), mk("e", "棚", true), mk("f", null)]);
  assert.deepEqual(
    groups.map((g) => [g.shelf, g.items.map((i) => i.title).join("")]),
    [
      ["棚", "bead"],
      [null, "cf"],
    ]
  );
});
