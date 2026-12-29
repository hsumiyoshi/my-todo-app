/** #398 聞き取り: Omi の文字起こしを受け、会話ごとに区切って残す。聞き取りAIが要約を残す。全文はタスクの台帳と別のファイル */
import "./setup";
import { tempDir } from "./tmpdir";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { getVoiceDb, voiceDbPath } from "../lib/voice/db";
import Database from "better-sqlite3";
import { Decrypter, generateIdentity, identityToRecipient } from "age-encryption";
import {
  addDigest,
  closeIdle,
  copyKeptInto,
  deleteConversation,
  DRAFT_WAIT_SEC,
  digestContext,
  getConversation,
  GAP_SEC,
  jstDay,
  listConversations,
  markProcessed,
  pendingConversations,
  pendingCount,
  listDigests,
  receiveSegments,
  rotateWebhookKey,
  searchConversations,
  setKeep,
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
import { PATCH as keepRoute } from "../app/api/voice/[id]/route";
import { GET as digestsRoute } from "../app/api/voice/digests/route";
import { GET as backupRoute } from "../app/api/backup/route";

const T0 = new Date("2031-03-01T10:00:00Z");
const later = (sec: number) => new Date(T0.getTime() + sec * 1000);
const seg = (id: string, text: string, o: Record<string, unknown> = {}) => ({ id, text, speaker: "SPEAKER_00", is_user: true, start: 0, end: 1, ...o });
const reset = () => {
  const db = getVoiceDb();
  db.run(sql`DELETE FROM voice_segments`);
  db.run(sql`DELETE FROM voice_conversations`);
  db.run(sql`DELETE FROM voice_digests`);
};
/** 会話を1件受けて、区切って要約済みにする(利活用の試験の下ごしらえ) */
const done = (at: Date, segs: ReturnType<typeof seg>[], title: string, summary: string) => {
  const { conversationId } = receiveSegments({ segments: segs }, at);
  markProcessed(conversationId!, { title, summary }, "ai:claude-code:voice", new Date(at.getTime() + (GAP_SEC + 1) * 1000));
  return conversationId!;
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
  // #1131: 区切れた下書きは、Omi の会話が届くのを待つ。届かないまま DRAFT_WAIT_SEC たてば、聞き取りAIに回す
  assert.equal(getConversation(a.conversationId!, later(GAP_SEC + 1))!.state, "closed");
  assert.equal(pendingCount(later(GAP_SEC + 1)), 0, "Omi の会話を待つ");
  assert.equal(pendingCount(later(DRAFT_WAIT_SEC + 1)), 1);
  const b = receiveSegments({ segments: [seg("g2", "二つ目の会話")] }, later(GAP_SEC + 5));
  assert.notEqual(b.conversationId, a.conversationId);
  assert.equal(getConversation(a.conversationId!, later(GAP_SEC + 6))!.state, "closed");
  assert.equal(getConversation(b.conversationId!, later(GAP_SEC + 6))!.state, "open");
  assert.deepEqual(pendingConversations(5, later(DRAFT_WAIT_SEC + 1)).map((c) => c.id), [a.conversationId]);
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
  // Omi の会話が届かないまま、待つ時間(#1131)も過ぎた下書き
  const { conversationId } = receiveSegments({ segments: [seg("m1", "MCPで読む会話")] }, new Date(Date.now() - (DRAFT_WAIT_SEC + GAP_SEC + 10) * 1000));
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

// ---- 利活用(#398 の A〜F) ----

test("A: 付けた日付の注記の番号を会話に残す。番号でない物は断る", () => {
  reset();
  const { conversationId } = receiveSegments({ segments: [seg("n1", "来週水曜に遠足")] }, T0);
  const after = later(GAP_SEC + 1);
  assert.throws(() => markProcessed(conversationId!, { title: "遠足", summary: "水曜", note_ids: ["x"] }, "ai:claude-code:voice", after), /note_ids/);
  assert.throws(() => markProcessed(conversationId!, { title: "遠足", summary: "水曜", note_ids: [0] }, "ai:claude-code:voice", after), /note_ids/);
  const c = markProcessed(conversationId!, { title: "遠足", summary: "水曜", note_ids: [12, 13] }, "ai:claude-code:voice", after);
  assert.deepEqual(c.noteIds, [12, 13]);
  assert.deepEqual(getConversation(conversationId!, after)!.noteIds, [12, 13]);
});

test("C・D: 言葉は全部入る物を、題名・要約・全文から探す。当たった所を返す", () => {
  reset();
  const a = done(T0, [seg("s1", "区役所に住民票の書類を出しに行く")], "区役所の用事", "来週までに出す");
  const b = done(later(3600), [seg("s2", "柿をもらったのでお礼をしたい")], "柿のお礼", "週末に渡す");
  const c = done(later(7200), [seg("s3", "書類は郵送でもいいらしい")], "郵送の話", "区役所は郵送も受ける");
  const at = later(9000);
  assert.deepEqual(searchConversations({ q: "区役所" }, at).map((x) => x.id), [c, a], "題名か要約か全文に入る物を、新しい順に");
  assert.deepEqual(searchConversations({ q: "区役所 書類" }, at).map((x) => x.id), [c, a], "空白で区切った言葉は全部入る物");
  assert.deepEqual(searchConversations({ q: "住民票 郵送" }, at).map((x) => x.id), [], "片方だけの会話は出さない");
  assert.deepEqual(searchConversations({ q: "柿" }, at).map((x) => x.id), [b]);
  const hit = searchConversations({ q: "住民票" }, at)[0];
  assert.deepEqual(hit.hits?.map((h) => h.field), ["segment"]);
  assert.match(hit.hits![0].snippet, /住民票/);
  const both = searchConversations({ q: "区役所" }, at).find((x) => x.id === a)!;
  assert.deepEqual(both.hits?.map((h) => h.field), ["title", "segment"], "題名に当たっても、全文の当たった文を出す");
  assert.equal(hit.segments, undefined, "全文は付けない(voice_get で読む)");
  assert.equal(searchConversations({}, at).length, 3, "言葉が無ければ全部");
  assert.equal(searchConversations({}, at)[0].hits, undefined);
});

test("C・D: % や _ は、ただの文字として探す", () => {
  reset();
  done(T0, [seg("p1", "達成率は50%だった")], "数字の話", "半分");
  done(later(600), [seg("p2", "達成率は5割だった")], "割合の話", "半分");
  assert.equal(searchConversations({ q: "50%" }, later(9000)).length, 1);
  assert.equal(searchConversations({ q: "%" }, later(9000)).length, 1, "% だけでも全部には当たらない");
  assert.equal(searchConversations({ q: "_" }, later(9000)).length, 0);
});

test("C・D: 日付は日本時間で、両端の日を含む。形の違う日付は断る", () => {
  reset();
  // 2031-03-01 23:30 JST(= 14:30 UTC)と 2031-03-02 00:30 JST(= 15:30 UTC)
  const late = done(new Date("2031-03-01T14:30:00Z"), [seg("d1", "夜の会話")], "夜", "夜");
  const next = done(new Date("2031-03-01T15:30:00Z"), [seg("d2", "日付をまたいだ会話")], "深夜", "深夜");
  const at = new Date("2031-03-03T00:00:00Z");
  assert.deepEqual(searchConversations({ from: "2031-03-01", to: "2031-03-01" }, at).map((x) => x.id), [late]);
  assert.deepEqual(searchConversations({ from: "2031-03-02", to: "2031-03-02" }, at).map((x) => x.id), [next]);
  assert.deepEqual(searchConversations({ from: "2031-03-01", to: "2031-03-02" }, at).map((x) => x.id), [next, late]);
  assert.throws(() => searchConversations({ from: "3/1" }, at), /YYYY-MM-DD/);
  assert.throws(() => searchConversations({ to: "2031-02-30x" }, at), /YYYY-MM-DD/);
});

test("F: 残す印を付けた会話だけを探せ、バックアップの写しに足す", () => {
  reset();
  const a = done(T0, [seg("k1", "家族で旅行の話"), seg("k2", "次は北海道", { is_user: false, speaker: "SPEAKER_01" })], "旅行", "北海道");
  done(later(600), [seg("k3", "残さない会話")], "ほか", "ほか");
  assert.ok(setKeep(a, true)!.keep);
  assert.equal(setKeep(99999, true), null);
  assert.deepEqual(searchConversations({ kept: true }, later(9000)).map((x) => x.id), [a]);
  const file = path.join(tempDir("voice-kept-"), "copy.db");
  new Database(file).close();
  assert.equal(copyKeptInto(file), 1);
  const out = new Database(file, { readonly: true });
  try {
    assert.deepEqual(out.prepare("SELECT id, title FROM voice_kept_conversations").all(), [{ id: a, title: "旅行" }]);
    assert.deepEqual(
      (out.prepare("SELECT text, is_user FROM voice_kept_segments ORDER BY id").all() as { text: string; is_user: number }[]).map((r) => [r.text, r.is_user]),
      [
        ["家族で旅行の話", 1],
        ["次は北海道", 0],
      ]
    );
  } finally {
    out.close();
  }
  assert.ok(!setKeep(a, false)!.keep);
  assert.deepEqual(searchConversations({ kept: true }, later(9000)), []);
});

test("F: バックアップには残す会話が入り、動いている台帳には入らない", async () => {
  reset();
  const a = done(T0, [seg("b1", "残す会話の全文")], "残す", "残す");
  setKeep(a, true);
  const identity = await generateIdentity();
  process.env.BACKUP_AGE_RECIPIENT = await identityToRecipient(identity);
  try {
    const r = await backupRoute(new NextRequest("http://localhost/api/backup"));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("x-voice-kept"), "1");
    const d = new Decrypter();
    d.addIdentity(identity);
    const plain = await d.decrypt(new Uint8Array(await r.arrayBuffer()));
    const file = path.join(tempDir("voice-backup-"), "b.db");
    fs.writeFileSync(file, gunzipSync(plain));
    const out = new Database(file, { readonly: true });
    try {
      assert.deepEqual(out.prepare("SELECT text FROM voice_kept_segments").all(), [{ text: "残す会話の全文" }]);
    } finally {
      out.close();
    }
  } finally {
    delete process.env.BACKUP_AGE_RECIPIENT;
  }
  const live = getDb().all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'voice%'`);
  assert.deepEqual(live, [], "動いている todo.db には足さない");
});

test("E: まとめの材料は、その日(週)に始まった会話。週は月曜から。同じ期間は書き直す", () => {
  reset();
  // 2031-03-03 は月曜
  const mon = done(new Date("2031-03-03T01:00:00Z"), [seg("e1", "月曜の会話")], "月曜", "月曜の要約");
  const tue = done(new Date("2031-03-04T01:00:00Z"), [seg("e2", "火曜の会話")], "火曜", "火曜の要約");
  done(new Date("2031-03-10T01:00:00Z"), [seg("e3", "次の週の会話")], "次週", "次週");
  const at = new Date("2031-03-11T00:00:00Z");
  const day = digestContext("day", "2031-03-04", at);
  assert.deepEqual(day.conversations.map((c) => c.id), [tue]);
  assert.equal(day.conversations[0].summary, "火曜の要約");
  assert.equal("segments" in day.conversations[0], false, "全文は付けない");
  assert.equal(day.existing, null);
  assert.throws(() => digestContext("week", "2031-03-04", at), /月曜/);
  assert.throws(() => digestContext("month", "2031-03-03", at), /kind/);
  addDigest({ kind: "day", period_start: "2031-03-04", text: "火曜は1件\n(タスク無し)会話で出た: 棚を作りたい" }, "ai:claude-code:voice", at);
  const week = digestContext("week", "2031-03-03", at);
  assert.equal(week.periodEnd, "2031-03-09");
  assert.deepEqual(week.conversations.map((c) => c.id), [mon, tue], "古い順");
  assert.deepEqual(week.dayDigests.map((d) => d.text), ["火曜は1件\n(タスク無し)会話で出た: 棚を作りたい"]);
  addDigest({ kind: "day", period_start: "2031-03-04", text: "火曜は1件(直した)\n(タスク無し)の行は無し" }, "ai:claude-code:voice", at);
  addDigest({ kind: "week", period_start: "2031-03-03", text: "週は2件" }, "ai:claude-code:voice", at);
  assert.deepEqual(listDigests().map((d) => [d.kind, d.periodStart, d.text]), [
    ["day", "2031-03-04", "火曜は1件(直した)"],
    ["week", "2031-03-03", "週は2件"],
  ]);
  assert.equal(digestContext("day", "2031-03-04", at).existing?.text, "火曜は1件(直した)\n(タスク無し)の行は無し");
  assert.throws(() => addDigest({ kind: "day", period_start: "2031-03-04", text: " " }, "ai:claude-code:voice", at), /まとめを書いて/);
  assert.throws(() => addDigest({ kind: "day", period_start: "2031-03-04", text: "x".repeat(4001) }, "ai:claude-code:voice", at), /4000字まで/);
});

test("MCP: 探す・読む・まとめるのも、聞き取りAIとプライベートAIだけ", async () => {
  reset();
  const id = done(new Date(Date.now() - 3 * 3600_000), [seg("m9", "MCPで探す会話")], "探す", "探す要約");
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const server = { registerTool: (name: string, _meta: unknown, fn: never) => tools.set(name, fn) };
  const call = (actor: string, name: string, args: Record<string, unknown> = {}) => {
    tools.clear();
    registerVoiceTools(server as never, { actor: () => actor });
    return tools.get(name)!(args);
  };
  // 会話が始まった日(日本時間)。深夜に回しても日がずれない
  const today = jstDay(getConversation(id)!.startedAt);
  for (const [name, args] of [
    ["voice_search", { q: "探す" }],
    ["voice_get", { id }],
    ["voice_digest_context", { kind: "day", period_start: today }],
    ["voice_add_digest", { kind: "day", period_start: today, text: "x" }],
  ] as const) {
    const r = await call("ai:claude-code:app-dev", name, args);
    assert.ok(r.isError && /聞き取りAI/.test(r.content[0].text), `${name} を開発AIは使えない`);
  }
  assert.deepEqual(JSON.parse((await call("ai:claude-code:voice", "voice_search", { q: "探す" })).content[0].text).conversations.map((c: { id: number }) => c.id), [id]);
  assert.equal(JSON.parse((await call("ai:claude-code:private", "voice_get", { id })).content[0].text).conversation.segments.length, 1);
  assert.ok((await call("ai:claude-code:voice", "voice_get", { id: 99999 })).isError);
  const ctx = JSON.parse((await call("ai:claude-code:voice", "voice_digest_context", { kind: "day", period_start: today })).content[0].text);
  assert.deepEqual(ctx.conversations.map((c: { id: number }) => c.id), [id]);
  const added = JSON.parse((await call("ai:claude-code:voice", "voice_add_digest", { kind: "day", period_start: today, text: "今日は1件\n(タスク無し)の行は無し" })).content[0].text);
  assert.equal(added.digest.createdBy, "ai:claude-code:voice");
});

test("口: 画面で言葉で探す・残す印・まとめは人間だけ", async () => {
  reset();
  const id = done(T0, [seg("r9", "口で探す会話")], "口", "口の要約");
  const req = (url: string, init: { headers?: Record<string, string>; method?: string; body?: string } = {}) =>
    new NextRequest(`http://localhost${url}`, { method: init.method ?? "GET", headers: init.headers, body: init.body });
  const found = (await (await listRoute(req("/api/voice?q=%E5%8F%A3%E3%81%A7"))).json()) as { conversations: { id: number }[] };
  assert.deepEqual(found.conversations.map((c) => c.id), [id]);
  assert.equal((await listRoute(req("/api/voice?from=bad"))).status, 400);
  const params = { params: Promise.resolve({ id: String(id) }) };
  const patch = (body: string) => keepRoute(req(`/api/voice/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body }), params);
  assert.equal((await patch(JSON.stringify({ keep: "yes" }))).status, 400);
  assert.equal(((await (await patch(JSON.stringify({ keep: true }))).json()) as { conversation: { keep: boolean } }).conversation.keep, true);
  const kept = (await (await listRoute(req("/api/voice?kept=1"))).json()) as { conversations: { id: number }[] };
  assert.deepEqual(kept.conversations.map((c) => c.id), [id]);
  addDigest({ kind: "day", period_start: "2031-03-01", text: "口のまとめ\n(タスク無し)の行は無し" }, "ai:claude-code:voice");
  assert.equal(((await (await digestsRoute(req("/api/voice/digests"))).json()) as { digests: unknown[] }).digests.length, 1);
  process.env.API_TOKEN = "vc-398";
  try {
    const ai = { authorization: "Bearer vc-398", "x-actor-id": "claude-code:voice" };
    assert.equal((await digestsRoute(req("/api/voice/digests", { headers: ai }))).status, 403);
    assert.equal((await keepRoute(req(`/api/voice/${id}`, { method: "PATCH", headers: { ...ai, "content-type": "application/json" }, body: "{\"keep\":false}" }), params)).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("#474 会話に付いたタスクを番号と題名で引く。重なった番号は1回だけ、消したタスクは返さない", async () => {
  const { createTask, deleteTask, taskRefs } = await import("../lib/tasks");
  const a = createTask({ title: "R474 予約する", status: "inbox" }, "human");
  const b = createTask({ title: "R474 回答する", status: "inbox" }, "human");
  const gone = createTask({ title: "R474 消す", status: "inbox" }, "human");
  deleteTask(gone.id, "human");
  const refs = taskRefs([a.id, b.id, a.id, gone.id, "no-such-id"]);
  assert.deepEqual(
    refs.map((r) => [r.seq, r.title]).sort(),
    [[a.seq, "R474 予約する"], [b.seq, "R474 回答する"]].sort()
  );
  assert.deepEqual(taskRefs([]), []);
});
