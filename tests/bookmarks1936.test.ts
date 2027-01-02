/**
 * #1936: ブックマークを、アプリのメニューにも出す(my-todo の外のページへの入口)。
 * - 名前を付けた物だけが、足した順に出る。しまった物は出ない
 * - 名前は12字まで・出せるのは5つまで
 * - 住所は、人間の画面だけに返す
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { setupBookmarks } from "../lib/bookmarks/schema";
import { addBookmark, getBookmark, menuLinks, MENU_MAX, updateBookmark } from "../lib/bookmarks/store";
import { registerBookmarkTools } from "../lib/bookmarks/mcp";
import { GET as counts } from "../app/api/counts/route";
import MenuLinks from "../components/MenuLinks";

const clear = () => getDb().run(sql`DELETE FROM bookmarks`);
const add = (n: string, more: Record<string, unknown> = {}) => addBookmark({ title: `ページ ${n}`, url: `https://example.com/${n}`, ...more }, "human").bookmark;
const names = () => menuLinks().map((l) => l.name);

test("名前を付けた物だけが、足した順に出る。空にすると外れ、ほかの欄を直しても残る", () => {
  clear();
  add("a");
  const b = add("b", { menu: "  絵の\n地図 " });
  const c = add("c", { menu: "道具" });
  assert.deepEqual(menuLinks(), [
    { id: b.id, name: "絵の 地図", url: "https://example.com/b" },
    { id: c.id, name: "道具", url: "https://example.com/c" },
  ]);
  updateBookmark(b.id, { title: "題名だけ直す" }, "human");
  assert.equal(getBookmark(b.id)!.menu, "絵の 地図", "送っていない欄は変わらない");
  updateBookmark(b.id, { menu: "" }, "human");
  assert.equal(getBookmark(b.id)!.menu, null);
  assert.deepEqual(names(), ["道具"]);
});

test("しまった物はメニューから消え、出すと戻る", () => {
  clear();
  const a = add("a", { menu: "道具" });
  updateBookmark(a.id, { phase: "shelved" }, "human");
  assert.deepEqual(names(), []);
  updateBookmark(a.id, { phase: "live" }, "human");
  assert.deepEqual(names(), ["道具"]);
  updateBookmark(a.id, { phase: "wip" }, "human");
  assert.deepEqual(names(), ["道具"], "準備中の物は出す");
});

test("名前は12字まで。出せるのは5つまでで、断る時は今出ている物の名前を返す", () => {
  clear();
  assert.equal(add("x", { menu: "あ".repeat(12) }).menu, "あ".repeat(12));
  assert.throws(() => add("y", { menu: "あ".repeat(13) }), /メニューに出す名前は12字まで/);
  clear();
  const all = Array.from({ length: MENU_MAX }, (_, i) => add(`m${i}`, { menu: `名前${i}` }));
  assert.throws(() => add("over", { menu: "6つ目" }), /5つまで.*「名前0」.*「名前4」/);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM bookmarks`)!.n, MENU_MAX, "断った物は足さない");
  const plain = add("plain");
  assert.throws(() => updateBookmark(plain.id, { menu: "6つ目" }, "human"), /5つまで/);
  // 5つ出ていても、出ている物の名前は直せる
  assert.equal(updateBookmark(all[4].id, { menu: "直した" }, "human").menu, "直した");
  // しまってある物には名前を付けられる。出す時に数える
  const shelved = add("s", { menu: "棚の奥", phase: "shelved" });
  assert.throws(() => updateBookmark(shelved.id, { phase: "live" }, "human"), /5つまで/);
  updateBookmark(all[0].id, { phase: "shelved" }, "human");
  updateBookmark(shelved.id, { phase: "live" }, "human");
  assert.deepEqual(names(), ["名前1", "名前2", "名前3", "直した", "棚の奥"]);
});

test("前からある表に、欄を足す。前の行はメニューに出ない", () => {
  const old = new Database(":memory:");
  old.exec("CREATE TABLE bookmarks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, url TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)");
  old.exec("INSERT INTO bookmarks (title, url, created_at, created_by, updated_at, updated_by) VALUES ('前の物', 'https://example.com/old', 't', 'human', 't', 'human')");
  setupBookmarks(old);
  setupBookmarks(old);
  assert.equal((old.prepare("SELECT menu FROM bookmarks").get() as { menu: string | null }).menu, null);
});

test("MCP: 足した AI の家族は、名前を付け外しできる", async () => {
  clear();
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>>();
  registerBookmarkTools({ registerTool: (n: string, _m: unknown, fn: never) => tools.set(n, fn) } as never, { actor: () => "ai:claude-code:haruki" });
  const made = JSON.parse((await tools.get("bookmark_add")!({ title: "地図", url: "https://example.com/map", menu: "地図" })).content[0].text);
  assert.deepEqual(names(), ["地図"]);
  await tools.get("bookmark_update")!({ id: made.bookmark.id, menu: "" });
  assert.deepEqual(names(), []);
});

test("件数の口: 人間の画面には名前と住所を返し、AI には欄ごと返さない", async () => {
  clear();
  add("map", { menu: "地図" });
  const was = process.env.APP_PASSWORD;
  const token = process.env.API_TOKEN;
  process.env.APP_PASSWORD = "pw-1936";
  process.env.API_TOKEN = "token-1936";
  try {
    const url = "http://local/api/counts?stale=0";
    const human = await (await counts(new NextRequest(url, { headers: { cookie: `${SESSION_COOKIE}=${issueSession()}` } }))).json();
    assert.deepEqual(human.links.map((l: { name: string; url: string }) => [l.name, l.url]), [["地図", "https://example.com/map"]]);
    const ai = await (await counts(new NextRequest(url, { headers: { authorization: "Bearer token-1936", "x-actor-id": "claude-code:app-dev" } }))).json();
    assert.ok(ai.counts, "AI も件数は読める");
    assert.equal("links" in ai, false);
  } finally {
    if (was === undefined) delete process.env.APP_PASSWORD;
    else process.env.APP_PASSWORD = was;
    if (token === undefined) delete process.env.API_TOKEN;
    else process.env.API_TOKEN = token;
  }
});

test("メニューの行: 別の画面で開き、行の名前だけを出す。無ければ何も出さない", () => {
  const html = renderToStaticMarkup(React.createElement(MenuLinks, { links: [{ id: 1, name: "地図", url: "https://example.com/map" }], itemClass: "nav-item", labelClass: "nav-label" }));
  assert.match(html, /^<a href="https:\/\/example\.com\/map" target="_blank" rel="noreferrer" class="nav-item"/);
  assert.match(html, /<span class="nav-label">地図<\/span><\/a>$/);
  assert.equal(renderToStaticMarkup(React.createElement(MenuLinks, { links: [], itemClass: "nav-item", labelClass: "nav-label" })), "");
});
