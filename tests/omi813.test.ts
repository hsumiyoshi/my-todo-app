/**
 * #813 聞き取り: Omi が会話の終わりに送る要約(Memory Creation Webhook)も受け、聞き取りの画面に出す。
 * 人間は「Omi の要約のほうが精度がいいと思うので、そっちに寄せて」と頼んだ。聞き取りAIがやる事を拾う働きは残す。
 * #1131 で、送りの全文も残し、Omi の会話1つを聞き取りの1件にした(時刻の重なりで結ぶのはやめた。下書きの取り込みは tests/voice1131.test.ts)。
 * 会話の中身は、試しに作った物だけを使う
 */
import "./setup";
import { tempDir } from "./tmpdir";
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getVoiceDb } from "../lib/voice/db";
import {
  copyKeptInto,
  deleteConversation,
  getConversation,
  isOmiConversation,
  listConversations,
  markProcessed,
  OMI_LIMITS,
  pendingConversations,
  receiveOmiConversation,
  receiveSegments,
  searchConversations,
  setKeep,
  webhookKey,
  type VoiceConversation,
} from "../lib/voice/store";
import { registerVoiceTools } from "../lib/voice/mcp";
import { POST as omiRoute } from "../app/api/voice/omi/route";
import { GET as listRoute } from "../app/api/voice/route";

const T0 = new Date("2031-05-01T09:00:00Z");
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
const iso = (sec: number) => at(sec).toISOString();
const seg = (id: string, text: string) => ({ id, text, speaker: "SPEAKER_00", is_user: true, start: 0, end: 1 });
const reset = () => {
  const db = getVoiceDb();
  db.run(sql`DELETE FROM voice_segments`);
  db.run(sql`DELETE FROM voice_conversations`);
  db.run(sql`DELETE FROM voice_omi_summaries`);
};
/** Omi の見本(docs の Webhook payload)と同じ形の送り */
const memory = (id: string, fromSec: number, toSec: number, structured: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id,
  created_at: iso(toSec + 5),
  started_at: iso(fromSec),
  finished_at: iso(toSec),
  transcript_segments: [
    { text: "水筒を出しておいて", speaker: "SPEAKER_00", speakerId: 0, is_user: true, start: 0, end: 2 },
    { text: "雨具もいるね", speaker: "SPEAKER_01", speakerId: 1, speaker_name: "Speaker 1", is_user: false, start: 3, end: 5 },
  ],
  structured: {
    title: "遠足の持ち物",
    overview: "金曜の遠足に、水筒と雨具を持たせる話をした",
    emoji: "🎒",
    category: "family",
    action_items: [{ description: "雨具を出しておく", completed: false }],
    events: [{ title: "遠足", start: "2031-05-09T00:00:00Z", duration: 360, description: "雨なら延期", created: false }],
    ...structured,
  },
  apps_response: [],
  discarded: false,
  ...extra,
});
/** Omi の会話の1件(全文つき) */
const row = (omiId: string, now = at(100_000)): VoiceConversation | null => {
  const r = getVoiceDb().get<{ id: number }>(sql`SELECT id FROM voice_conversations WHERE omi_id = ${omiId}`);
  return r ? getConversation(r.id, now) : null;
};
const omiOf = (omiId: string) => row(omiId)!.omi[0];

test("見分ける: 会話ができた時の送りと、即時送信の送り", () => {
  assert.ok(isOmiConversation(memory("m", 0, 60)));
  assert.ok(isOmiConversation({ id: "x", transcript_segments: [] }), "structured が無くても、全文の配列があれば会話の送り");
  assert.ok(!isOmiConversation({ segments: [], session_id: "u" }));
  assert.ok(!isOmiConversation([{ text: "配列" }]));
  assert.ok(!isOmiConversation(null));
});

