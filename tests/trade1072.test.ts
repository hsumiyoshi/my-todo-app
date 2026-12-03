/**
 * #1072: トレードの画面を軽くする。
 * - 約定と見解を、同時に読みに行く(順に読むと、待ち時間が2本分になる)
 * - 金額と時刻の書式の道具を使い回しても、出る文字は前と同じ
 * 見本の数字は作り物
 */
import "./setup";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readTrades, resetTradeCache, setTradeFetch } from "../lib/trade/client";
import { jstShort, money, signed } from "../components/tradeFormat";

afterEach(() => {
  setTradeFetch(null);
  resetTradeCache();
  delete process.env.DUO_VIEW_KEY;
});

test("読む: 約定と見解を、同時に読みに行く", async () => {
  process.env.DUO_VIEW_KEY = "k";
  const started: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((ok) => (release = ok));
  setTradeFetch(async (url) => {
    started.push(new URL(url).pathname);
    await gate;
    return new Response(url.includes("/v/deals") ? "deal,position_id\n" : "[]");
  });
  const p = readTrades(90, Date.parse("2026-01-10T00:00:00Z"));
  await new Promise((ok) => setTimeout(ok, 10));
  assert.deepEqual(started.sort(), ["/v/deals", "/v/reviews"], "片方の返事を待たずに、両方を読み始める");
  release();
  const r = await p;
  assert.deepEqual(r.data, { trades: [], weeks: [] });
  assert.equal(r.stale, false);
});

test("書式: 道具を使い回しても、出る文字は前と同じ", () => {
  for (const n of [0, 1234.5, -0.004, 9876543.215, 12.345]) {
    assert.equal(money(n), n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  }
  assert.equal(money(null), "—");
  assert.equal(signed(-3.2), "−3.20");
  for (const iso of ["2026-01-05T05:05:00Z", "2026-12-31T15:00:00Z", "2026-06-01T00:59:00+09:00"]) {
    assert.equal(jstShort(iso), new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }));
  }
  assert.equal(jstShort("2026-01-05T05:05:00Z"), "1/5 14:05");
  assert.equal(jstShort("x"), "—");
});
