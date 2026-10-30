/** #398 聞き取り: Omi の文字起こしを受け、会話ごとに区切って残す。聞き取りAIが要約を残す。全文はタスクの台帳と別のファイル */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { getVoiceDb, voiceDbPath } from "../lib/voice/db";
import {
  closeIdle,
  deleteConversation,
  getConversation,
  GAP_SEC,
  listConversations,
  markProcessed,
  pendingConversations,
  pendingCount,
  receiveSegments,
  rotateWebhookKey,
  webhookKey,
  webhookKeyMatches,
} from "../lib/voice/store";
import { canReadVoice } from "../lib/voice/access";
import { registerVoiceTools } from "../lib/voice/mcp";
import { sql } from "drizzle-orm";
import { POST as omiRoute } from "../app/api/voice/omi/route";
import { GET as listRoute } from "../app/api/voice/route";
import { GET as detailRoute, DELETE as deleteRoute } from "../app/api/voice/[id]/route";
import { GET as settingsRoute } from "../app/api/voice/settings/route";
import { GET as pendingRoute } from "../app/api/voice/pending/route";

const T0 = new Date("2031-03-01T10:00:00Z");
const later = (sec: number) => new Date(T0.getTime() + sec * 1000);
const seg = (id: string, text: string, o: Record<string, unknown> = {}) => ({ id, text, speaker: "SPEAKER_00", is_user: true, start: 0, end: 1, ...o });
const reset = () => {
  const db = getVoiceDb();
  db.run(sql`DELETE FROM voice_segments`);
  db.run(sql`DELETE FROM voice_conversations`);
};

