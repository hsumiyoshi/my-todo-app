/**
 * #813 聞き取り: Omi が会話の終わりに送る要約(Memory Creation Webhook)も受け、聞き取りの画面に出す。
 * 人間は「Omi の要約のほうが精度がいいと思うので、そっちに寄せて」と頼んだ。聞き取りAIがやる事を拾う働きは残す。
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
  deleteOmiSummary,
  GAP_SEC,
  getConversation,
  isOmiConversation,
  listConversations,
  markProcessed,
  OMI_LIMITS,
  OMI_MARGIN_SEC,
  omiOnlySummaries,
  pendingConversations,
  receiveOmiConversation,
  receiveSegments,
  searchConversations,
  setKeep,
  webhookKey,
} from "../lib/voice/store";
import { registerVoiceTools } from "../lib/voice/mcp";
import { POST as omiRoute } from "../app/api/voice/omi/route";
import { GET as listRoute } from "../app/api/voice/route";
import { DELETE as summaryDeleteRoute } from "../app/api/voice/summaries/[id]/route";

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
  transcript_segments: [{ text: "全文は残さない", speaker: "SPEAKER_00", speakerId: 0, is_user: true, start: 0, end: 1 }],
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
/** こちらの会話を1つ作る(sec の時刻に1文ずつ届く) */
const conversation = (prefix: string, secs: number[]) => {
  let id: number | null = null;
  for (const s of secs) id = receiveSegments({ segments: [seg(`${prefix}-${s}`, `${prefix} の ${s} 秒の文`)] }, at(s)).conversationId;
  return id!;
};

test("見分ける: 会話ができた時の送りと、即時送信の送り", () => {
  assert.ok(isOmiConversation(memory("m", 0, 60)));
  assert.ok(isOmiConversation({ id: "x", transcript_segments: [] }), "structured が無くても、全文の配列があれば会話の送り");
  assert.ok(!isOmiConversation({ segments: [], session_id: "u" }));
  assert.ok(!isOmiConversation([{ text: "配列" }]));
  assert.ok(!isOmiConversation(null));
});

test("受ける: 要約・やる事・予定を残し、全文は残さない。同じ id は書き直す", () => {
  reset();
  const r = receiveOmiConversation(memory("omi-1", 0, 300), at(400));
  assert.ok(r.stored && r.id);
  const [o] = omiOnlySummaries({});
  assert.equal(o.omiId, "omi-1");
  assert.equal(o.title, "遠足の持ち物");
  assert.equal(o.emoji, "🎒");
  assert.equal(o.category, "family");
  assert.deepEqual(o.actionItems, [{ description: "雨具を出しておく", completed: false }]);
  assert.deepEqual(o.events, [{ title: "遠足", start: "2031-05-09T00:00:00.000Z", duration: 360, description: "雨なら延期" }]);
  assert.equal(o.startedAt, iso(0));
  assert.equal(o.finishedAt, iso(300));
  const cols = getVoiceDb().all<{ name: string }>(sql`SELECT name FROM pragma_table_info('voice_omi_summaries')`).map((c) => c.name);
  assert.ok(!cols.some((c) => /transcript|segment/.test(c)), "全文の列を持たない");
  const raw = JSON.stringify(getVoiceDb().all(sql`SELECT * FROM voice_omi_summaries`));
  assert.ok(!raw.includes("全文は残さない"), "全文の文が、どの列にも入らない");

  // 作り直した要約は、同じ id で届く
  const again = receiveOmiConversation(memory("omi-1", 0, 300, { title: "遠足の持ち物(直し)", action_items: [] }), at(500));
  assert.equal(again.id, r.id, "同じ行を書き直す");
  const list = omiOnlySummaries({});
  assert.equal(list.length, 1);
  assert.equal(list[0].title, "遠足の持ち物(直し)");
  assert.deepEqual(list[0].actionItems, []);
  assert.equal(list[0].receivedAt, at(500).toISOString());
});

test("受ける: Omi が捨てた会話は消す。中身の無い送りは残さない。id の無い送りは断る", () => {
  reset();
  receiveOmiConversation(memory("omi-d", 0, 60), at(100));
  assert.equal(omiOnlySummaries({}).length, 1);
  assert.deepEqual(receiveOmiConversation(memory("omi-d", 0, 60, {}, { discarded: true }), at(200)), { stored: false, id: null });
  assert.equal(omiOnlySummaries({}).length, 0, "前に残した要約も消す");
  assert.deepEqual(
    receiveOmiConversation({ id: "omi-empty", started_at: iso(0), finished_at: iso(10), structured: { title: "", overview: "  ", action_items: [], events: [] } }, at(20)),
    { stored: false, id: null }
  );
  assert.equal(omiOnlySummaries({}).length, 0);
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
  const [o] = omiOnlySummaries({});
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
});