test("受ける: 要約・やる事・予定と全文を、Omi の会話の1件に残す。時刻は録った時刻。同じ id は書き直す", () => {
  reset();
  const r = receiveOmiConversation(memory("omi-1", 0, 300), at(4000));
  assert.ok(r.stored && r.id);
  const c = row("omi-1")!;
  assert.equal(c.id, r.id);
  assert.equal(c.source, "omi");
  assert.equal(c.state, "closed", "聞き取りAIの要約を待つ");
  assert.deepEqual([c.startedAt, c.lastAt], [iso(0), iso(300)], "届いた時刻(4000秒)でなく、録った時刻");
  assert.ok(c.omiText);
  assert.deepEqual(
    c.segments!.map((s) => [s.text, s.speaker, s.isUser, s.receivedAt]),
    [
      ["水筒を出しておいて", "SPEAKER_00", true, iso(0)],
      ["雨具もいるね", "Speaker 1", false, iso(3)],
    ],
    "全文も残す(#1131)。名前があれば名前、文の時刻は会話の始まりからの秒"
  );
  assert.equal(c.chars, "水筒を出しておいて".length + "雨具もいるね".length);
  const o = c.omi[0];
  assert.equal(c.omi.length, 1);
  assert.equal(o.omiId, "omi-1");
  assert.equal(o.title, "遠足の持ち物");
  assert.equal(o.emoji, "🎒");
  assert.equal(o.category, "family");
  assert.deepEqual(o.actionItems, [{ description: "雨具を出しておく", completed: false }]);
  assert.deepEqual(o.events, [{ title: "遠足", start: "2031-05-09T00:00:00.000Z", duration: 360, description: "雨なら延期" }]);
  assert.equal(o.startedAt, iso(0));
  assert.equal(o.finishedAt, iso(300));

  // 作り直した会話は、同じ id で届く。要約も全文も書き直す
  const again = receiveOmiConversation(
    memory("omi-1", 0, 300, { title: "遠足の持ち物(直し)", action_items: [] }, { transcript_segments: [{ text: "直した全文", is_user: true, start: 1, end: 2 }] }),
    at(5000)
  );
  assert.equal(again.id, r.id, "同じ行を書き直す");
  const c2 = row("omi-1")!;
  assert.equal(listConversations(50, at(6000)).length, 1);
  assert.equal(c2.omi[0].title, "遠足の持ち物(直し)");
  assert.deepEqual(c2.omi[0].actionItems, []);
  assert.equal(c2.omi[0].receivedAt, at(5000).toISOString());
  assert.deepEqual(c2.segments!.map((s) => s.text), ["直した全文"]);
  // 要約の無い送り(料金の枠を使い切って、要約が後回しの時)では、前の要約を消さない
  receiveOmiConversation({ id: "omi-1", started_at: iso(0), finished_at: iso(300), transcript_segments: [{ text: "後回しの全文", start: 0, end: 1 }] }, at(6000));
  assert.equal(omiOf("omi-1").title, "遠足の持ち物(直し)");
  assert.deepEqual(row("omi-1")!.segments!.map((s) => s.text), ["後回しの全文"]);
});

test("受ける: Omi が捨てた会話は、手の付いていない物なら消す。中身の無い送りは残さない。id の無い送りは断る", () => {
  reset();
  receiveOmiConversation(memory("omi-d", 0, 60), at(100));
  assert.ok(row("omi-d"));
  assert.deepEqual(receiveOmiConversation(memory("omi-d", 0, 60, {}, { discarded: true }), at(200)), { stored: false, id: null, reason: "discarded" });
  assert.equal(row("omi-d"), null, "前に残した会話も消す");
  assert.equal(getVoiceDb().all(sql`SELECT * FROM voice_omi_summaries`).length, 0);
  // 聞き取りAIが要約した会話は、Omi が捨てても会話を残す(タスクが付いている)。Omi の要約だけ消す
  const kept = receiveOmiConversation(memory("omi-done", 1000, 1060), at(1100)).id!;
  markProcessed(kept, { title: "要約", summary: "要約した", task_ids: ["t-1"] }, "ai:claude-code:voice", at(1200));
  assert.equal(receiveOmiConversation(memory("omi-done", 1000, 1060, {}, { discarded: true }), at(1300)).id, kept);
  assert.equal(row("omi-done")!.omi.length, 0);
  assert.equal(row("omi-done")!.summary, "要約した");
  assert.deepEqual(
    receiveOmiConversation({ id: "omi-empty", started_at: iso(0), finished_at: iso(10), structured: { title: "", overview: "  ", action_items: [], events: [] } }, at(20)),
    { stored: false, id: null, reason: "empty" }
  );
  assert.equal(row("omi-empty"), null);
  assert.throws(() => receiveOmiConversation({ structured: { title: "id が無い" } }), /id/);
  assert.throws(() => receiveOmiConversation({ segments: [] }), /structured/);
});