test("全文はタスクの台帳と別のファイルに置く", () => {
  getDb();
  getVoiceDb();
  const todo = process.env.DATABASE_PATH!;
  assert.equal(voiceDbPath(), path.join(path.dirname(todo), "voice.db"));
  assert.ok(fs.existsSync(voiceDbPath()));
  const tables = getDb().all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'voice%'`);
  assert.deepEqual(tables, [], "タスクの台帳には聞き取りの表を作らない");
});

test("送り先の鍵: 一度作れば同じ。作り直すと前の鍵は断る", () => {
  const k = webhookKey();
  assert.ok(k.length >= 30);
  assert.equal(webhookKey(), k);
  assert.ok(webhookKeyMatches(k));
  const k2 = rotateWebhookKey();
  assert.notEqual(k2, k);
  assert.ok(!webhookKeyMatches(k), "前の鍵は断る");
  assert.ok(webhookKeyMatches(k2));
  assert.ok(!webhookKeyMatches(""));
  assert.ok(!webhookKeyMatches(undefined));
});

test("受ける: 同じ会話にまとめ、同じ id は1回だけ残す。空の文は捨てる", () => {
  reset();
  const a = receiveSegments({ segments: [seg("s1", "明日の10時に歯医者"), seg("s2", "  ")], session_id: "u" }, T0);
  assert.equal(a.added, 1);
  const b = receiveSegments({ segments: [seg("s1", "明日の10時に歯医者"), seg("s3", "予約を取り直す", { is_user: false, speaker: "SPEAKER_01" })] }, later(30));
  assert.equal(b.added, 1, "送り直された s1 は数えない");
  assert.equal(b.conversationId, a.conversationId);
  const c = getConversation(a.conversationId!, later(31))!;
  assert.equal(c.state, "open");
  assert.equal(c.chars, "明日の10時に歯医者".length + "予約を取り直す".length);
  assert.deepEqual(c.segments!.map((s) => [s.text, s.isUser, s.speaker]), [
    ["明日の10時に歯医者", true, "SPEAKER_00"],
    ["予約を取り直す", false, "SPEAKER_01"],
  ]);
  assert.equal(c.lastAt, later(30).toISOString());
});

test("区切る: 2分黙ると会話を閉じ、次の文は新しい会話になる", () => {
  reset();
  const a = receiveSegments({ segments: [seg("g1", "一つ目の会話")] }, T0);
  assert.equal(pendingCount(later(GAP_SEC - 1)), 0, "2分たつまでは処理待ちにしない");
  assert.equal(pendingCount(later(GAP_SEC + 1)), 1);
  const b = receiveSegments({ segments: [seg("g2", "二つ目の会話")] }, later(GAP_SEC + 5));
  assert.notEqual(b.conversationId, a.conversationId);
  assert.equal(getConversation(a.conversationId!, later(GAP_SEC + 6))!.state, "closed");
  assert.equal(getConversation(b.conversationId!, later(GAP_SEC + 6))!.state, "open");
  assert.deepEqual(pendingConversations(5, later(GAP_SEC + 6)).map((c) => c.id), [a.conversationId]);
  assert.deepEqual(listConversations(10, later(GAP_SEC + 6)).map((c) => c.id), [b.conversationId, a.conversationId], "一覧は新しい順");
  // 誰も読まないまま、受け口だけが続けて受けても区切る
  reset();
  const c = receiveSegments({ segments: [seg("g3", "読まれない会話")] }, T0);
  const d = receiveSegments({ segments: [seg("g4", "黙った後の会話")] }, later(GAP_SEC + 5));
  assert.notEqual(d.conversationId, c.conversationId, "黙った後の文は前の会話に足さない");
});

test("受けない物: segments が無い・多すぎる", () => {
  assert.throws(() => receiveSegments({}), /配列/);
  assert.throws(() => receiveSegments(null), /配列/);
  assert.throws(() => receiveSegments({ segments: Array.from({ length: 501 }, (_, i) => seg(`x${i}`, "a")) }), /500文まで/);
  assert.deepEqual(receiveSegments({ segments: [] }), { added: 0, conversationId: null });
  reset();
  const { conversationId } = receiveSegments({ segments: [seg("long", "あ".repeat(6000))] }, T0);
  assert.equal(getConversation(conversationId!, T0)!.segments![0].text.length, 5000, "長すぎる1文は5000字で切る");
});

test("要約を残す: 区切れた会話だけ。2回は残せない。題名と要約は要る", () => {
  reset();
  const { conversationId } = receiveSegments({ segments: [seg("p1", "週末に柿のお礼を渡す")] }, T0);
  const id = conversationId!;
  assert.throws(() => markProcessed(id, { title: "お礼", summary: "柿" }, "ai:claude-code:voice", later(10)), /まだ続いて/);
  const after = later(GAP_SEC + 1);
  assert.throws(() => markProcessed(id, { summary: "柿" }, "ai:claude-code:voice", after), /題名/);
  assert.throws(() => markProcessed(id, { title: "お礼", summary: "x".repeat(2001) }, "ai:claude-code:voice", after), /2000字まで/);
  assert.throws(() => markProcessed(id, { title: "お礼", summary: "柿", task_ids: "t1" }, "ai:claude-code:voice", after), /task_ids/);
  assert.throws(() => markProcessed(id, { title: "お礼", summary: "柿", task_ids: Array.from({ length: 21 }, (_, i) => `t${i}`) }, "ai:claude-code:voice", after), /20件まで/);
  const done = markProcessed(id, { title: "柿のお礼", summary: "お隣から柿。週末にお礼", task_ids: ["t-1"] }, "ai:claude-code:voice", after);
  assert.equal(done.state, "processed");
  assert.equal(done.title, "柿のお礼");
  assert.deepEqual(done.taskIds, ["t-1"]);
  assert.equal(done.processedBy, "ai:claude-code:voice");
  assert.throws(() => markProcessed(id, { title: "x", summary: "y" }, "ai:claude-code:voice", after), /もう要約/);
  assert.equal(pendingCount(after), 0);
  assert.throws(() => markProcessed(99999, { title: "x", summary: "y" }, "ai:claude-code:voice", after), /見つかりません/);
});

test("消す: 全文ごと消える", () => {
  reset();
  const { conversationId } = receiveSegments({ segments: [seg("d1", "消す会話")] }, T0);
  assert.ok(deleteConversation(conversationId!));
  assert.equal(getConversation(conversationId!), null);
  assert.equal(getVoiceDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM voice_segments`)!.n, 0);
  assert.ok(!deleteConversation(conversationId!));
});

test("全文を読めるのは、聞き取りAIとプライベートAIだけ", () => {
  assert.ok(canReadVoice("ai:claude-code:voice"));
  assert.ok(canReadVoice("ai:claude-code:private"));
  assert.ok(!canReadVoice("ai:claude-code:haruki"));
  assert.ok(!canReadVoice("ai:claude-code:app-dev"));
  assert.ok(!canReadVoice("human"));
});

