/**
 * #892: トレードの記録と振り返り。二人三脚のサーバーを、ページを開くたびに「見る鍵」で読む(データベースに残さない)。
 * - 約定を1回の売買にまとめ、損益は全部の行の profit+commission+swap+fee(サーバーの週の表と同じ数え方)
 * - 口座の番号は末尾3桁だけ(サーバーも伏せるが、アプリでももう一度伏せる)
 * - 全部の道を合わせて1分に6回まで。鍵が合わない時は、1分たつまで打ち直さない
 * - 画面の口は人間だけ。鍵の値は返さない
 * 見本の数字と口座の番号は作り物
 */
import "./setup";
import { test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { boardFrom, dealsFrom, decimalsOf, equityFrom, maskDigits, notesFrom, parseCsv, reviewsFrom, serverTimeToUtc, summaryFrom, tradesFrom } from "../lib/trade/model";
import { LIMIT_PER_MIN, readNotes, readSummary, readTrades, resetTradeCache, setTradeFetch, tradeConfig, TradeError } from "../lib/trade/client";
import { chartRange, holdLabel, orderLabel, priceText, signed, tradeStats } from "../components/tradeFormat";
import { GET as tradeRoute } from "../app/api/trade/[part]/route";

const DEALS = `deal,position_id,time,time_msc,symbol,type,entry,reason,magic,volume,price,sl,tp,profit,commission,swap,fee,comment,server_utc_offset_sec
400,0,2026.01.02 09:00:00,1767344400000,,balance,in,client,0,0,0,0,0,10000.00,0,0,0,入金,7200
500,111,2026.01.05 09:00:00,1767603600000,EURUSD,buy,in,expert,31260002,0.01,1.10000000,1.09000000,1.12000000,0.00,-0.04,0.00,0.00,DUO:S1:1,7200
501,111,2026.01.05 15:00:00,1767625200000,EURUSD,sell,out,tp,31260002,0.01,1.12000000,1.09000000,1.12000000,20.00,-0.04,0.00,0.00,"[tp 1.12000, x]",7200
600,222,2026.01.06 10:00:00,1767693600000,USDJPY,sell,in,client,0,0.02,150.000,0,0,0.00,0.00,0.00,0.00,,7200
601,222,2026.01.06 12:00:00,1767700800000,USDJPY,buy,out,client,0,0.01,150.500,0,0,-3.30,0.00,0.00,0.00,,7200
700,333,2026.01.07 10:00:00,1767780000000,GBPUSD,buy,in,mobile,0,0.01,1.25,0,0,0.00,0.00,0.00,0.00,,7200
`;

afterEach(() => {
  setTradeFetch(null);
  resetTradeCache();
  delete process.env.DUO_VIEW_KEY;
  delete process.env.DUO_BASE_URL;
});

test("CSV: 見出しで欄を決める。囲みの中の , と \"\" を読む。CRLF も読む", () => {
  const rows = parseCsv('a,b,c\r\n1,"x, ""y""",3\r\n4,5,\r\n');
  assert.deepEqual(rows, [
    { a: "1", b: 'x, "y"', c: "3" },
    { a: "4", b: "5", c: "" },
  ]);
  assert.deepEqual(parseCsv(""), []);
});

test("時刻: MT5 のサーバーの時刻から、差の秒を引いて UTC にする", () => {
  assert.equal(serverTimeToUtc("2026.01.05 09:00:00", 7200), "2026-01-05T07:00:00.000Z");
  assert.equal(serverTimeToUtc("2026.01.05", 0), "2026-01-05T00:00:00.000Z");
  assert.equal(serverTimeToUtc("bad", 0), null);
});

test("約定: 売買の行だけ。1回の売買にまとめ、損益は全部の行の合計。少しだけ閉じた物は持っている", () => {
  const deals = dealsFrom(parseCsv(DEALS));
  assert.equal(deals.length, 5, "入金の行は数えない");
  const trades = tradesFrom(deals, [
    { kind: "deal", positionId: "111", text: "利確まで届いた", measures: [{ name: "R", value: 2, unit: "R" }], createdAt: "", updatedAt: "" },
    { kind: "week", week: "2026-W02", text: "週", measures: [], createdAt: "", updatedAt: "" },
  ]);
  assert.deepEqual(
    trades.map((t) => [t.positionId, t.symbol, t.side, t.volume, t.pnl, t.closed, t.closeReasons]),
    [
      ["333", "GBPUSD", "buy", 0.01, 0, false, []],
      ["222", "USDJPY", "sell", 0.02, -3.3, false, ["client"]],
      ["111", "EURUSD", "buy", 0.01, 19.92, true, ["tp"]],
    ],
    "新しく建てた順。20.00 − 0.04 − 0.04 = 19.92"
  );
  assert.equal(trades[2].openedAt, "2026-01-05T07:00:00.000Z");
  assert.equal(trades[2].closedAt, "2026-01-05T13:00:00.000Z");
  assert.equal(trades[2].review?.text, "利確まで届いた");
  assert.equal(trades[0].review, null);
  const st = tradeStats(trades);
  assert.deepEqual(st, { count: 1, wins: 1, losses: 0, total: 19.92, open: 2 });
});

test("口座の様子: 文字の数を数に。口座の番号と知らせの番号は末尾3桁。損切りの 0 は無し", () => {
  assert.deepEqual(summaryFrom({ received: false }).received, false);
  const s = summaryFrom({
    received: true,
    age_sec: 8.2,
    account: { time: "2026.01.05 10:00:00", login: "10000123", currency: "USD", balance: "10000.00", equity: "10012.50", profit: "12.50", server_utc_offset_sec: "7200" },
    positions: [{ ticket: "1", symbol: "EURUSD", side: "buy", volume: "0.01", price_open: "1.1", sl: "0", tp: "1.12", price_current: "1.1125", profit: "12.50", swap: "0", time: "2026.01.05 09:00:00" }],
    orders: [],
    deals: { complete: true },
    lines: { set: true, equity: 10012.5, max_loss_floor: 9400, to_max_loss: 612.5, to_max_loss_pct: 6.13, daily_floor: 9700, to_daily: 312.5, to_daily_pct: 3.13, warn_pct: 1, target: 0, to_target: null },
    alerts: [{ at: "2026-01-02T03:00:00Z", ref: "heartbeat:10000123:1767322500", text: "口座 10000123 の便りが途絶えた" }],
  });
  assert.equal(s.account?.login, "…123");
  assert.deepEqual([s.account?.balance, s.account?.equity, s.account?.at], [10000, 10012.5, "2026-01-05T08:00:00.000Z"]);
  assert.deepEqual([s.positions[0].sl, s.positions[0].tp, s.positions[0].profit], [null, 1.12, 12.5]);
  assert.equal(s.positions[0].digits, 4, "値の桁は、値の文字のいちばん多い小数の桁(1.1125 の4桁)");
  assert.deepEqual([s.lines.set, s.lines.toMaxLoss, s.lines.toDailyPct, s.lines.target], [true, 612.5, 3.13, 0]);
  assert.equal(s.alerts[0].ref, "heartbeat:…123:…500", "知らせの番号も伏せる(5桁以上の数字の並び)");
  assert.doesNotMatch(JSON.stringify(s), /10000123/);
  assert.equal(s.dealsComplete, true);
  assert.equal(maskDigits("口座 1234 と 98765"), "口座 1234 と …765", "4桁までは伏せない");
});

test("有効証拠金・見解・盤面・会議の情報を読む。盤面は足の並びと金額を外す", () => {
  const eq = equityFrom(parseCsv("minute_utc,time_server,balance,equity,margin,profit\n2026-01-05T07:00,x,10000,10012.5,1,12.5\nbad,x,1,1,1,1\n"));
  assert.deepEqual(eq, [{ at: "2026-01-05T07:00:00.000Z", equity: 10012.5, balance: 10000 }]);
  const rv = reviewsFrom([{ kind: "deal", account: "5001234", position_id: "4001", text: "t", measures: [{ name: "R", value: 2 }, { name: "x", value: "bad" }], created_at: "c", updated_at: "u" }, { text: 3 }]);
  assert.deepEqual([rv.length, rv[0].account, rv[0].measures.length], [1, "…234", 1]);
  const b = boardFrom({ today: "2026-01-06", sizing: { balance: 10000 }, symbols: [{ sym: "EURUSD", group: "fx", digits: 5, D1: { bars: [[1, 2, 3, 4, 5]], close: 1.1, atr: 0.01, move: 1.4, side: "上", pos: 82 }, H4: null }] });
  assert.deepEqual(b.symbols[0], { sym: "EURUSD", group: "fx", digits: 5, d1: { close: 1.1, atr: 0.01, move: 1.4, side: "上", pos: 82 }, h4: null });
  assert.doesNotMatch(JSON.stringify(b), /bars|sizing|10000/);
  const n = notesFrom({ updated_at: "2026-01-06T07:10:00+09:00", symbols: { EURUSD: { move: "m", ahead: "a", up: "u", down: "d" } }, glossary: [{ term: "値幅", meaning: "意味" }] });
  assert.deepEqual([n.updatedAt, n.symbols[0].sym, n.glossary[0].term], ["2026-01-06T07:10:00+09:00", "EURUSD", "値幅"]);
});

test("つなぐ先: 鍵が無ければつないでいない。https だけ(試しの 127.0.0.1 を除く)。既定はサーバーの場所", () => {
  assert.equal(tradeConfig({}), null);
  assert.deepEqual(tradeConfig({ DUO_VIEW_KEY: " k " }), { base: "https://my-trade-little-overbrook-3439.fly.dev", key: "k" });
  assert.equal(tradeConfig({ DUO_VIEW_KEY: "k", DUO_BASE_URL: "http://example.com" }), null);
  assert.deepEqual(tradeConfig({ DUO_VIEW_KEY: "k", DUO_BASE_URL: "http://127.0.0.1:4025/" })?.base, "http://127.0.0.1:4025");
});

type Call = { url: string; auth: string | null };
const mockServer = (handler: (url: string) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  setTradeFetch(async (url, init) => {
    calls.push({ url, auth: new Headers(init.headers).get("authorization") });
    return handler(url);
  });
  return calls;
};

test("読む: 見る鍵を付けて読み、30秒は持っている物を返す。鍵の値は返事に入れない", async () => {
  process.env.DUO_VIEW_KEY = "view-secret";
  const calls = mockServer(() => Response.json({ received: true, account: { login: "10000123", balance: "1", equity: "1" } }));
  const t = Date.parse("2026-01-05T00:00:00Z");
  const a = await readSummary(t);
  const b = await readSummary(t + 20_000);
  assert.equal(calls.length, 1, "30秒の内は読み直さない");
  assert.deepEqual(calls[0], { url: "https://my-trade-little-overbrook-3439.fly.dev/v/state", auth: "Bearer view-secret" });
  assert.equal(a.data.account?.login, "…123");
  assert.equal(b.at, t);
  await readSummary(t + 31_000);
  assert.equal(calls.length, 2, "30秒を過ぎたら読み直す");
  assert.doesNotMatch(JSON.stringify(a), /view-secret/);
});

test("1分に6回まで。持っている物があれば古い物を返し、無ければ断る", async () => {
  process.env.DUO_VIEW_KEY = "k";
  const calls = mockServer((url) => (url.includes("/v/state") ? Response.json({ received: false }) : url.includes("/v/reviews") ? Response.json([]) : new Response("deal\n")));
  const t = Date.parse("2026-01-05T00:00:00Z");
  await readSummary(t);
  // 約定の道は日数で変わる(毎回読みに行く)。見解の道は持っている物を使う
  await readTrades(30, t + 1);
  for (let d = 31; d < 34; d++) await readTrades(d, t + 2);
  assert.equal(calls.length, LIMIT_PER_MIN, "ここまでで6回");
  await assert.rejects(readTrades(99, t + 3), (e: TradeError) => e.status === 429 && /1分に6回まで/.test(e.message), "持っていない道は断る");
  const stale = await readSummary(t + 31_000);
  assert.deepEqual([stale.stale, stale.at, calls.length], [true, t, LIMIT_PER_MIN], "持っている物は、古くても返す(読みに行かない)");
  // 1分たてば、また読める
  const fresh = await readSummary(t + 61_000);
  assert.deepEqual([fresh.stale, calls.length], [false, LIMIT_PER_MIN + 1]);
});

test("鍵が合わない時は、1分たつまで打ち直さない。道が無い時・遅い時の言葉", async () => {
  process.env.DUO_VIEW_KEY = "wrong";
  const calls = mockServer(() => new Response("no", { status: 401 }));
  const t = Date.parse("2026-01-05T00:00:00Z");
  await assert.rejects(readSummary(t), /見る鍵が合いませんでした/);
  await assert.rejects(readSummary(t + 40_000), /1分たつまで読み直しません/);
  assert.equal(calls.length, 1);
  resetTradeCache();
  mockServer(() => new Response("no", { status: 404 }));
  await assert.rejects(readSummary(t), /見る道がまだ有りません/);
  resetTradeCache();
  setTradeFetch((_url, init) => new Promise((_ok, ng) => init.signal?.addEventListener("abort", () => ng(new Error("aborted")))));
  // 休んでいたサーバーは、起きるまで10〜40秒かかる(#1176)。口座は30秒、ほかは20秒まで待ち、休んでいた印を付ける
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let done: TradeError | null = null;
    const summary = readSummary(t).catch((e: TradeError) => (done = e));
    mock.timers.tick(29_999);
    await Promise.resolve();
    assert.equal(done, null, "30秒までは待つ");
    mock.timers.tick(1);
    await summary;
    assert.ok(done && (done as TradeError).status === 504 && (done as TradeError).waking && /30秒で答えませんでした/.test((done as TradeError).message));
    resetTradeCache();
    const notes = readNotes(t).catch((e: TradeError) => e);
    mock.timers.tick(20_000);
    const e2 = (await notes) as TradeError;
    assert.ok(e2.status === 504 && e2.waking && /20秒で答えませんでした/.test(e2.message), "相場の様子は20秒");
    resetTradeCache();
    const trades = readTrades(90, t).catch((e: TradeError) => e);
    mock.timers.tick(20_000);
    const e3 = (await trades) as TradeError;
    assert.ok(e3.status === 504 && /20秒で答えませんでした/.test(e3.message), "売買の記録(約定と見解)も20秒");
  } finally {
    mock.timers.reset();
  }
  // 起ききる前は、つなぎの所が 503 を返す。休んでいた印を付ける。前に読んだ物があれば、それを返す
  resetTradeCache();
  mockServer(() => new Response("starting", { status: 503 }));
  await assert.rejects(readSummary(t), (e: TradeError) => e.status === 503 && e.waking && /起きる途中/.test(e.message));
  // 前に読んだ物があれば、起きる途中の 503 の時は、それを返す(画面は前の物を出したまま)
  resetTradeCache();
  mockServer(() => Response.json({ received: true, account: { login: "10000123" } }));
  await readSummary(t);
  mockServer(() => new Response("starting", { status: 503 }));
  const old = await readSummary(t + 31_000);
  assert.equal(old.stale, true);
  // ほかの失敗(500 など)には、休んでいた印を付けない
  resetTradeCache();
  mockServer(() => new Response("boom", { status: 500 }));
  await assert.rejects(readSummary(t), (e: TradeError) => e.status === 502 && !e.waking);
});

