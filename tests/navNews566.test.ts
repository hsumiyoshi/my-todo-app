/** #566 メニューの新着: おすすめ・聞き取りを「前に開いた後に来た物」で数える。開いた時刻はデータベースに持つ */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { todayStr } from "../lib/tasks";
import { addSuggestions, answerSuggestion, listOpenSuggestions } from "../lib/suggest/store";
import { getVoiceDb } from "../lib/voice/db";
import { addDigest, receiveSegments } from "../lib/voice/store";
import { isNewsScreen, markSeen, navNews, seenAt } from "../lib/navNews";
import { GET as countsRoute } from "../app/api/counts/route";
import { POST as seenRoute } from "../app/api/seen/route";

const AI = "ai:claude-code:private";
const NOW = new Date("2031-05-10T03:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const reset = () => {
  getDb().run(sql`DELETE FROM suggestions`);
  getDb().run(sql`DELETE FROM meta WHERE key IN ('seen.suggest', 'seen.voice')`);
  const v = getVoiceDb();
  v.run(sql`DELETE FROM voice_segments`);
  v.run(sql`DELETE FROM voice_conversations`);
  v.run(sql`DELETE FROM voice_digests`);
};
/** おすすめを1つの組で出し、出た時刻を1件ずつ置き直す(組は最新だけが答え待ちに残るため、1回で出す) */
const suggest = (hoursAgo: number[], base = NOW) => {
  const out = addSuggestions(
    hoursAgo.map((_, i) => ({ kind: "new", title: `NN566 提案${i}`, reason: "試験" })),
    AI,
    todayStr()
  );
  out.forEach((s, i) => getDb().run(sql`UPDATE suggestions SET created_at = ${new Date(base.getTime() - hoursAgo[i] * 3_600_000).toISOString()} WHERE id = ${s.id}`));
  return out;
};
const seg = (id: string) => ({ id, text: `NN566 ${id}`, speaker: "SPEAKER_00", is_user: true, start: 0, end: 1 });

test("一度も開いていない時は、直近24時間に来た物だけを数える", () => {
  reset();
  suggest([48, 2]);
  receiveSegments({ segments: [seg("old")] }, ago(48));
  receiveSegments({ segments: [seg("new")] }, ago(1));
  addDigest({ kind: "day", period_start: "2031-05-09", text: "前の日のまとめ\n(タスク無し)の行は無し" }, "ai:claude-code:voice", ago(0.5));
  assert.equal(seenAt("suggest"), null);
  assert.deepEqual(navNews(NOW), { suggest: 1, voice: 2 }, "2日前の物は数えない。会話1つとまとめ1つで2");
});

test("開いた後に来た物だけを数え、開くと0に戻る。画面ごとに別に持つ", () => {
  reset();
  suggest([3]);
  receiveSegments({ segments: [seg("a")] }, ago(3));
  addDigest({ kind: "day", period_start: "2031-05-08", text: "開く前のまとめ\n(タスク無し)の行は無し" }, "ai:claude-code:voice", ago(3));
  markSeen("suggest", ago(2));
  markSeen("voice", ago(2));
  assert.deepEqual(navNews(NOW), { suggest: 0, voice: 0 }, "開く前に来たおすすめ・会話・まとめは新着にしない");
  const later = suggest([1, 0.5]);
  receiveSegments({ segments: [seg("b")] }, ago(1));
  assert.deepEqual(navNews(NOW), { suggest: 2, voice: 1 });
  markSeen("suggest", NOW);
  assert.deepEqual(navNews(NOW), { suggest: 0, voice: 1 }, "おすすめを開いても、聞き取りの数は残る");
  assert.equal(seenAt("suggest"), NOW.toISOString());
  assert.equal(later.length, 2);
});

test("答えたおすすめは新着に数えない(答え待ちの一覧と同じ物を数える)", () => {
  reset();
  markSeen("suggest", ago(5));
  const [a] = suggest([1, 1]);
  answerSuggestion(a.id, "dismiss", todayStr());
  assert.equal(listOpenSuggestions().length, 1);
  assert.equal(navNews(NOW).suggest, 1);
});

test("画面の名前は suggest と voice だけ", () => {
  assert.ok(isNewsScreen("suggest"));
  assert.ok(isNewsScreen("voice"));
  for (const v of ["lifelog", "", null, undefined, 1, "SUGGEST"]) assert.equal(isNewsScreen(v), false, String(v));
});

test("口: 件数は人間の画面にだけ新着を付ける。開いた印は人間だけが付け、知らない画面は断る", async () => {
  reset();
  // 口は今の時刻で数えるので、今から1時間前に出す
  suggest([1], new Date());
  const req = (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new NextRequest(`http://localhost${url}`, { method: init.method ?? "GET", headers: init.headers, body: init.body });
  const human = (await (await countsRoute(req("/api/counts?stale=0"))).json()) as { news?: { suggest: number; voice: number } };
  assert.equal(human.news?.suggest, 1, "直近24時間のおすすめ");
  process.env.API_TOKEN = "nn-566";
  try {
    const ai = { authorization: "Bearer nn-566", "x-actor-id": "claude-code:app-dev" };
    const asAi = (await (await countsRoute(req("/api/counts", { headers: ai }))).json()) as { news?: unknown };
    assert.equal(asAi.news, undefined, "聞き取りの数は、名指しの無いAIに渡さない");
    const denied = await seenRoute(req("/api/seen", { method: "POST", headers: { ...ai, "content-type": "application/json" }, body: JSON.stringify({ screen: "voice" }) }));
    assert.equal(denied.status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  const bad = await seenRoute(req("/api/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screen: "lifelog" }) }));
  assert.equal(bad.status, 400);
  const broken = await seenRoute(req("/api/seen", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }));
  assert.equal(broken.status, 400, "読めない本文も断る");
  const ok = await seenRoute(req("/api/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screen: "suggest" }) }));
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { seenAt: string }).seenAt, seenAt("suggest"));
  const after = (await (await countsRoute(req("/api/counts?stale=0"))).json()) as { news?: { suggest: number } };
  assert.equal(after.news?.suggest, 0);
});