test("受ける: 長い文は切って残す。数が多い物は上限まで。形の違う物は捨てる", () => {
  reset();
  const many = Array.from({ length: OMI_LIMITS.items + 5 }, (_, i) => ({ description: `やる事${i}`, completed: i === 0 }));
  receiveOmiConversation(
    memory("omi-long", 0, 60, {
      title: "題".repeat(OMI_LIMITS.title + 10),
      overview: "要".repeat(OMI_LIMITS.overview + 10),
      action_items: [...many.slice(0, 2), "文字だけのやる事", { completed: true }, ...many.slice(2)],
      events: [{ title: "時刻の無い予定" }, { description: "題の無い予定" }, "形の違う予定", { title: "時刻の壊れた予定", start: "あした", duration: "長い" }],
    }, { started_at: "壊れた時刻", created_at: iso(5), finished_at: null }),
    at(100)
  );
  const o = omiOf("omi-long");
  assert.equal(o.title!.length, OMI_LIMITS.title);
  assert.equal(o.overview!.length, OMI_LIMITS.overview);
  assert.equal(o.actionItems.length, OMI_LIMITS.items - 1, "上限で切ってから、題の無い物を捨てる");
  assert.deepEqual(o.actionItems[0], { description: "やる事0", completed: true });
  assert.deepEqual(o.actionItems[2], { description: "文字だけのやる事", completed: false }, "文字だけのやる事も読む");
  assert.deepEqual(
    o.events.map((e) => [e.title, e.start, e.duration]),
    [
      ["時刻の無い予定", null, null],
      ["時刻の壊れた予定", null, null],
    ]
  );
  assert.equal(o.startedAt, iso(5), "始まりが読めなければ、作った時刻を使う");
  assert.equal(o.finishedAt, iso(5), "終わりが無ければ、始まりと同じ");
  assert.equal(row("omi-long")!.startedAt, iso(5));
});

test("受ける: Omi のアプリの結果も残す(apps_response と apps_results の両方を読む)", () => {
  reset();
  receiveOmiConversation(
    memory("omi-app", 0, 60, {}, { apps_response: [{ app_id: "notes", content: "## 見出し\n- 細かいまとめ" }, { app_id: "empty", content: "" }], apps_results: ["文字だけの結果"] }),
    at(100)
  );
  assert.deepEqual(omiOf("omi-app").apps, [
    { app: "notes", content: "## 見出し\n- 細かいまとめ" },
    { app: null, content: "文字だけの結果" },
  ]);
});

test("探す: 全文に無い言葉でも、その会話の Omi の要約にあれば見つかる。ほかの会話の要約では拾わない", () => {
  reset();
  const a = receiveOmiConversation(memory("omi-s", 0, 30, { title: "町内会", overview: "回覧板を隣に回す" }), at(100)).id;
  const b = receiveOmiConversation(memory("omi-far", 2000, 2100, { title: "別の話", overview: "回覧板の別の話" }, { transcript_segments: [{ text: "買い物の話", start: 0, end: 1 }] }), at(2200)).id;
  assert.deepEqual(searchConversations({ q: "回覧板" }, at(3000)).map((c) => c.id), [b, a], "録った時刻の新しい順");
  assert.deepEqual(searchConversations({ q: "町内会" }, at(3000)).map((c) => c.id), [a], "題名でも見つかる");
  assert.deepEqual(searchConversations({ q: "町内会 買い物" }, at(3000)), [], "全部の言葉が、同じ会話に入る物");
  assert.deepEqual(searchConversations({ q: "買い物" }, at(3000)).map((c) => c.id), [b], "全文で探すのは今のまま");
  const hit = searchConversations({ q: "回覧板" }, at(3000)).find((c) => c.id === a)!;
  assert.deepEqual(
    hit.hits?.map((h) => h.field),
    ["summary"],
    "Omi の要約に当たった所を返す"
  );
  assert.deepEqual(searchConversations({ q: "回覧板", kept: true }, at(3000)), []);
});