test("MCP: 聞き取りAIだけが区切れた会話を読み、要約を残せる", async () => {
  reset();
  const { conversationId } = receiveSegments({ segments: [seg("m1", "MCPで読む会話")] }, new Date(Date.now() - (GAP_SEC + 10) * 1000));
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const server = { registerTool: (name: string, _meta: unknown, fn: never) => tools.set(name, fn) };
  const call = (actor: string, name: string, args: Record<string, unknown> = {}) => {
    tools.clear();
    registerVoiceTools(server as never, { actor: () => actor });
    return tools.get(name)!(args);
  };
  const refused = await call("ai:claude-code:app-dev", "voice_pending");
  assert.ok(refused.isError && /聞き取りAI/.test(refused.content[0].text), "開発AIは読めない");
  assert.ok((await call("ai:claude-code:haruki", "voice_done", { id: conversationId, title: "x", summary: "y" })).isError, "業務AIは要約を残せない");
  const read = await call("ai:claude-code:voice", "voice_pending");
  assert.deepEqual(JSON.parse(read.content[0].text).conversations.map((c: { id: number }) => c.id), [conversationId]);
  const done = await call("ai:claude-code:private", "voice_done", { id: conversationId, title: "MCP", summary: "読んだ" });
  assert.equal(JSON.parse(done.content[0].text).conversation.processedBy, "ai:claude-code:private");
});

test("口: Omi の受け口は鍵で確かめ、空の返事を返す。画面の口は人間だけ", async () => {
  reset();
  closeIdle();
  const key = webhookKey();
  const post = (k: string, body: string) =>
    omiRoute(new NextRequest(`http://localhost/api/voice/omi?key=${encodeURIComponent(k)}&uid=u1`, { method: "POST", headers: { "content-type": "application/json" }, body }));
  assert.equal((await post("wrong", JSON.stringify({ segments: [] }))).status, 401);
  assert.equal((await post(key, "{not json")).status, 400);
  assert.equal((await post(key, JSON.stringify({ segments: "x" }))).status, 400);
  const ok = await post(key, JSON.stringify({ segments: [seg("r1", "口から届いた")], session_id: "u1" }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), {}, "message を返すと Omi が通知にするので、空で返す");

  const req = (url: string, headers: Record<string, string> = {}, method = "GET") => new NextRequest(`http://localhost${url}`, { method, headers });
  process.env.API_TOKEN = "vc-398";
  try {
    const ai = { authorization: "Bearer vc-398", "x-actor-id": "claude-code:voice" };
    assert.equal((await listRoute(req("/api/voice", ai))).status, 403, "AIは画面の口を使えない");
    assert.equal((await settingsRoute(req("/api/voice/settings", ai))).status, 403, "鍵は人間の画面にだけ出す");
    const pending = await pendingRoute(req("/api/voice/pending", ai));
    assert.equal(pending.status, 200, "数だけは見張りが読める");
    assert.equal(((await pending.json()) as { pending: number }).pending, 0);
  } finally {
    delete process.env.API_TOKEN;
  }
  const list = (await (await listRoute(req("/api/voice"))).json()) as { conversations: { id: number; preview: string }[] };
  assert.equal(list.conversations[0].preview, "口から届いた");
  const id = list.conversations[0].id;
  assert.equal((await settingsRoute(req("/api/voice/settings"))).status, 200);
  const detail = await detailRoute(req(`/api/voice/${id}`), { params: Promise.resolve({ id: String(id) }) });
  assert.equal(((await detail.json()) as { conversation: { segments: unknown[] } }).conversation.segments.length, 1);
  assert.equal((await detailRoute(req("/api/voice/abc"), { params: Promise.resolve({ id: "abc" }) })).status, 404);
  assert.equal((await deleteRoute(req(`/api/voice/${id}`, {}, "DELETE"), { params: Promise.resolve({ id: String(id) }) })).status, 200);
  assert.equal((await deleteRoute(req(`/api/voice/${id}`, {}, "DELETE"), { params: Promise.resolve({ id: String(id) }) })).status, 404);
});
