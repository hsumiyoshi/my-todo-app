import http from "node:http";
import { chromium } from "playwright-core";
// #1072: トレードの画面を軽くする。作り物の二人三脚のサーバー(数字と銘柄は作り物)で確かめる。
// - 遅い道(有効証拠金の推移)を待たずに、届いた区画から出す
// - 約定と見解を、同時に読みに行く
// - 売買の行を押した時・線の上で指を動かした時に、描き直す量を減らす(時間は参考として出す)
// scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const MOCK_PORT = Number(process.env.DUO_MOCK_PORT ?? 4025);
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const EQUITY_DELAY = 3000;
const SLOW = 600; // 約定と見解の、それぞれの遅れ
const TRADES = 300;
const POINTS = 720;
const now = Date.now();
const minute = (ms) => new Date(ms).toISOString().slice(0, 16);
const equityCsv = ["minute_utc,time_server,balance,equity,margin,profit", ...Array.from({ length: POINTS }, (_, i) => `${minute(now - (POINTS - 1 - i) * 3600_000)},x,10000,${(10000 + Math.sin(i / 9) * 60 + i / 10).toFixed(2)},1,0`)].join("\n");
const stamp = (ms) => {
  const t = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}.${p(t.getUTCMonth() + 1)}.${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:00`;
};
const dealRows = [];
for (let i = 0; i < TRADES; i++) {
  const at = now - (i + 1) * 6 * 3600_000;
  const pnl = i % 3 === 0 ? "-4.00" : "6.00";
  dealRows.push(`${1000 + i * 2},${5000 + i},${stamp(at)},0,TEST${i % 5},buy,in,client,0,0.01,1.10000,0,0,0.00,0.00,0.00,0.00,,0`);
  dealRows.push(`${1001 + i * 2},${5000 + i},${stamp(at + 3600_000)},0,TEST${i % 5},sell,out,client,0,0.01,1.10100,0,0,${pnl},0.00,0.00,0.00,,0`);
}
const dealsCsv = `deal,position_id,time,time_msc,symbol,type,entry,reason,magic,volume,price,sl,tp,profit,commission,swap,fee,comment,server_utc_offset_sec\n${dealRows.join("\n")}\n`;
const state = {
  received: true,
  age_sec: 5,
  account: { time: "2026.01.05 10:00:00", login: "10000123", currency: "USD", balance: "10000.00", equity: "10012.50", margin: "10", free_margin: "10000", profit: "12.50", server_utc_offset_sec: "0" },
  positions: [],
  orders: [],
  deals: { complete: true },
  lines: { set: true, equity: 10012.5, target: 11000, to_target: 987.5, to_target_pct: 9.88, max_loss_floor: 9400, to_max_loss: 612.5, to_max_loss_pct: 6.13, daily_floor: 9930, to_daily: 82.5, to_daily_pct: 0.83, warn_pct: 1 },
  alerts: [],
};
const reviews = [{ kind: "deal", account: "…123", position_id: "5000", text: "TR1072 作り物の見解", measures: [], created_at: "2026-01-05T08:00:00Z", updated_at: "2026-01-05T08:00:00Z" }];
const notes = { updated_at: "2026-01-06T07:10:00+09:00", symbols: { TEST0: { move: "TR1072 作り物の動き", ahead: "", up: "", down: "" } }, glossary: [] };

const hits = [];
const sent = {};
const startedAt = {};
const mock = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  hits.push(u.pathname);
  startedAt[u.pathname] = Date.now();
  if (req.headers.authorization !== "Bearer e2e-view-key") return res.writeHead(401).end("no");
  const send = (body, type = "application/json", delay = 0) =>
    setTimeout(() => {
      sent[u.pathname] = Date.now();
      res.writeHead(200, { "content-type": type }).end(typeof body === "string" ? body : JSON.stringify(body));
    }, delay);
  if (u.pathname === "/v/state") return send(state);
  if (u.pathname === "/v/equity") return send(equityCsv, "text/csv", EQUITY_DELAY);
  if (u.pathname === "/v/deals") return send(dealsCsv, "text/csv", SLOW);
  if (u.pathname === "/v/reviews") return send(reviews, "application/json", SLOW);
  if (u.pathname === "/v/notes") return send(notes);
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  const apiCalls = [];
  p.on("request", (r) => { if (r.url().includes("/api/trade/")) apiCalls.push(new URL(r.url()).pathname); });

  // 1. 遅い道を待たずに、届いた区画から出す
  const t0 = Date.now();
  await p.goto(B + "/trade");
  await p.locator('[aria-label="口座"] .tr-stats').waitFor({ timeout: 15_000 });
  const tAccount = Date.now() - t0;
  check("1 口座は、有効証拠金の推移(遅い道)を待たずに出る", !sent["/v/equity"], `口座が出るまで ${tAccount}ms`);
  check("1 待っている区画には「読んでいます」と出す", ((await p.locator('[aria-label="有効証拠金の推移"]').textContent()) ?? "").includes("読んでいます"));
  await p.locator(".tr-trade").first().waitFor({ timeout: 15_000 });
  const tTrades = Date.now() - t0;
  check("1 売買の記録も、遅い道を待たずに出る", !sent["/v/equity"], `売買の記録が出るまで ${tTrades}ms`);
  await p.locator(".tr-chart path.tr-equity").waitFor({ timeout: 15_000 });
  console.log(`INFO 線が出るまで ${Date.now() - t0}ms`);
  check("1 つないでいるかを、別に聞きに行かない", !apiCalls.includes("/api/trade/status"), JSON.stringify(apiCalls));

  // 2. 約定と見解は、同時に読みに行く
  const gap = Math.abs(startedAt["/v/deals"] - startedAt["/v/reviews"]);
  check("2 約定と見解を、同時に読みに行く", gap < SLOW / 2, `読み始めの差 ${gap}ms`);

  // 3. 数は前と同じ
  const meta = (await p.locator('[aria-label="売買の記録"] .tr-meta').textContent()) ?? "";
  check("3 売買の数えは変わらない", meta.includes(`閉じた売買 ${TRADES}回(勝ち 200・負け 100)`) && meta.includes("+800.00"), meta);
  check("3 売買の行は全部ある", (await p.locator(".tr-trade").count()) === TRADES);

  // 4. 押した時・指を動かした時の重さ(スマホを真似て、計算を4倍遅くする)
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const first = p.locator(".tr-trade").first();
  const clickMs = await p.evaluate(async () => {
    const heads = [...document.querySelectorAll(".tr-trade-head")];
    const t = performance.now();
    for (let i = 0; i < 10; i++) {
      heads[i].click();
      await new Promise((ok) => setTimeout(ok, 0));
    }
    return (performance.now() - t) / 10;
  });
  console.log(`INFO 売買の行を押して開くまで 平均 ${clickMs.toFixed(1)}ms(300行・4倍遅い計算機)`);
  check("4 押すと開く", (await p.locator(".tr-trade .tr-note, .tr-trade .tr-review").count()) === 1);
  await first.locator(".tr-trade-head").click();
  check("4 見解のある行は、見解を出す", ((await first.textContent()) ?? "").includes("TR1072 作り物の見解"));
  const hoverMs = await p.evaluate(async () => {
    const svg = document.querySelector(".tr-chart svg");
    const r = svg.getBoundingClientRect();
    const t = performance.now();
    for (let i = 0; i < 100; i++) {
      svg.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: r.left + 10 + ((r.width - 110) * i) / 100, clientY: r.top + 50 }));
      await new Promise((ok) => setTimeout(ok, 0));
    }
    return (performance.now() - t) / 100;
  });
  console.log(`INFO 線の上で指を動かす1回 平均 ${hoverMs.toFixed(2)}ms(720点・4倍遅い計算機)`);
  const cap = (await p.locator(".tr-chart-cap").textContent()) ?? "";
  check("4 指を置くと、その時の値が出る", /有効証拠金 [\d,]+\.\d\d・残高 10,000\.00/.test(cap), cap);
  check("4 指の場所に印が出る", (await p.locator(".tr-hover circle").count()) === 1);
  await ctx.close();
} finally {
  await browser.close();
  mock.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