test("消す: Omi の会話を消すと、要約も消え、送り直されても作り直さない", () => {
  reset();
  const a = receiveOmiConversation(memory("omi-del", 0, 30), at(100)).id!;
  receiveOmiConversation(memory("omi-keep", 5000, 5060), at(5100));
  assert.ok(deleteConversation(a));
  const left = getVoiceDb().all<{ omi_id: string }>(sql`SELECT omi_id FROM voice_omi_summaries`).map((r) => r.omi_id);
  assert.deepEqual(left, ["omi-keep"], "消したつもりの話を、要約に残さない");
  assert.equal(getVoiceDb().all(sql`SELECT * FROM voice_segments WHERE conversation_id = ${a}`).length, 0);
  assert.deepEqual(receiveOmiConversation(memory("omi-del", 0, 30), at(200)), { stored: false, id: null, reason: "deleted" });
  assert.equal(row("omi-del"), null);
  assert.ok(!deleteConversation(a), "2回は消せない");
});

test("残す: 残す会話のバックアップの写しに、その会話の Omi の要約も入れる", () => {
  reset();
  const a = receiveOmiConversation(memory("omi-span", 0, 330, { title: "残す要約" }), at(400)).id!;
  receiveOmiConversation(memory("omi-other", 5000, 5030, { title: "残さない要約" }), at(5100));
  setKeep(a, true);
  const file = path.join(tempDir("voice-omi-kept-"), "copy.db");
  new Database(file).close();
  assert.equal(copyKeptInto(file), 1);
  const out = new Database(file, { readonly: true });
  try {
    assert.deepEqual(out.prepare("SELECT title FROM voice_kept_omi").all(), [{ title: "残す要約" }]);
    assert.deepEqual(
      (out.prepare("SELECT text FROM voice_kept_segments ORDER BY id").all() as { text: string }[]).map((r) => r.text),
      ["水筒を出しておいて", "雨具もいるね"],
      "Omi の全文も残す"
    );
  } finally {
    out.close();
  }
});

test("MCP: 聞き取りAIは、Omi の会話を全文と要約つきで読める。ほかのAIは今のまま読めない", async () => {
  reset();
  const id = receiveOmiConversation(memory("omi-mcp", 0, 60, { title: "MCP の要約" }), at(100)).id!;
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const server = { registerTool: (name: string, _meta: unknown, fn: never) => tools.set(name, fn) };
  const call = (actor: string, name: string, args: Record<string, unknown> = {}) => {
    tools.clear();
    registerVoiceTools(server as never, { actor: () => actor });
    return tools.get(name)!(args);
  };
  const pending = JSON.parse((await call("ai:claude-code:voice", "voice_pending")).content[0].text) as {
    conversations: { id: number; source: string; omi: { title: string }[]; segments: { text: string }[] }[];
  };
  assert.deepEqual(
    pending.conversations.map((c) => [c.id, c.source, c.omi.map((o) => o.title), c.segments.length]),
    [[id, "omi", ["MCP の要約"], 2]],
    "Omi の会話は、届いたらすぐ聞き取りAIに回す"
  );
  const got = JSON.parse((await call("ai:claude-code:private", "voice_get", { id })).content[0].text) as { conversation: { omi: unknown[] } };
  assert.equal(got.conversation.omi.length, 1);
  for (const actor of ["ai:claude-code:app-dev", "ai:claude-code:haruki"]) {
    assert.ok((await call(actor, "voice_get", { id })).isError, `${actor} は読めない`);
  }
  // 聞き取りAIの要約は今のまま残せる(やる事を拾う働きを残す)
  const done = markProcessed(id, { title: "AI の題名", summary: "AI の要約" }, "ai:claude-code:voice");
  assert.equal(done.summary, "AI の要約");
  assert.equal(done.omi.length, 1);
  assert.deepEqual(pendingConversations(), []);
});

