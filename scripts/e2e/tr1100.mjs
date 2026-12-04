import http from "node:http";
import { chromium } from "playwright-core";
// #1100: トレードの画面で、サーバーを読む回数の上限(1分に6回)に当たった区画を、空きが出る頃に自動で読み直す。
// 作り物の二人三脚のサーバー(数字と銘柄は作り物)で確かめる。会議の情報の道だけ、初めの2回は失敗を返す。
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
const notes = { updated_at: "2026-01-06T07:10:00+09:00", symbols: { TEST0: { move: "TR1100 作り物の動き", ahead: "", up: "", down: "" } }, glossary: [] };

const hits = [];
let notesHits = 0;
const mock = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  hits.push({ path: u.pathname, at: Date.now() });
  if (req.headers.authorization !== "Bearer e2e-view-key") return res.writeHead(401).end("no");
  const send = (body, type = "application/json") => res.writeHead(200, { "content-type": type }).end(typeof body === "string" ? body : JSON.stringify(body));
  if (u.pathname === "/v/state") return send(state);
  if (u.pathname === "/v/equity") return send(equityCsv, "text/csv");
  if (u.pathname === "/v/deals") return send(dealsCsv, "text/csv");
  if (u.pathname === "/v/reviews") return send([]);
  if (u.pathname === "/v/notes") {
    notesHits++;
    // 初めの2回は失敗(読んだ物を持てないので、読み直すたびに回数を使う)
    if (notesHits <= 2) return res.writeHead(500).end("busy");
    return send(notes);
  }
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  const notesBox = p.locator('[aria-label="相場の様子"]');
  const reload = p.locator(".page-header .btn", { hasText: /読み直す|読んでいます/ });

  // 1. 開く: 5回読む。会議の情報は失敗
  await p.goto(B + "/trade");
  await p.locator('[aria-label="口座"] .tr-stats').waitFor({ timeout: 15_000 });
  await notesBox.locator(".tr-error").waitFor({ timeout: 15_000 });
  check("1 開くと5回読む(口座・推移・約定・見解・会議)", hits.length === 5, JSON.stringify(hits.map((h) => h.path)));

  // 2. 読み直す: 持っている物は読まず、会議の情報だけ読む(6回目)。また失敗
  await p.waitForFunction(() => [...document.querySelectorAll(".page-header .btn")].some((b) => b.textContent === "読み直す" && !b.disabled));
  await reload.click();
  await p.waitForFunction(() => [...document.querySelectorAll(".page-header .btn")].some((b) => b.textContent === "読み直す" && !b.disabled), null, { timeout: 15_000 });
  check("2 読み直すと、持っていない会議の情報だけ読む", hits.length === 6 && hits[5].path === "/v/notes", JSON.stringify(hits.map((h) => h.path)));
  const kept = (await p.locator('[aria-label="口座"]').textContent()) ?? "";
  check("2 読み直しても、口座は出たまま", kept.includes("10,010") || kept.includes("10010"), kept.slice(0, 80));

  // 3. もう一度: 上限(1分に6回)。自動で読み直すと出し、ボタンは待つ
  await reload.click();
  const retry = notesBox.locator(".tr-retry");
  await retry.waitFor({ timeout: 10_000 });
  const msg = (await retry.textContent()) ?? "";
  check("3 上限の区画は、自動で読み直すと出す", /1分に6回まで/.test(msg) && /\d+秒ほどで、自動で読み直します/.test(msg), msg);
  check("3 読み直しを待つ間、読み直すボタンは押せない", await reload.isDisabled());
  check("3 上限の間は、サーバーを読みに行かない", hits.length === 6, String(hits.length));
  await p.screenshot({ path: `${SP}/tr1100-retry.png` });

  // 4. 空きが出る頃に、自動で読み直す(押さなくてよい)
  await notesBox.getByText("TR1100 作り物の動き").waitFor({ timeout: 80_000 });
  check("4 自動で読み直して、会議の情報が出る", (await retry.count()) === 0 && notesHits === 3);
  const first = hits[0].at;
  const inFirstMinute = hits.filter((h) => h.at - first < 60_000).length;
  check("4 どの1分も6回を越えない", inFirstMinute <= 6, String(inFirstMinute));
  await p.waitForFunction(() => [...document.querySelectorAll(".page-header .btn")].some((b) => b.textContent === "読み直す" && !b.disabled), null, { timeout: 10_000 });
  check("4 読み終わると、読み直すボタンが戻る", !(await reload.isDisabled()));
  await ctx.close();
} finally {
  await browser.close();
  mock.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