test("受ける: Omi のアプリの結果も残す(apps_response と apps_results の両方を読む)", () => {
  reset();
  receiveOmiConversation(
    memory("omi-app", 0, 60, {}, { apps_response: [{ app_id: "notes", content: "## 見出し\n- 細かいまとめ" }, { app_id: "empty", content: "" }], apps_results: ["文字だけの結果"] }),
    at(100)
  );
  const [o] = omiOnlySummaries({});
  assert.deepEqual(o.apps, [
    { app: "notes", content: "## 見出し\n- 細かいまとめ" },
    { app: null, content: "文字だけの結果" },
  ]);
});

test("結ぶ: 時刻の重なる会話に、Omi の要約が付く。重ならない会話には付かない", () => {
  reset();
  const a = conversation("a", [0, 30, 60]); // 0〜60秒
  const b = conversation("b", [600, 630]); // 10分後に区切れた次の会話
  receiveOmiConversation(memory("omi-a", 5, 70), at(200));
  receiveOmiConversation(memory("omi-b", 600, 640, { title: "買い物" }), at(700));
  const ca = getConversation(a, at(800))!;
  const cb = getConversation(b, at(800))!;
  assert.deepEqual(ca.omi.map((o) => o.omiId), ["omi-a"]);
  assert.deepEqual(cb.omi.map((o) => o.omiId), ["omi-b"]);
  assert.deepEqual(listConversations(50, at(800)).map((c) => [c.id, c.omi.map((o) => o.omiId)]), [
    [b, ["omi-b"]],
    [a, ["omi-a"]],
  ]);
  assert.deepEqual(omiOnlySummaries({}), [], "会話に付いた要約は、要約だけの会話に出さない");
});

test("結ぶ: こちらの時刻は届いた時刻なので、前後に少し幅を持たせる。幅は区切りの間より短い", () => {
  assert.ok(OMI_MARGIN_SEC < GAP_SEC, "隣の会話の要約まで拾わない");
  reset();
  const a = conversation("m", [100, 160]);
  // Omi の終わりが、こちらの始まりの少し前(届くのが遅れた分)
  receiveOmiConversation(memory("omi-before", 0, 100 - OMI_MARGIN_SEC), at(300));
  // 幅を1秒こえて前
  receiveOmiConversation(memory("omi-too-early", 0, 100 - OMI_MARGIN_SEC - 1), at(300));
  // こちらの終わりの少し後に始まる
  receiveOmiConversation(memory("omi-after", 160 + OMI_MARGIN_SEC, 400), at(500));
  receiveOmiConversation(memory("omi-too-late", 160 + OMI_MARGIN_SEC + 1, 400), at(500));
  assert.deepEqual(getConversation(a, at(600))!.omi.map((o) => o.omiId).sort(), ["omi-after", "omi-before"]);
  assert.deepEqual(omiOnlySummaries({}).map((o) => o.omiId).sort(), ["omi-too-early", "omi-too-late"]);
});

test("結ぶ: Omi が2つの会話をまとめた要約は、両方の会話に付く", () => {
  reset();
  const a = conversation("p", [0, 30]);
  const b = conversation("q", [300, 330]);
  receiveOmiConversation(memory("omi-both", 0, 330), at(400));
  assert.deepEqual(getConversation(a, at(500))!.omi.map((o) => o.omiId), ["omi-both"]);
  assert.deepEqual(getConversation(b, at(500))!.omi.map((o) => o.omiId), ["omi-both"]);
});

