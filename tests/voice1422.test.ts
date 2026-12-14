/**
 * #1422: 記録庫の週の報告を書く事業AI(と作業用の子)が、聞き取りの会話を読む。
 * - 人間は #1409 に「会話の中身は見ていいよ」と書いた。週の報告は事業AIと、その作業用の子が書く
 * - 読むだけ: voice_search・voice_get・voice_digest_context。要約・まとめ・引き継ぎは書けない
 * - 日の線: 日本時間の今日を1日目に数えて14日。それより前に録った会話は読めない
 * - 1日のまとめの材料に、持ち場ごとの引き継ぎは付けない(引き継ぎは宛先の AI が自分宛てだけ読む)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getVoiceDb } from "../lib/voice/db";
import { canReadVoice, isVoiceReader, NO_VOICE_ACCESS, VOICE_READ_DAYS, VOICE_READ_ONLY, voiceReadFrom } from "../lib/voice/access";
import { digestContext, jstDay, receiveSegments, searchConversations } from "../lib/voice/store";
import { addHandoff } from "../lib/voice/handoff";
import { registerVoiceTools } from "../lib/voice/mcp";

const VOICE = "ai:claude-code:voice";
const HARUKI = "ai:claude-code:haruki";
const KIROKUKO = "ai:claude-code:haruki-kirokuko";
const seg = (id: string, text: string) => ({ id, text, speaker: "SPEAKER_00", is_user: true, start: 0, end: 1 });
const reset = () => {
  const db = getVoiceDb();
  db.run(sql`DELETE FROM voice_segments`);
  db.run(sql`DELETE FROM voice_conversations`);
  db.run(sql`DELETE FROM voice_digests`);
  db.run(sql`DELETE FROM voice_handoffs`);
};
/** 会話を1件受けて、すぐ区切る(次の文が同じ会話に入らないように) */
const talk = (at: Date, id: string, text: string) => {
  const conversationId = receiveSegments({ segments: [seg(id, text)] }, at).conversationId!;
  getVoiceDb().run(sql`UPDATE voice_conversations SET state = 'closed' WHERE id = ${conversationId}`);
  return conversationId;
};

type Result = { content: { text: string }[]; isError?: boolean };
const call = (actor: string, name: string, args: Record<string, unknown> = {}): Promise<Result> => {
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<Result>>();
  const server = { registerTool: (n: string, _meta: unknown, fn: never) => tools.set(n, fn) };
  registerVoiceTools(server as never, { actor: () => actor });
  return tools.get(name)!(args);
};
const body = (r: Result) => JSON.parse(r.content[0].text);

test("読むだけのAI: 事業AIと作業用の子。読み書きのAI・似た名前・ほかの AI は入らない", () => {
  assert.ok(isVoiceReader(HARUKI));
  assert.ok(isVoiceReader(KIROKUKO), "作業用の子も読む");
  for (const other of ["ai:claude-code:harukix", "claude-code:haruki", "ai:claude-code:app-dev", VOICE, "ai:claude-code:private", "human"])
    assert.ok(!isVoiceReader(other), other);
  assert.ok(!canReadVoice(HARUKI), "読むだけ。読み書きのAIではない");
  assert.ok(!canReadVoice(KIROKUKO));
});

test("日の線: 日本時間の今日を1日目に数えて14日", () => {
  assert.equal(VOICE_READ_DAYS, 14);
  assert.equal(voiceReadFrom(new Date("2031-07-09T22:00:00Z")), "2031-06-27", "日本時間の 7/10 7:00 → 6/27 から");
  assert.equal(voiceReadFrom(new Date("2031-07-10T14:59:59Z")), "2031-06-27", "日本時間の 7/10 23:59 も同じ日");
  assert.equal(voiceReadFrom(new Date("2031-07-10T15:00:00Z")), "2031-06-28", "日本時間の 7/11 0:00 で1日進む");
});

test("探す: since より前に録った会話は出さない(日本時間の0時が境)", () => {
  reset();
  const edge = talk(new Date("2031-06-26T15:00:00Z"), "e1", "境の会話"); // 日本時間の 6/27 0:00
  const before = talk(new Date("2031-06-26T14:59:59Z"), "b1", "前の会話"); // 日本時間の 6/26 23:59
  const now = new Date("2031-07-09T22:00:00Z");
  const ids = (since?: string) => searchConversations({ since }, now).map((c) => c.id);
  assert.deepEqual(ids("2031-06-27"), [edge]);
  assert.deepEqual(ids(), [edge, before], "since が無ければ全部");
  assert.deepEqual(searchConversations({ since: "2031-06-27", from: "2031-06-01" }, now).map((c) => c.id), [edge], "from を前にしても since で切る");
});