test("口: 同じ送り先で2つの送りを受け、空の返事を返す。鍵が違えば断る。一覧に Omi の会話も並ぶ", async () => {
  reset();
  const key = webhookKey();
  const post = (k: string, body: unknown) =>
    omiRoute(
      new NextRequest(`http://localhost/api/voice/omi?key=${encodeURIComponent(k)}&uid=u1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    );
  assert.equal((await post("wrong", memory("omi-r0", 0, 10))).status, 401);
  const live = await post(key, { segments: [seg("rt-1", "即時送信の文")], session_id: "u1" });
  assert.equal(live.status, 200);
  // 1時間前に録った会話(本体に録りためた物)が、今届いた
  const hourAgo = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
  const mem = await post(key, memory("omi-r1", 0, 0, { title: "口から届いた要約" }, { started_at: hourAgo(3600), finished_at: hourAgo(3500) }));
  assert.equal(mem.status, 200);
  assert.deepEqual(await mem.json(), {}, "message を返すと Omi が通知にするので、空で返す");
  assert.equal((await post(key, { id: "", structured: { title: "x" } })).status, 400);

  const req = (url: string) => new NextRequest(`http://localhost${url}`);
  const list = (await (await listRoute(req("/api/voice"))).json()) as { conversations: { preview: string; source: string; omi: { title: string }[] }[]; omiOnly?: unknown };
  assert.deepEqual(
    list.conversations.map((c) => [c.source, c.omi[0]?.title ?? c.preview]),
    [
      ["live", "即時送信の文"],
      ["omi", "口から届いた要約"],
    ],
    "録った時刻の新しい順。Omi の会話も同じ一覧に入る"
  );
  assert.equal(list.omiOnly, undefined, "前の omiOnly は無くした");
});

test("口: 会話ができた時の送りは全文を付けてくるので、即時送信より大きくても受ける。上限を超えれば断る", async () => {
  reset();
  const key = webhookKey();
  const post = (body: string) =>
    omiRoute(new NextRequest(`http://localhost/api/voice/omi?key=${encodeURIComponent(key)}`, { method: "POST", headers: { "content-type": "application/json" }, body }));
  const long = memory("omi-big", 0, 7200, {}, { transcript_segments: Array.from({ length: 400 }, (_, i) => ({ text: "あ".repeat(4000), is_user: true, start: i * 18, end: i * 18 + 18 })) });
  assert.equal((await post(JSON.stringify(long))).status, 200, "1MB を超えても、会話の送りなら受ける");
  assert.equal(row("omi-big")!.chars, 400 * 4000, "2時間の会話の全文を残す");
  const huge = memory("omi-huge", 0, 7200, {}, { transcript_segments: [{ text: "あ".repeat(3_000_001), is_user: true, start: 0, end: 7200 }] });
  assert.equal((await post(JSON.stringify(huge))).status, 413);
  assert.equal(row("omi-huge"), null, "断った送りは残さない");
  const bigLive = JSON.stringify({ segments: [seg("big", "x".repeat(1_000_001))] });
  assert.equal((await post(bigLive)).status, 413, "即時送信の上限は今のまま");
});

test("受ける: 終わりが始まりより前に書かれていても、前後を入れ替えて残す", () => {
  reset();
  receiveOmiConversation(memory("omi-swap", 300, 0), at(400));
  const o = omiOf("omi-swap");
  assert.deepEqual([o.startedAt, o.finishedAt], [iso(0), iso(300)]);
  assert.deepEqual([row("omi-swap")!.startedAt, row("omi-swap")!.lastAt], [iso(0), iso(300)]);
});
