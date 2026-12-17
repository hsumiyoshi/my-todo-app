/**
 * 人間が作るタスクは Todo から始める(#1484)。
 * 人間は「人がタスク起票するときデフォルトを inbox ではなく todo にして欲しい」と書いた。
 * 記法の口(追加の欄・スマホの追加・書き出しの仕分け)で、人間が置き場を選ばなかった物は Todo に入る。
 * AI が記法の口で書いた物は、これまでどおり @ai か日付付きなら Todo、それ以外は Inbox
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask } from "../lib/tasks";
import { POST as createRoute } from "../app/api/tasks/route";
import { effectiveAddStatus } from "../components/QuickAdd";

const clear = () => getDb().run(sql`DELETE FROM tasks`);
const req = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("http://localhost/api/tasks", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const statusOf = async (body: unknown, headers?: Record<string, string>) => {
  const res = await createRoute(req(body, headers));
  assert.equal(res.status, 201);
  return ((await res.json()) as { task: { status: string } }).task.status;
};

test("人間が記法で書いた物は、日付も @ai も無くても Todo に入る。選んだ置き場があれば、そちらに入る", async () => {
  clear();
  assert.equal(await statusOf({ quick: "牛乳を買う" }), "todo");
  assert.equal(await statusOf({ quick: "牛乳を買う #家" }), "todo");
  assert.equal(await statusOf({ quick: "あとで考える", status: "inbox" }), "inbox", "Inbox を選べば Inbox");
  assert.equal(await statusOf({ quick: "いつか読む", status: "backlog" }), "backlog");
  assert.equal(await statusOf({ quick: "明日の準備 due:tomorrow" }), "todo");
});

test("AI が記法で書いた物は、前のまま(@ai か日付付きは Todo、それ以外は Inbox)", async () => {
  clear();
  process.env.API_TOKEN = "todo-1484-route";
  try {
    const ai = { authorization: "Bearer todo-1484-route", "x-actor-id": "claude-code:app-dev" };
    assert.equal(await statusOf({ quick: "人間に確かめてもらう事" }, ai), "inbox");
    assert.equal(await statusOf({ quick: "期限のある事 due:tomorrow" }, ai), "todo");
    assert.equal(await statusOf({ quick: "調べ物 @ai" }, ai), "todo");
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("記法を使わない口は、置き場を送らなければ前のまま Inbox(AI の起票と取り込みの既定を変えない)", () => {
  clear();
  assert.equal(createTask({ title: "置き場を送らない起票" }, "human").status, "inbox");
  assert.equal(createTask({ title: "AI が人間に起こした物" }, "ai:claude-code:app-dev").status, "inbox");
});

test("追加の欄の「自動」は Todo と出す(選べば選んだ置き場)", () => {
  assert.equal(effectiveAddStatus(null), "todo");
  assert.equal(effectiveAddStatus("inbox"), "inbox");
  assert.equal(effectiveAddStatus("waiting_ext"), "waiting_ext");
});