test("要約だけの会話: 言葉と日付で絞れる。残す印の絞りでは出さない", () => {
  reset();
  receiveOmiConversation(memory("omi-x", 0, 60, { title: "歯医者の予約", overview: "来週の火曜に歯医者" }), at(100));
  receiveOmiConversation(memory("omi-y", 86_400 * 3, 86_400 * 3 + 60, { title: "車の点検", overview: "オイル交換の話" }), at(86_400 * 3 + 100));
  assert.deepEqual(omiOnlySummaries({ q: "歯医者" }).map((o) => o.omiId), ["omi-x"]);
  assert.deepEqual(omiOnlySummaries({ q: "オイル 交換" }).map((o) => o.omiId), ["omi-y"], "要約の中の言葉も探す。全部の言葉が入る物");
  assert.deepEqual(omiOnlySummaries({ q: "歯医者 オイル" }), []);
  assert.deepEqual(omiOnlySummaries({ q: "100%" }), [], "% はただの文字");
  assert.deepEqual(omiOnlySummaries({ from: "2031-05-04" }).map((o) => o.omiId), ["omi-y"]);
  assert.deepEqual(omiOnlySummaries({ to: "2031-05-01" }).map((o) => o.omiId), ["omi-x"]);
  assert.deepEqual(omiOnlySummaries({}).map((o) => o.omiId), ["omi-y", "omi-x"], "新しい順");
  assert.deepEqual(omiOnlySummaries({ kept: true }), []);
  assert.throws(() => omiOnlySummaries({ from: "5/1" }), /from/);
});

test("探す: 会話の全文に無い言葉でも、重なる Omi の要約にあれば見つかる", () => {
  reset();
  const a = conversation("s", [0, 30]);
  const b = conversation("t", [600, 630]);
  receiveOmiConversation(memory("omi-s", 0, 30, { title: "町内会", overview: "回覧板を隣に回す" }), at(100));
  receiveOmiConversation(memory("omi-far", 2000, 2100, { overview: "回覧板の別の話" }), at(2200));
  assert.deepEqual(searchConversations({ q: "回覧板" }, at(3000)).map((c) => c.id), [a], "重ならない要約の言葉では、会話を拾わない");
  assert.deepEqual(searchConversations({ q: "町内会" }, at(3000)).map((c) => c.id), [a], "題名でも見つかる");
  assert.deepEqual(searchConversations({ q: "t の 600" }, at(3000)).map((c) => c.id), [b], "全文で探すのは今のまま");
  assert.deepEqual(omiOnlySummaries({ q: "回覧板" }).map((o) => o.omiId), ["omi-far"]);
});

test("消す: 会話を消すと、重なる Omi の要約も消える。要約だけの会話は1件ずつ消せる", () => {
  reset();
  const a = conversation("d", [0, 30]);
  receiveOmiConversation(memory("omi-del", 0, 30), at(100));
  receiveOmiConversation(memory("omi-keep", 5000, 5060), at(5100));
  assert.ok(deleteConversation(a));
  const left = getVoiceDb().all<{ omi_id: string }>(sql`SELECT omi_id FROM voice_omi_summaries`).map((r) => r.omi_id);
  assert.deepEqual(left, ["omi-keep"], "消したつもりの話を、要約に残さない");
  const [only] = omiOnlySummaries({});
  assert.ok(deleteOmiSummary(only.id));
  assert.ok(!deleteOmiSummary(only.id));
  assert.deepEqual(omiOnlySummaries({}), []);
});

test("残す: 残す会話のバックアップの写しに、重なる Omi の要約も入れる。2つの会話にまたがる要約は1回", () => {
  reset();
  const a = conversation("k", [0, 30]);
  const b = conversation("l", [300, 330]);
  conversation("n", [5000, 5030]);
  receiveOmiConversation(memory("omi-span", 0, 330, { title: "またがる要約" }), at(400));
  receiveOmiConversation(memory("omi-other", 5000, 5030, { title: "残さない要約" }), at(5100));
  setKeep(a, true);
  setKeep(b, true);
  const file = path.join(tempDir("voice-omi-kept-"), "copy.db");
  new Database(file).close();
  assert.equal(copyKeptInto(file), 2);
  const out = new Database(file, { readonly: true });
  try {
    assert.deepEqual(out.prepare("SELECT title FROM voice_kept_omi").all(), [{ title: "またがる要約" }]);
  } finally {
    out.close();
  }
});

