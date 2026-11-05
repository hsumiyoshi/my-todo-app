/** #518 ブックマーク(lib/bookmarks・/api/bookmarks・MCP の bookmark_*) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { setupBookmarks } from "../lib/bookmarks/schema";
import { addBookmark, cleanUrl, getBookmark, hostOf, listBookmarks, updateBookmark } from "../lib/bookmarks/store";
import { registerBookmarkTools } from "../lib/bookmarks/mcp";
import { GET as listRoute, POST as addRoute } from "../app/api/bookmarks/route";
import { DELETE as deleteRoute, PATCH as patchRoute } from "../app/api/bookmarks/[id]/route";

const ZUKAN = "https://claude.ai/artifact/zukan-518";
const BIZ = "ai:claude-code:haruki";
const clear = () => getDb().run(sql`DELETE FROM bookmarks`);

test("URL は http・https だけ。前後の空白は落とし、javascript: や途中の空白は断る", () => {
  assert.equal(cleanUrl(`  ${ZUKAN}  `), ZUKAN);
  assert.equal(cleanUrl("http://example.com/a?b=1#c"), "http://example.com/a?b=1#c");
  assert.equal(cleanUrl("HTTPS://Example.com"), "HTTPS://Example.com");
  for (const v of ["javascript:alert(1)", "JAVASCRIPT://x", "ftp://example.com", "data:text/html,x", "//example.com", "example.com", "https://exa mple.com", "https://example.com/\nx", "https://example.com/\u0000"])
    assert.throws(() => cleanUrl(v), /http:\/\/ か https:\/\//, v);
  for (const v of [undefined, null, "", "  ", 3]) assert.throws(() => cleanUrl(v), /URL を書いて/, String(v));
  assert.throws(() => cleanUrl("https://"), /URL が読めません/);
  assert.throws(() => cleanUrl(`https://example.com/${"a".repeat(2000)}`), /2000字まで/);
  assert.equal(hostOf("https://www.example.com/a"), "example.com");
});

test("足す: 題名が無ければ URL の場所。同じ URL は2行にせず、既にある1件を返す", () => {
  clear();
  const a = addBookmark({ title: " 構成の図鑑 ", url: ZUKAN, note: " 提案の前に見返す " }, BIZ);
  assert.equal(a.existing, false);
  assert.equal(a.bookmark.title, "構成の図鑑");
  assert.equal(a.bookmark.note, "提案の前に見返す");
  assert.equal(a.bookmark.createdBy, BIZ);
  assert.equal(a.bookmark.updatedBy, BIZ);
  assert.equal(addBookmark({ url: "https://www.example.com/x" }, "human").bookmark.title, "example.com");
  assert.equal(addBookmark({ url: "https://example.org", title: "  ", note: "" }, "human").bookmark.note, null);
  const again = addBookmark({ title: "別の題名", url: ` ${ZUKAN}` }, "human");
  assert.equal(again.existing, true);
  assert.equal(again.bookmark.id, a.bookmark.id);
  assert.equal(again.bookmark.title, "構成の図鑑", "既にある物は書き換えない");
  assert.equal(listBookmarks().length, 3);
  assert.throws(() => addBookmark({ title: "あ".repeat(101), url: "https://a.example" }, "human"), /題名は100字まで/);
  assert.throws(() => addBookmark({ url: "https://a.example", note: "あ".repeat(301) }, "human"), /説明は300字まで/);
  assert.throws(() => addBookmark({ title: 3, url: "https://a.example" }, "human"), /題名は文字で/);
  assert.throws(() => addBookmark(null, "human"), /中身が読めません/);
});

test("一覧は新しく足した順。createdBy を渡すと、その人が足した物だけ", () => {
  clear();
  addBookmark({ title: "古い", url: "https://a.example" }, BIZ, new Date("2026-11-01T00:00:00Z"));
  addBookmark({ title: "人間", url: "https://b.example" }, "human", new Date("2026-11-02T00:00:00Z"));
  addBookmark({ title: "新しい", url: "https://c.example" }, BIZ, new Date("2026-11-03T00:00:00Z"));
  assert.deepEqual(listBookmarks().map((b) => b.title), ["新しい", "人間", "古い"]);
  assert.deepEqual(listBookmarks({ createdBy: BIZ }).map((b) => b.title), ["新しい", "古い"]);
  assert.deepEqual(listBookmarks({ createdBy: "ai:claude-code:private" }), []);
});

test("直す: 送った欄だけ。題名を空にすると場所に戻す。ほかの行と同じ URL・ほかの人の物は断る", () => {
  clear();
  const a = addBookmark({ title: "図鑑", url: ZUKAN, note: "メモ" }, BIZ).bookmark;
  const b = addBookmark({ title: "別", url: "https://b.example" }, "human").bookmark;
  const n = updateBookmark(a.id, { note: "提案の前に" }, BIZ, { createdBy: BIZ }, new Date("2026-11-05T00:00:00Z"));
  assert.equal(n.title, "図鑑");
  assert.equal(n.url, ZUKAN);
  assert.equal(n.note, "提案の前に");
  assert.equal(n.updatedAt, "2026-11-05T00:00:00.000Z");
  assert.equal(updateBookmark(a.id, { note: "" }, BIZ).note, null, "説明は空で消せる");
  assert.equal(updateBookmark(a.id, { title: "" }, BIZ).title, "claude.ai");
  const moved = updateBookmark(a.id, { url: "https://www.example.net/z" }, "human");
  assert.equal(moved.url, "https://www.example.net/z");
  assert.equal(moved.updatedBy, "human", "人間はAIが足した物も直せる");
  assert.equal(moved.createdBy, BIZ, "足した人は変わらない");
  assert.equal(updateBookmark(a.id, { url: "https://www.example.net/z", title: "同じ URL のまま" }, "human").title, "同じ URL のまま");
  assert.throws(() => updateBookmark(a.id, { url: b.url }, "human"), new RegExp(`既にブックマークにあります\\(${b.id}番\\)`));
  assert.throws(() => updateBookmark(b.id, { title: "x" }, BIZ, { createdBy: BIZ }), /見つかりません/, "AIは人間が足した物を直せない");
  assert.throws(() => updateBookmark(99999, { title: "x" }, "human"), /見つかりません/);
  assert.throws(() => updateBookmark(a.id, { url: "javascript:alert(1)" }, "human"), /https:\/\//);
  assert.equal(getBookmark(b.id, BIZ), null);
  assert.equal(getBookmark(b.id, "human")?.title, "別");
});

test("表を作り直しても前のリンクは残る", () => {
  const db = new Database(":memory:");
  setupBookmarks(db);
  db.exec("INSERT INTO bookmarks (title, url, created_at, created_by, updated_at, updated_by) VALUES ('図鑑', 'https://a.example', 'x', 'human', 'x', 'human')");
  setupBookmarks(db);
  assert.deepEqual(db.prepare("SELECT title FROM bookmarks").all(), [{ title: "図鑑" }]);
  assert.throws(() => db.exec("INSERT INTO bookmarks (title, url, created_at, created_by, updated_at, updated_by) VALUES ('2', 'https://a.example', 'x', 'human', 'x', 'human')"), /UNIQUE/);
  db.close();
});

test("画面の口は人間だけ。足す・同じ URL は409・直す・消す", async () => {
  clear();
  const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ctx = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });
  const created = await addRoute(req("POST", "/api/bookmarks", { title: "図鑑", url: ZUKAN, note: "見返す" }));
  assert.equal(created.status, 200);
  const b = ((await created.json()) as { bookmark: { id: number; createdBy: string } }).bookmark;
  assert.equal(b.createdBy, "human");
  const dup = await addRoute(req("POST", "/api/bookmarks", { url: ZUKAN }));
  assert.equal(dup.status, 409);
  assert.match(((await dup.json()) as { error: string }).error, /既にあります\(「図鑑」\)/);
  assert.equal((await addRoute(req("POST", "/api/bookmarks", { url: "javascript:alert(1)" }))).status, 400);
  assert.equal((await addRoute(req("POST", "/api/bookmarks", { title: "x" }))).status, 400);
  addBookmark({ title: "AIの物", url: "https://ai.example" }, BIZ);
  const listed = (await (await listRoute(req("GET", "/api/bookmarks"))).json()) as { bookmarks: { title: string }[] };
  assert.deepEqual(listed.bookmarks.map((x) => x.title).sort(), ["AIの物", "図鑑"], "人間の画面には全部が出る");
  const patched = await patchRoute(req("PATCH", `/api/bookmarks/${b.id}`, { note: "提案の前に" }), ctx(b.id));
  assert.equal(((await patched.json()) as { bookmark: { note: string } }).bookmark.note, "提案の前に");
  assert.equal((await patchRoute(req("PATCH", `/api/bookmarks/${b.id}`, { url: "https://ai.example" }), ctx(b.id))).status, 400);
  assert.equal((await patchRoute(req("PATCH", "/api/bookmarks/99999", { title: "x" }), ctx(99999))).status, 404);
  assert.equal((await patchRoute(req("PATCH", "/api/bookmarks/abc", { title: "x" }), ctx("abc"))).status, 404);
  process.env.API_TOKEN = "bm-518-route";
  try {
    const ai = { authorization: "Bearer bm-518-route", "x-actor-id": "claude-code:haruki" };
    assert.equal((await listRoute(req("GET", "/api/bookmarks", undefined, ai))).status, 403, "AIは画面の口を使えない");
    assert.equal((await addRoute(req("POST", "/api/bookmarks", { url: "https://x.example" }, ai))).status, 403);
    assert.equal((await patchRoute(req("PATCH", `/api/bookmarks/${b.id}`, { title: "x" }, ai), ctx(b.id))).status, 403);
    assert.equal((await deleteRoute(req("DELETE", `/api/bookmarks/${b.id}`, undefined, ai), ctx(b.id))).status, 403, "AIは消せない");
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal((await deleteRoute(req("DELETE", `/api/bookmarks/${b.id}`), ctx(b.id))).status, 200);
  assert.equal(getBookmark(b.id), null);
  assert.equal((await deleteRoute(req("DELETE", `/api/bookmarks/${b.id}`), ctx(b.id))).status, 404);
});

test("MCP: どのAIも足せる。読む・直すのは自分が足した物だけで、ほかの人の物はあることしか見せない", async () => {
  clear();
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>>();
  const server = { registerTool: (name: string, _meta: unknown, fn: never) => tools.set(name, fn) };
  const call = async (actor: string, name: string, args: Record<string, unknown> = {}) => {
    tools.clear();
    registerBookmarkTools(server as never, { actor: () => actor });
    const r = await tools.get(name)!(args);
    return r.isError ? { error: r.content[0].text } : (JSON.parse(r.content[0].text) as Record<string, unknown>);
  };
  assert.deepEqual([...(registerBookmarkTools(server as never, { actor: () => BIZ }), tools.keys())].sort(), ["bookmark_add", "bookmark_list", "bookmark_update"], "消す道具は無い");

  const added = (await call(BIZ, "bookmark_add", { title: "構成の図鑑", url: ZUKAN, note: "提案の前に見返す" })) as { bookmark: { id: number; createdBy: string } };
  assert.equal(added.bookmark.createdBy, BIZ);
  const mine = (await call(BIZ, "bookmark_add", { title: "もう一度", url: ZUKAN })) as { existing: boolean; bookmark: { title: string } };
  assert.equal(mine.existing, true);
  assert.equal(mine.bookmark.title, "構成の図鑑", "自分の物なら、その1件を返す");

  const priv = "ai:claude-code:private";
  const other = (await call(priv, "bookmark_add", { title: "x", url: ZUKAN })) as Record<string, unknown>;
  assert.equal(other.existing, true);
  assert.equal(other.id, added.bookmark.id);
  assert.equal(other.bookmark, undefined, "ほかのAIが足した物の題名・説明は見せない");
  assert.doesNotMatch(JSON.stringify(other), /構成の図鑑|提案の前に/);

  addBookmark({ title: "人間の私用", url: "https://private.example" }, "human");
  await call(priv, "bookmark_add", { title: "私用の資料", url: "https://p.example" });
  const list = (await call(BIZ, "bookmark_list")) as { bookmarks: { title: string }[] };
  assert.deepEqual(list.bookmarks.map((b) => b.title), ["構成の図鑑"], "人間・ほかのAIが足した物は返らない");

  const fixed = (await call(BIZ, "bookmark_update", { id: added.bookmark.id, note: "" })) as { bookmark: { note: string | null; updatedBy: string } };
  assert.equal(fixed.bookmark.note, null);
  assert.equal(fixed.bookmark.updatedBy, BIZ);
  const refused = await call(priv, "bookmark_update", { id: added.bookmark.id, title: "乗っ取り" });
  assert.match(String(refused.error), /見つかりません/, "ほかのAIが足した物は直せない");
  assert.equal(getBookmark(added.bookmark.id)?.title, "構成の図鑑");
  assert.match(String((await call(BIZ, "bookmark_add", { title: "x", url: "javascript:alert(1)" })).error), /https:\/\//);
});