test("まとめの材料: 期間の始まりが since より前なら断る", () => {
  reset();
  const now = new Date("2031-07-09T22:00:00Z");
  assert.throws(() => digestContext("week", "2031-06-23", now, "2031-06-27"), /直近14日\(日本時間の 2031-06-27 から\)/);
  assert.throws(() => digestContext("day", "2031-06-26", now, "2031-06-27"), /直近14日/);
  assert.equal(digestContext("day", "2031-06-27", now, "2031-06-27").periodStart, "2031-06-27", "since の日は読める");
  assert.equal(digestContext("week", "2031-06-30", now, "2031-06-27").periodStart, "2031-06-30");
  assert.equal(digestContext("week", "2031-06-23", now).periodStart, "2031-06-23", "since が無ければ断らない");
});

test("MCP: 事業AIは直近14日の会話を探して読める。古い会話は読めない", async () => {
  reset();
  const now = Date.now();
  const recent = talk(new Date(now - 2 * 86_400_000), "r1", "週の報告で読む会話");
  const old = talk(new Date(now - 20 * 86_400_000), "o1", "二十日前の会話");
  const since = voiceReadFrom();

  const found = body(await call(HARUKI, "voice_search", { q: "会話" }));
  assert.deepEqual(found.conversations.map((c: { id: number }) => c.id), [recent], "古い会話は出ない");
  assert.equal(found.readableFrom, since, "読める最初の日を返す");
  assert.ok(found.conversations[0].hits.length > 0, "全文から当たった所も返す");
  const wide = body(await call(KIROKUKO, "voice_search", { from: "2000-01-01" }));
  assert.deepEqual(wide.conversations.map((c: { id: number }) => c.id), [recent], "from を前にしても出ない");

  const one = body(await call(KIROKUKO, "voice_get", { id: recent }));
  assert.equal(one.conversation.segments[0].text, "週の報告で読む会話", "全文を読める");
  const refused = await call(KIROKUKO, "voice_get", { id: old });
  assert.ok(refused.isError);
  assert.match(refused.content[0].text, new RegExp(`直近14日\\(日本時間の ${since} から\\)`));
  assert.match((await call(HARUKI, "voice_get", { id: 999999 })).content[0].text, /会話が見つかりません/);
  // 境: 読める最初の日の日本時間0時に録った会話は読める。その1秒前は読めない(日付は日本時間で比べる)
  const edgeAt = new Date(`${since}T00:00:00+09:00`);
  const edge = talk(edgeAt, "g1", "境の会話");
  const justBefore = talk(new Date(edgeAt.getTime() - 1000), "g0", "境の前の会話");
  assert.ok(!(await call(HARUKI, "voice_get", { id: edge })).isError, "読める最初の日の0時は読める");
  assert.ok((await call(HARUKI, "voice_get", { id: justBefore })).isError, "その1秒前は読めない");

  const all = body(await call(VOICE, "voice_search", {}));
  assert.deepEqual(all.conversations.map((c: { id: number }) => c.id), [recent, edge, justBefore, old], "聞き取りAIは日の線なし");
  assert.equal(all.readableFrom, undefined);
  assert.ok(!(await call(VOICE, "voice_get", { id: old })).isError, "聞き取りAIは古い会話も読める");
});

test("MCP: 1日のまとめの材料に、読むだけのAIには引き継ぎを付けない", async () => {
  reset();
  const today = jstDay(new Date().toISOString());
  addHandoff({ day: today, area: "dev", text: "開発AIへの一行" }, VOICE);
  const reader = body(await call(HARUKI, "voice_digest_context", { kind: "day", period_start: today }));
  assert.equal(reader.periodStart, today);
  assert.equal(reader.handoffs, undefined, "ほかの宛先の引き継ぎを読ませない");
  const writer = body(await call(VOICE, "voice_digest_context", { kind: "day", period_start: today }));
  assert.equal(writer.handoffs.dev, "開発AIへの一行", "聞き取りAIには今までどおり付ける");
  const old = await call(HARUKI, "voice_digest_context", { kind: "day", period_start: "2000-01-03" });
  assert.ok(old.isError && /直近14日/.test(old.content[0].text), "古い期間は読めない");
});

test("MCP: 事業AIは書けない。開発AIは読めない", async () => {
  reset();
  const id = talk(new Date(Date.now() - 86_400_000), "w1", "書けない会話");
  const today = jstDay(new Date().toISOString());
  const writes: [string, Record<string, unknown>][] = [
    ["voice_pending", {}],
    ["voice_done", { id, title: "x", summary: "y" }],
    ["voice_add_digest", { kind: "day", period_start: today, text: "x" }],
    ["voice_add_handoff", { day: today, area: "business", text: "x" }],
  ];
  for (const [name, args] of writes) {
    const r = await call(KIROKUKO, name, args);
    assert.ok(r.isError, name);
    assert.equal(r.content[0].text, `Error: ${VOICE_READ_ONLY}`, name);
  }
  for (const name of ["voice_search", "voice_get", "voice_digest_context", "voice_pending"]) {
    const r = await call("ai:claude-code:app-dev", name, { id, kind: "day", period_start: today });
    assert.equal(r.content[0].text, `Error: ${NO_VOICE_ACCESS}`, name);
  }
  assert.ok(!(await call(VOICE, "voice_done", { id, title: "x", summary: "y" })).isError, "聞き取りAIは今までどおり書ける");
});