test("MCP: 聞き取りAIは、読む会話に付いた Omi の要約も読める。ほかのAIは今のまま読めない", async () => {
  reset();
  const now = Date.now();
  const id = receiveSegments({ segments: [seg("mcp-1", "MCP で読む会話")] }, new Date(now - (GAP_SEC + 30) * 1000)).conversationId!;
  receiveOmiConversation(
    memory("omi-mcp", 0, 0, { title: "MCP の要約" }, { started_at: new Date(now - (GAP_SEC + 40) * 1000).toISOString(), finished_at: new Date(now - (GAP_SEC + 20) * 1000).toISOString() })
  );
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const server = { registerTool: (name: string, _meta: unknown, fn: never) => tools.set(name, fn) };
  const call = (actor: string, name: string, args: Record<string, unknown> = {}) => {
    tools.clear();
    registerVoiceTools(server as never, { actor: () => actor });
    return tools.get(name)!(args);
  };
  const pending = JSON.parse((await call("ai:claude-code:voice", "voice_pending")).content[0].text) as { conversations: { id: number; omi: { title: string }[] }[] };
  assert.deepEqual(pending.conversations.map((c) => [c.id, c.omi.map((o) => o.title)]), [[id, ["MCP の要約"]]]);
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

test("口: 同じ送り先で2つの送りを受け、空の返事を返す。鍵が違えば断る。画面の口は人間だけ", async () => {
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
  const mem = await post(key, memory("omi-r1", -3600, -3500, { title: "口から届いた要約" }));
  assert.equal(mem.status, 200);
  assert.deepEqual(await mem.json(), {}, "message を返すと Omi が通知にするので、空で返す");
  assert.equal((await post(key, { id: "", structured: { title: "x" } })).status, 400);

  const req = (url: string, headers: Record<string, string> = {}, method = "GET") => new NextRequest(`http://localhost${url}`, { method, headers });
  const list = (await (await listRoute(req("/api/voice"))).json()) as { conversations: { preview: string }[]; omiOnly: { id: number; title: string }[] };
  assert.equal(list.conversations[0].preview, "即時送信の文");
  assert.deepEqual(list.omiOnly.map((o) => o.title), ["口から届いた要約"], "要約だけの会話は omiOnly に返す");
  const sid = list.omiOnly[0].id;
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  process.env.API_TOKEN = "vc-813";
  try {
    const ai = { authorization: "Bearer vc-813", "x-actor-id": "claude-code:voice" };
    assert.equal((await summaryDeleteRoute(req(`/api/voice/summaries/${sid}`, ai, "DELETE"), params(String(sid)))).status, 403, "AIは消せない");
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal((await summaryDeleteRoute(req("/api/voice/summaries/abc", {}, "DELETE"), params("abc"))).status, 404);
  assert.equal((await summaryDeleteRoute(req(`/api/voice/summaries/${sid}`, {}, "DELETE"), params(String(sid)))).status, 200);
  assert.equal((await summaryDeleteRoute(req(`/api/voice/summaries/${sid}`, {}, "DELETE"), params(String(sid)))).status, 404);
  const kept = (await (await listRoute(req("/api/voice?kept=1"))).json()) as { omiOnly: unknown[] };
  assert.deepEqual(kept.omiOnly, []);
});

test("口: 会話ができた時の送りは全文を付けてくるので、即時送信より大きくても受ける。上限を超えれば断る", async () => {
  reset();
  const key = webhookKey();
  const post = (body: string) =>
    omiRoute(new NextRequest(`http://localhost/api/voice/omi?key=${encodeURIComponent(key)}`, { method: "POST", headers: { "content-type": "application/json" }, body }));
  const long = memory("omi-big", 0, 7200, {}, { transcript_segments: [{ text: "あ".repeat(1_500_000), is_user: true, start: 0, end: 7200 }] });
  assert.equal((await post(JSON.stringify(long))).status, 200, "1MB を超えても、会話の送りなら受ける");
  assert.equal(omiOnlySummaries({}).length, 1);
  const huge = memory("omi-huge", 0, 7200, {}, { transcript_segments: [{ text: "あ".repeat(3_000_001), is_user: true, start: 0, end: 7200 }] });
  assert.equal((await post(JSON.stringify(huge))).status, 413);
  assert.equal(omiOnlySummaries({}).length, 1, "断った送りは残さない");
  const bigLive = JSON.stringify({ segments: [seg("big", "x".repeat(1_000_001))] });
  assert.equal((await post(bigLive)).status, 413, "即時送信の上限は今のまま");
});

test("受ける: 終わりが始まりより前に書かれていても、前後を入れ替えて残す", () => {
  reset();
  receiveOmiConversation(memory("omi-swap", 300, 0), at(400));
  const [o] = omiOnlySummaries({});
  assert.deepEqual([o.startedAt, o.finishedAt], [iso(0), iso(300)]);
});
