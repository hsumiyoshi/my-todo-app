import http from "node:http";
import { chromium } from "playwright-core";
// #1176: トレードの画面。二人三脚のサーバーは、使わない間は休んでいて、起きるまで10〜40秒かかる。
// 口座を先に読んでサーバーを起こし、それから残りを読む。起きる途中で読めなかった区画は、少し待って1回だけ読み直す。
// それでも読めなかった区画は、区画ごとに読み直せる。作り物の二人三脚のサーバー(数字と銘柄は作り物)で確かめる。
// 口座の道は初めの1回だけ3秒待たせ、約定の道は初めの2回は 503(起きる途中)を返す。
// scripts/e2e/run.sh から起動する(1分の上限が空くのを待つので、1分ほどかかる)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const MOCK_PORT = Number(process.env.DUO_MOCK_PORT ?? 4025);
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const now = Date.now();
const minute = (ms) => new Date(ms).toISOString().slice(0, 16);
const equityCsv = ["minute_utc,time_server,balance,equity,margin,profit", ...Array.from({ length: 24 }, (_, i) => `${minute(now - (23 - i) * 3600_000)},x,10000,${10000 + i},1,0`)].join("\n");
const dealsCsv = "deal,position_id,time,time_msc,symbol,type,entry,reason,magic,volume,price,sl,tp,profit,commission,swap,fee,comment,server_utc_offset_sec\n";
const state = {
  received: true,
  age_sec: 5,
  account: { time: "2026.01.05 10:00:00", login: "10000123", currency: "USD", balance: "10000.00", equity: "10010.00", margin: "10", free_margin: "10000", profit: "10.00", server_utc_offset_sec: "0" },
  positions: [],
  orders: [],
  deals: { complete: true },
  lines: { set: false },
  alerts: [],
};
const notes = { updated_at: "2026-01-06T07:10:00+09:00", symbols: { TEST0: { move: "TR1176 作り物の動き", ahead: "", up: "", down: "" } }, glossary: [] };

const hits = [];
let stateDoneAt = 0;
let stateHits = 0;
let dealsHits = 0;
const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  hits.push({ path: u.pathname, at: Date.now() });
  if (req.headers.authorization !== "Bearer e2e-view-key") return res.writeHead(401).end("no");
  const send = (body, type = "application/json") => res.writeHead(200, { "content-type": type }).end(typeof body === "string" ? body : JSON.stringify(body));
  if (u.pathname === "/v/state") {
    stateHits++;
    // 初めの1回は、休んでいたサーバーが起きるまでの間として、3秒待たせる
    if (stateHits === 1) await new Promise((ok) => setTimeout(ok, 3000));
    stateDoneAt = Date.now();
    return send(state);
  }
  if (u.pathname === "/v/equity") return send(equityCsv, "text/csv");
  if (u.pathname === "/v/deals") {
    dealsHits++;
    // 初めの2回は、起ききる前のつなぎの所の返事(503)
    if (dealsHits <= 2) return res.writeHead(503).end("starting");
    return send(dealsCsv, "text/csv");
  }
  if (u.pathname === "/v/reviews") return send([]);
  if (u.pathname === "/v/notes") return send(notes);
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  const tradesBox = p.locator('[aria-label="売買の記録"]');
  const notesBox = p.locator('[aria-label="相場の様子"]');

  // 1. 開く: 口座を先に読み、起きるのを待つ間は、休んでいた時の待ち時間を書いておく
  await p.goto(B + "/trade");
  const waitNote = ((await p.locator('[aria-label="口座"] .tr-note').first().textContent({ timeout: 2500 }).catch(() => "")) ?? "").trim();
  check("1 読んでいる間は、休んでいた時は30秒ほどかかると書く", /起きるまで30秒ほど/.test(waitNote), waitNote);
  await p.locator('[aria-label="口座"] .tr-stats').waitFor({ timeout: 15_000 });
  await notesBox.getByText("TR1176 作り物の動き").waitFor({ timeout: 15_000 });
  const others = hits.filter((h) => h.path !== "/v/state");
  check("1 口座を読み終えてから、残りの道を読む", stateDoneAt > 0 && others.length >= 4 && others.every((h) => h.at >= stateDoneAt), JSON.stringify(hits.map((h) => [h.path, h.at - hits[0].at])));

  // 2. 約定が起きる途中(503)の時は、少し待って1回だけ自動で読み直す
  const waking = tradesBox.locator(".tr-retry", { hasText: "起きるのを待って" });
  const sawWaking = await waking.waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
  check("2 起きる途中で読めなかった区画は、待って読み直していると出す", sawWaking);
  const retryBtn = tradesBox.getByRole("button", { name: "この区画を読み直す" });
  await retryBtn.waitFor({ timeout: 15_000 });
  check("2 自動の読み直しは1回だけ。それでも読めなければ、区画の読み直しのボタンを出す", dealsHits === 2, String(dealsHits));
  check("2 ほかの区画は、出たまま", (await notesBox.getByText("TR1176 作り物の動き").count()) === 1 && (await p.locator('[aria-label="口座"] .tr-stats').count()) === 1);
  await p.screenshot({ path: `${SP}/tr1176-retry.png` });

  // 3. 区画の読み直し: その区画だけ読む(1分に6回の上限の間は、空きが出る頃に自動で読む)
  const before = hits.length;
  await retryBtn.click();
  await tradesBox.getByText("この90日の売買はありません").waitFor({ timeout: 80_000 });
  const added = hits.slice(before).map((h) => h.path);
  check("3 区画の読み直しで、売買の記録が出る。読むのは約定の道だけ", added.length >= 1 && added.every((x) => x === "/v/deals"), JSON.stringify(added));
  check("3 読めたら、区画の読み直しのボタンは消える", (await retryBtn.count()) === 0);
  await ctx.close();
} finally {
  await browser.close();
  mock.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
