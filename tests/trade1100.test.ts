/**
 * #1100: トレードの画面で「サーバーを読む回数が上限です」が出て、売買の記録と相場の様子が読めなかった。
 * - ページを1回開くと5回読む(口座・推移・約定・見解・会議)。上限は1分に6回
 * - ゆっくり変わる物を長めに持つ(約定 2分・推移と見解と会議 5分)。開き直しても、ほとんど読みに行かない
 * - 上限の時は、読み直せるまでの秒数を返す。画面はその頃に自動で読み直す
 * 見本の値は作り物
 */
import "./setup";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { LIMIT_PER_MIN, readEquity, readNotes, readSummary, readTrades, resetTradeCache, setTradeFetch, TradeError, TTL } from "../lib/trade/client";
import { GET as tradeRoute } from "../app/api/trade/[part]/route";

afterEach(() => {
  setTradeFetch(null);
  resetTradeCache();
  delete process.env.DUO_VIEW_KEY;
});

const fake = () => {
  const calls: string[] = [];
  setTradeFetch(async (url) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/v/state") return Response.json({ received: false });
    if (path === "/v/equity") return new Response("minute_utc,time_server,balance,equity,margin,profit\n");
    if (path === "/v/deals") return new Response("deal\n");
    if (path === "/v/reviews") return Response.json([]);
    if (path === "/v/notes") return Response.json({ symbols: {}, glossary: [] });
    return new Response("no", { status: 404 });
  });
  return calls;
};
/** ページを1回開く(画面が読む4つの区画) */
const openPage = (now: number) => Promise.all([readSummary(now), readEquity(30, now), readTrades(90, now), readNotes(now)]);

test("持っておく長さ: 口座 30秒・約定 2分・推移と見解と会議 5分", () => {
  assert.deepEqual(
    [TTL.state, TTL.deals, TTL.equity, TTL.reviews, TTL.notes],
    [30_000, 120_000, 300_000, 300_000, 300_000]
  );
});

test("ページを開くと5回読む。2分の間に3回開き直しても、上限(1分に6回)に当たらない", async () => {
  process.env.DUO_VIEW_KEY = "k";
  const calls = fake();
  const t = Date.parse("2026-01-05T00:00:00Z");
  await openPage(t);
  assert.equal(calls.length, 5, "口座・推移・約定・見解・会議");
  await openPage(t + 40_000);
  assert.deepEqual(calls.slice(5), ["/v/state"], "40秒後は、口座だけ読み直す(前は推移・約定・見解・会議も1分で古くなった)");
  await openPage(t + 80_000);
  assert.deepEqual(calls.slice(6), ["/v/state"]);
  await openPage(t + 125_000);
  assert.deepEqual(calls.slice(7).sort(), ["/v/deals", "/v/state"], "2分を過ぎたら、約定も読み直す");
  // 推移・見解・会議は5分たつまで読まない(4分では読まない)
  await openPage(t + 240_000);
  assert.deepEqual(calls.slice(9), ["/v/state"], "約定は2分前(125秒)に読んだので、まだ持っている");
  await openPage(t + 301_000);
  assert.deepEqual(calls.slice(10).sort(), ["/v/deals", "/v/equity", "/v/notes", "/v/reviews", "/v/state"], "5分を過ぎたら全部");
});

test("上限の時は、読み直せるまでの秒数を返す(いちばん古い1回が1分の外へ出るまで)", async () => {
  process.env.DUO_VIEW_KEY = "k";
  const calls = fake();
  const t = Date.parse("2026-01-05T00:00:00Z");
  await readSummary(t);
  // 約定の道は日数で変わる(毎回読みに行く)
  for (let d = 31; d < 31 + LIMIT_PER_MIN - 2; d++) await readTrades(d, t + 5_000);
  assert.equal(calls.length, LIMIT_PER_MIN);
  await assert.rejects(readNotes(t + 10_000), (e: TradeError) => e.status === 429 && e.retryAfter === 50 && /1分に6回まで/.test(e.message) && /50秒ほどで/.test(e.message));
  await assert.rejects(readNotes(t + 59_500), (e: TradeError) => e.retryAfter === 1, "残りが1秒より短くても、1秒と言う");
  const ok = await readNotes(t + 60_000);
  assert.equal(ok.stale, false, "1分たてば読める");
});

test("画面の口: 上限の時は、秒数を本文と Retry-After で返す", async () => {
  process.env.DUO_VIEW_KEY = "k";
  fake();
  const now = Date.now();
  // 約定5回と見解1回で、6回
  for (let d = 31; d < 31 + LIMIT_PER_MIN - 1; d++) await readTrades(d, now);
  const res = await tradeRoute(new NextRequest("http://localhost/api/trade/notes"), { params: Promise.resolve({ part: "notes" }) });
  const body = (await res.json()) as { error: string; retryAfter: number };
  assert.equal(res.status, 429);
  assert.ok(body.retryAfter >= 59 && body.retryAfter <= 60, String(body.retryAfter));
  assert.equal(res.headers.get("Retry-After"), String(body.retryAfter));
  assert.match(body.error, /1分に6回まで/);
});
