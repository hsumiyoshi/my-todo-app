/**
 * 28回目のレビュー(QA)の壊し方を塞ぐテスト。今のコードで通る(判定を固定する)。
 * 対象: #398 聞き取り・#406 記録庫(#422・#423 の地図)・#382 お返し帳・#401 おすすめ・#397 まとめる・#359 画面の行き来
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { getVoiceDb } from "../lib/voice/db";
import {
  addDigest,
  digestContext,
  GAP_SEC,
  listDigests,
  markProcessed,
  MAX_LEN,
  receiveSegments,
  getConversation,
  searchConversations,
  webhookKey,
} from "../lib/voice/store";
import { POST as omiRoute } from "../app/api/voice/omi/route";
import { getLifelogDb } from "../lib/lifelog/db";
import { ingestKey, listDay, receive } from "../lib/lifelog/store";
import { POST as inRoute } from "../app/api/lifelog/in/route";
import { findJumps, routeUrl } from "../lib/lifelog/trackMap";
import { addRecord, getRecord, updateRecord } from "../lib/okaeshi/store";
import { registerOkaeshiTools } from "../lib/okaeshi/mcp";
import { createTask } from "../lib/tasks";
import { addSuggestions } from "../lib/suggest/store";
import { suggestionNotice } from "../lib/suggest/timing";
import { mergeTasks } from "../lib/merge";
import { prerequisitesOf, setPrerequisites } from "../lib/deps";
import { cleanPageEvent } from "../lib/pageLog";

const T0 = new Date("2031-05-01T10:00:00Z");
const later = (sec: number) => new Date(T0.getTime() + sec * 1000);
const seg = (id: string, text: string, o: Record<string, unknown> = {}) => ({ id, text, speaker: "SPEAKER_00", is_user: true, start: 0, end: 1, ...o });
const resetVoice = () => {
  const db = getVoiceDb();
  db.run(sql`DELETE FROM voice_segments`);
  db.run(sql`DELETE FROM voice_conversations`);
  db.run(sql`DELETE FROM voice_digests`);
};
const VOICE_AI = "ai:claude-code:voice";

// ---- #398 聞き取り ----

test("R28-Q 聞き取り: 送り直しだけの送りでは、会話の最後の時刻を進めない(Omi が送り直し続けても区切れる)", () => {
  resetVoice();
  const a = receiveSegments({ segments: [seg("q1", "最初の文")] }, T0);
  const b = receiveSegments({ segments: [seg("q1", "最初の文")] }, later(100));
  assert.equal(b.added, 0);
  assert.equal(b.conversationId, a.conversationId);
  assert.equal(getConversation(a.conversationId!, later(101))!.lastAt, T0.toISOString(), "送り直しで last_at を進めない");
  // #1131 から、区切れた下書きは Omi の会話を待ってから聞き取りAIに回す。区切れる時刻は今のまま
  assert.equal(getConversation(a.conversationId!, later(GAP_SEC + 1))!.state, "closed", "最初の文から2分で区切れる");
});

test("R28-Q 聞き取り: is_user は true の時だけ本人の声にする(文字の \"false\" や 1 は本人にしない)", () => {
  resetVoice();
  const { conversationId } = receiveSegments(
    { segments: [seg("u1", "文字の false", { is_user: "false" }), seg("u2", "数の 1", { is_user: 1 }), seg("u3", "本人", { is_user: true })] },
    T0
  );
  assert.deepEqual(getConversation(conversationId!, later(1))!.segments!.map((s) => s.isUser), [false, false, true]);
});

test("R28-Q 聞き取り: 全文の当たりは3つまで。題名・要約の当たりは別に数える", () => {
  resetVoice();
  const segs = [1, 2, 3, 4, 5].map((n) => seg(`h${n}`, `${n}回目の歯医者の話`));
  const { conversationId } = receiveSegments({ segments: segs }, T0);
  markProcessed(conversationId!, { title: "歯医者の予約", summary: "歯医者に行く" }, VOICE_AI, later(GAP_SEC + 1));
  const [c] = searchConversations({ q: "歯医者" }, later(GAP_SEC + 2));
  assert.deepEqual(c.hits!.map((h) => h.field), ["title", "summary", "segment", "segment", "segment"]);
  assert.equal(c.hits![2].snippet.startsWith("…"), false, "文の頭から当たれば、頭に … を付けない");
});

test("R28-Q 聞き取り: 無い月の日付は YYYY-MM-DD の誤りとして断る(500 にしない)", () => {
  assert.throws(() => searchConversations({ from: "2031-13-01" }), /YYYY-MM-DD/);
  assert.throws(() => searchConversations({ to: "2031-00-10" }), /YYYY-MM-DD/);
  assert.throws(() => digestContext("day", "2031-13-01"), /YYYY-MM-DD/);
});

test("R28-Q 聞き取り: 1週の材料に付けるのは1日のまとめだけ(前の週の振り返りを混ぜない)", () => {
  resetVoice();
  addDigest({ kind: "day", period_start: "2031-05-06", text: "火曜\n(タスク無し)の行は無し" }, VOICE_AI, T0);
  addDigest({ kind: "week", period_start: "2031-05-05", text: "この週の振り返り(書き直し前)" }, VOICE_AI, T0);
  const ctx = digestContext("week", "2031-05-05", later(10));
  assert.deepEqual(ctx.dayDigests.map((d) => [d.kind, d.text]), [["day", "火曜\n(タスク無し)の行は無し"]]);
  assert.equal(ctx.existing?.text, "この週の振り返り(書き直し前)");
});

test("R28-Q 聞き取り: まとめの一覧は新しい期間から", () => {
  resetVoice();
  addDigest({ kind: "day", period_start: "2031-05-01", text: "古い日\n(タスク無し)の行は無し" }, VOICE_AI, T0);
  addDigest({ kind: "day", period_start: "2031-05-03", text: "新しい日\n(タスク無し)の行は無し" }, VOICE_AI, T0);
  addDigest({ kind: "day", period_start: "2031-05-02", text: "間の日\n(タスク無し)の行は無し" }, VOICE_AI, T0);
  assert.deepEqual(listDigests(10).map((d) => d.text), ["新しい日", "間の日", "古い日"]);
});

test("R28-Q 聞き取り: 題名・要約は上限の字数ちょうどまで受け、1字多いと断る", () => {
  resetVoice();
  const a = receiveSegments({ segments: [seg("l1", "境目の会話")] }, T0);
  assert.throws(() => markProcessed(a.conversationId!, { title: "あ".repeat(MAX_LEN.title + 1), summary: "s" }, VOICE_AI, later(GAP_SEC + 1)), /80字/);
  const c = markProcessed(a.conversationId!, { title: "あ".repeat(MAX_LEN.title), summary: "い".repeat(MAX_LEN.summary) }, VOICE_AI, later(GAP_SEC + 1));
  assert.equal(c.title!.length, MAX_LEN.title);
});

test("R28-Q 聞き取り: 空の文しか無い送りでは、会話を作らない", () => {
  resetVoice();
  const r = receiveSegments({ segments: [seg("e1", "   "), { id: "e2" }] }, T0);
  assert.deepEqual(r, { added: 0, conversationId: null });
  assert.equal(getVoiceDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM voice_conversations`)!.n, 0);
});

test("R28-Q 聞き取り: Omi の受け口は 1MB を超える送りを 413 で断る", async () => {
  resetVoice();
  const key = webhookKey();
  const body = JSON.stringify({ segments: [seg("big", "あ".repeat(10)), { text: "x".repeat(1_000_001) }] });
  const res = await omiRoute(new NextRequest(`http://localhost/api/voice/omi?key=${key}`, { method: "POST", headers: { "content-type": "application/json" }, body }));
  assert.equal(res.status, 413);
  assert.equal(getVoiceDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM voice_segments`)!.n, 0);
});

// ---- #406 記録庫 ----

const NOW = new Date("2031-05-02T03:00:00Z");
const resetLifelog = () => getLifelogDb().run(sql`DELETE FROM lifelog_events`);

test("R28-Q 記録庫: 同じ時刻・同じ店でも、金額が違えば別の決済として残す", () => {
  resetLifelog();
  const r1 = receive({ type: "payment", at: "2031-05-02T12:00:00+09:00", merchant: "駅の売店", amount: 150 }, NOW);
  const r2 = receive({ type: "payment", at: "2031-05-02T12:00:00+09:00", merchant: "駅の売店", amount: 280 }, NOW);
  const r3 = receive({ type: "payment", at: "2031-05-02T12:00:00+09:00", merchant: "駅の売店", amount: 280 }, NOW);
  assert.deepEqual([r1.added, r2.added, r3.duplicates], [1, 1, 1]);
  assert.deepEqual(listDay("2031-05-02").events.map((e) => (e.data as { amount?: number }).amount), [150, 280]);
});

test("R28-Q 記録庫: 1000万円を超える金額は残さない(ちょうどは残す)", () => {
  resetLifelog();
  receive({ type: "payment", at: "2031-05-02T09:00:00+09:00", merchant: "上限", amount: 10_000_000 }, NOW);
  receive({ type: "payment", at: "2031-05-02T09:01:00+09:00", merchant: "超え", amount: 10_000_001 }, NOW);
  const amounts = listDay("2031-05-02").events.map((e) => [(e.data as { merchant: string }).merchant, (e.data as { amount?: number }).amount ?? null]);
  assert.deepEqual(amounts, [
    ["上限", 10_000_000],
    ["超え", null],
  ]);
});

test("R28-Q 記録庫: 健康は2日より先の日付を断る", () => {
  resetLifelog();
  assert.throws(() => receive({ type: "health", date: "2031-05-04", steps: 1 }, NOW), /先の日/);
  assert.doesNotThrow(() => receive({ type: "health", date: "2031-05-02", steps: 1 }, NOW));
});

test("R28-Q 記録庫: 1日の並びは、受けた順でなく時刻の順", () => {
  resetLifelog();
  receive({ type: "app", at: "2031-05-02T21:00:00+09:00", app: "後", action: "open" }, NOW);
  receive({ type: "app", at: "2031-05-02T08:00:00+09:00", app: "先", action: "open" }, NOW);
  assert.deepEqual(listDay("2031-05-02").events.map((e) => (e.data as { app: string }).app), ["先", "後"]);
});

test("R28-Q 記録庫: fly の上では、x-forwarded-proto が無い送りも断る(https と確かめられない)", async () => {
  resetLifelog();
  const key = ingestKey();
  const body = JSON.stringify({ type: "app", at: new Date().toISOString(), app: "x", action: "open" });
  const prev = process.env.FLY_APP_NAME;
  process.env.FLY_APP_NAME = "sumiyoshi-todo";
  try {
    const res = await inRoute(new NextRequest("http://localhost/api/lifelog/in", { method: "POST", headers: { "content-type": "application/json", "x-lifelog-key": key }, body }));
    assert.equal(res.status, 403);
  } finally {
    if (prev === undefined) delete process.env.FLY_APP_NAME;
    else process.env.FLY_APP_NAME = prev;
  }
});

test("R28-Q 記録庫: 2MB を超える送りは 413 で断り、何も残さない", async () => {
  resetLifelog();
  const key = ingestKey();
  const body = JSON.stringify({ type: "web", at: Date.now(), url: "https://example.com/", title: "x".repeat(2_000_001) });
  const res = await inRoute(new NextRequest("http://localhost/api/lifelog/in", { method: "POST", headers: { "content-type": "application/json", "x-lifelog-key": key }, body }));
  assert.equal(res.status, 413);
  assert.equal(getLifelogDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM lifelog_events`)!.n, 0);
});

// ---- #422・#423 地図 ----

const pt = (east: number, north: number, sec: number, o: Record<string, unknown> = {}) => ({
  lat: 35.68 + north / 111_000,
  lon: 139.76 + east / 90_000,
  at: new Date(Date.parse("2031-05-02T00:00:00Z") + sec * 1000).toISOString(),
  ...o,
});

test("R28-Q 地図: 2点だけの線では、位置ずれを決めない(落ちない)", () => {
  assert.equal(findJumps([pt(0, 0, 0), pt(5000, 0, 10)]).size, 0);
  assert.equal(findJumps([pt(0, 0, 0)]).size, 0);
});

test("R28-Q 地図: 途中の点が多い時は、寄る3点を間を空けて選ぶ(先頭の3点に寄らない)", () => {
  const points = Array.from({ length: 11 }, (_, i) => pt(i * 100, 0, i * 60));
  const u = new URL(routeUrl(points)!);
  const stops = u.searchParams.get("waypoints")!.split("|");
  assert.equal(stops.length, 3);
  const at = (p: { lat: number; lon: number }) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  // 途中の点は9つ(1〜9番)。間を空けて 3・5・8 番を選ぶ
  assert.deepEqual(stops, [at(points[3]), at(points[5]), at(points[8])]);
});

// ---- #382 お返し帳 ----

test("R28-Q お返し帳: もらった物を「こちらからした」に直すと、お返しの欄を消す", () => {
  const r = addRecord("private", { person: "佐藤さん", what: "お菓子", returnWhat: "ハンカチ" }, "human", "2031-05-01");
  assert.equal(r.returnState, "done");
  const g = updateRecord(r.id, { direction: "given" }, {});
  assert.deepEqual([g.returnState, g.returnWhat, g.returnedOn], [null, null, null]);
});

test("R28-Q お返し帳: MCP の okaeshi_update・okaeshi_list は、呼んだAIの冊の記録だけを扱う", async () => {
  getDb().run(sql`DELETE FROM okaeshi_records`);
  const biz = addRecord("business", { person: "取引先A", what: "菓子折り" }, "human", "2031-05-01");
  addRecord("private", { person: "母", what: "野菜" }, "human", "2031-05-01");
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const server = { registerTool: (name: string, _meta: unknown, fn: never) => tools.set(name, fn) };
  const call = (actor: string, name: string, args: Record<string, unknown> = {}) => {
    tools.clear();
    registerOkaeshiTools(server as never, { actor: () => actor, today: () => "2031-05-02" });
    return tools.get(name)!(args);
  };
  const upd = await call("ai:claude-code:private", "okaeshi_update", { id: biz.id, what: "書き換え" });
  assert.ok(upd.isError && /見つかりません/.test(upd.content[0].text), "私用のAIは事業の記録を直せない");
  assert.equal(getRecord(biz.id)!.what, "菓子折り");
  const list = JSON.parse((await call("ai:claude-code:private", "okaeshi_list")).content[0].text);
  assert.deepEqual(list.records.map((r: { person: string }) => r.person), ["母"]);
  assert.deepEqual(list.people.map((p: { name: string }) => p.name), ["母"], "人の一覧にも、ほかの冊の人を出さない");
});

// ---- #401 おすすめ ----

const AI = "ai:claude-code:suggest";
const clearSuggestions = () => getDb().run(sql`DELETE FROM suggestions`);

test("R28-Q おすすめ: 「要らない」と答えた提案は、14日を過ぎても60日の間は出せない", () => {
  clearSuggestions();
  const today = "2031-05-02";
  addSuggestions([{ kind: "new", title: "R28 窓を拭く", reason: "春だから" }], AI, today);
  getDb().run(sql`UPDATE suggestions SET state = 'dismissed', answered_at = ${new Date(Date.now() - 30 * 86400_000).toISOString()}`);
  assert.throws(() => addSuggestions([{ kind: "new", title: "R28 窓を拭く", reason: "また" }], AI, today), /要らない/);
});

test("R28-Q おすすめ: 判断待ちにある題名と同じ物は、提案にしない", () => {
  clearSuggestions();
  const t = createTask({ title: "R28 判断待ちの物", status: "todo", assigneeType: "human" }, "human");
  getDb().run(sql`UPDATE tasks SET status = 'waiting' WHERE id = ${t.id}`);
  assert.throws(() => addSuggestions([{ kind: "new", title: "R28 判断待ちの物", reason: "x" }], AI, "2031-05-02"), /今あるタスク/);
});

test("R28-Q おすすめ: 同じ提案を1つの組に2回入れられない", () => {
  clearSuggestions();
  assert.throws(
    () =>
      addSuggestions(
        [
          { kind: "new", title: "R28 散歩", reason: "a" },
          { kind: "new", title: "R28 散歩", reason: "b" },
        ],
        AI,
        "2031-05-02"
      ),
    /2回/
  );
});

test("R28-Q おすすめ: 夜遅く(22時以降)は知らせない", () => {
  clearSuggestions();
  getDb().run(sql`DELETE FROM page_views`);
  addSuggestions([{ kind: "new", title: "R28 夜の提案", reason: "x" }], AI, "2031-05-02", new Date(Date.now() - 60_000));
  const night = new Date();
  night.setHours(22, 30, 0, 0);
  assert.deepEqual(suggestionNotice(night), { skip: "late" });
});

// ---- #397 まとめる ----

test("R28-Q まとめる: 統合した物のリンクと前提を、残す1件へ写す", () => {
  const pre = createTask({ title: "R28 前提", status: "todo" }, "human");
  const keep = createTask({ title: "R28 残す", status: "todo", links: ["https://a.example/"] }, "human");
  const other = createTask({ title: "R28 統合", status: "todo", links: ["https://b.example/"] }, "human");
  setPrerequisites(other.id, [pre.id], "human");
  const r = mergeTasks(keep.id, [keep.id, other.id], "human");
  assert.deepEqual(r.kept.links, ["https://a.example/", "https://b.example/"]);
  assert.deepEqual(prerequisitesOf(keep.id).map((p) => p.id), [pre.id]);
});

// ---- #359 画面の行き来 ----

test("R28-Q 画面の行き来: 5分より先の時刻の記録は捨てる(端末の時計が大きくずれた)", () => {
  const now = new Date("2031-05-02T03:00:00Z");
  const ev = (at: Date) => ({ at: at.toISOString(), kind: "view", path: "/", sid: "abc123" });
  assert.equal(cleanPageEvent(ev(new Date(now.getTime() + 4 * 60_000)), now)?.path, "/");
  assert.equal(cleanPageEvent(ev(new Date(now.getTime() + 3600_000)), now), null);
});