test("#1176 画面の口: 休んでいたサーバーが起きる途中の時は、waking を返す(画面が少し待って読み直す)", async () => {
  const req = (path: string) => new NextRequest(`http://localhost${path}`);
  const ctx = (part: string) => ({ params: Promise.resolve({ part }) });
  process.env.DUO_VIEW_KEY = "k";
  mockServer(() => new Response("starting", { status: 503 }));
  const r = await tradeRoute(req("/api/trade/summary"), ctx("summary"));
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { error: "サーバーが起きる途中でした(使わない間は休んでいます)", waking: true });
  resetTradeCache();
  mockServer(() => new Response("boom", { status: 500 }));
  const r2 = await tradeRoute(req("/api/trade/summary"), ctx("summary"));
  assert.equal(((await r2.json()) as { waking?: boolean }).waking, undefined, "ほかの失敗には付けない");
});

test("画面の口: 人間だけ。つないでいるかを返す。知らない部分は404。読んだ物を返す", async () => {
  const req = (path: string, headers: Record<string, string> = {}) => new NextRequest(`http://localhost${path}`, { headers });
  const ctx = (part: string) => ({ params: Promise.resolve({ part }) });
  assert.deepEqual(await (await tradeRoute(req("/api/trade/status"), ctx("status"))).json(), { connected: false });
  assert.equal((await tradeRoute(req("/api/trade/summary"), ctx("summary"))).status, 503, "鍵が無ければ 503");
  process.env.DUO_VIEW_KEY = "k";
  mockServer(() => Response.json({ received: true, account: { login: "10000123" } }));
  const ok = await tradeRoute(req("/api/trade/summary"), ctx("summary"));
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { data: { account: { login: string } } };
  assert.equal(body.data.account.login, "…123");
  assert.equal((await tradeRoute(req("/api/trade/nope"), ctx("nope"))).status, 404);
  process.env.API_TOKEN = "trade-892";
  try {
    const ai = { authorization: "Bearer trade-892", "x-actor-id": "claude-code:haruki" };
    assert.equal((await tradeRoute(req("/api/trade/summary", ai), ctx("summary"))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("画面の数の書き方: 符号・保有の長さ・線の範囲", () => {
  assert.deepEqual([signed(12.5), signed(-3.2), signed(0), signed(null)], ["+12.50", "−3.20", "0.00", "—"]);
  assert.equal(holdLabel("2026-01-05T07:00:00Z", "2026-01-05T07:45:00Z"), "45分");
  assert.equal(holdLabel("2026-01-05T07:00:00Z", "2026-01-05T13:00:00Z"), "6時間");
  assert.equal(holdLabel("2026-01-01T00:00:00Z", "2026-01-05T00:00:00Z"), "4日");
  const r = chartRange([{ at: "x", equity: 100, balance: 100 }], [90, null]);
  assert.ok(r && r.min < 90 && r.max > 100, JSON.stringify(r));
  assert.equal(chartRange([], []), null);
});

test("値は銘柄の桁のまま(1.10000 を 1.1 と見せない)。注文の種類は言葉で", () => {
  assert.equal(decimalsOf("1.10000", "1.11250", "0", ""), 5);
  assert.equal(decimalsOf("150.000", "0.00000"), 3, "0 の値は桁に数えない");
  assert.equal(decimalsOf("abc", null, undefined), 0);
  assert.equal(decimalsOf("1.123456789012"), 8, "上限は8桁");
  assert.deepEqual([priceText(1.1, 5), priceText(151, 3), priceText(null, 5)], ["1.10000", "151.000", "—"]);
  assert.deepEqual([orderLabel("sell_limit"), orderLabel("buy_stop"), orderLabel("odd")], ["売りの指値", "買いの逆指値", "odd"]);
});
