import http from "node:http";
import { chromium } from "playwright-core";
// #892: トレードの記録と振り返り。二人三脚のサーバー(ここでは同じ形を返す作り物のサーバー)を、見る鍵で開くたびに読む。
// 口座・損の線までの残り・有効証拠金の線・持っている物・売買の記録と見解・週のまとめ・相場の様子・盤面の数字。
// 口座の番号の全部と、鍵の値は、画面に出ない。続けて開いても、30秒の内は読み直さない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const MOCK_PORT = Number(process.env.DUO_MOCK_PORT ?? 4025);
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

// 作り物の二人三脚のサーバー(数字と口座の番号は作り物)
const hits = [];
const now = Date.now();
const minute = (ms) => new Date(ms).toISOString().slice(0, 16);
const equityCsv = ["minute_utc,time_server,balance,equity,margin,profit", ...Array.from({ length: 48 }, (_, i) => `${minute(now - (47 - i) * 3600_000)},x,10000,${(10000 + Math.sin(i / 5) * 40 + i).toFixed(2)},1,0`)].join("\n");
const day = (d) => {
  const t = new Date(now - d * 86400_000 + 2 * 3600_000);
  return `${t.getUTCFullYear()}.${String(t.getUTCMonth() + 1).padStart(2, "0")}.${String(t.getUTCDate()).padStart(2, "0")}`;
};
const dealsCsv = `deal,position_id,time,time_msc,symbol,type,entry,reason,magic,volume,price,sl,tp,profit,commission,swap,fee,comment,server_utc_offset_sec
400,0,${day(10)} 09:00:00,0,,balance,in,client,0,0,0,0,0,10000.00,0,0,0,入金,7200
500,111,${day(5)} 09:00:00,0,EURUSD,buy,in,expert,31260002,0.01,1.10000000,1.09000000,1.12000000,0.00,-0.04,0.00,0.00,DUO:S1:1,7200
501,111,${day(5)} 15:00:00,0,EURUSD,sell,out,tp,31260002,0.01,1.12000000,1.09000000,1.12000000,20.00,-0.04,0.00,0.00,[tp],7200
600,222,${day(3)} 10:00:00,0,USDJPY,sell,in,client,0,0.01,150.000,0,0,0.00,0.00,0.00,0.00,,7200
601,222,${day(3)} 12:00:00,0,USDJPY,buy,out,sl,0,0.01,150.500,0,0,-5.10,0.00,0.00,0.00,,7200
`;
const state = {
  received: true,
  age_sec: 8.2,
  account: { time: "2026.01.05 10:00:00", login: "10000123", currency: "USD", balance: "10000.00", equity: "10012.50", margin: "10", free_margin: "10000", profit: "12.50", server_utc_offset_sec: "7200" },
  positions: [{ ticket: "9", symbol: "EURUSD", side: "buy", volume: "0.01", price_open: "1.10000", sl: "0", tp: "0", price_current: "1.11250", profit: "12.50", swap: "0.00", time: "2026.01.05 09:00:00" }],
  orders: [{ ticket: "10", symbol: "USDJPY", type: "sell_limit", volume: "0.01", price: "151.000", sl: "0", tp: "0", time_setup: "2026.01.05 09:30:00" }],
  deals: { complete: true },
  lines: { set: true, equity: 10012.5, target: 11000, to_target: 987.5, to_target_pct: 9.88, max_loss_floor: 9400, to_max_loss: 612.5, to_max_loss_pct: 6.13, daily_floor: 9930, to_daily: 82.5, to_daily_pct: 0.83, warn_pct: 1 },
  alerts: [{ at: "2026-01-02T03:00:00Z", ref: "heartbeat:10000123:1767322500", text: "EAからの便りが 5 分とだえている" }],
};
const reviews = [
  { kind: "deal", account: "…123", position_id: "111", text: "TR892 利確まで届いた。損切りまでの幅は ATR の 0.8 倍", measures: [{ name: "R", value: 2, unit: "R" }], created_at: "2026-01-05T08:00:00Z", updated_at: "2026-01-05T08:00:00Z" },
  { kind: "week", week: "2026-W02", text: "TR892 2回入って、1回は利確", measures: [{ name: "合計", value: 1.2, unit: "R" }], created_at: "x", updated_at: "x" },
];
const notes = { updated_at: "2026-01-06T07:10:00+09:00", symbols: { EURUSD: { move: "TR892 ユーロは強い指標で上げた", ahead: "TR892 来週の雇用統計", up: "上の見方", down: "下の見方" } }, glossary: [{ term: "値幅", meaning: "ATR の事" }] };
const board = { today: "2026-01-06", sizing: { balance: 98765.43 }, symbols: [{ sym: "EURUSD", group: "fx", digits: 5, D1: { bars: [[1, 2, 3, 4, 5]], close: 1.1, atr: 0.01, move: 1.4, side: "上", pos: 82 }, H4: { close: 1.1, atr: 0.003, move: -0.4, side: "横", pos: 40 } }] };
const mock = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  hits.push(u.pathname);
  if (req.headers.authorization !== "Bearer e2e-view-key") return res.writeHead(401).end("no");
  const send = (body, type = "application/json") => res.writeHead(200, { "content-type": type }).end(typeof body === "string" ? body : JSON.stringify(body));
  if (u.pathname === "/v/state") return send(state);
  if (u.pathname === "/v/equity") return send(equityCsv, "text/csv");
  if (u.pathname === "/v/deals") return send(dealsCsv, "text/csv");
  if (u.pathname === "/v/reviews") return send(reviews);
  if (u.pathname === "/v/notes") return send(notes);
  if (u.pathname === "/v/board") return send(board);
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/trade");
  await p.locator(".tr-trade").first().waitFor({ timeout: 15_000 });
  await p.locator('[aria-label="相場の様子"] .tr-note-sym').first().waitFor({ timeout: 15_000 });
  return { ctx, p };
};

try {
  const { ctx, p } = await open({ width: 1280, height: 900 });
  // 1. 口座と損の線までの残り
  const acct = (await p.locator('[aria-label="口座"]').textContent()) ?? "";
  check("1 口座は末尾3桁。残高・有効証拠金・含み損益", acct.includes("口座 …123") && acct.includes("10,000.00") && acct.includes("10,012.50") && acct.includes("+12.50"), acct.slice(0, 160));
  check("1 損の線までの残り", acct.includes("全体の損の線まで612.506.13%") && acct.includes("目標まで987.509.88%"), acct.slice(0, 300));
  check("1 1日の損の線が近い時は、印を付ける", (await p.locator(".tr-stats .line.warn").count()) === 1 && ((await p.locator(".tr-stats .line.warn").textContent()) ?? "").includes("1日の損の線まで"));
  // 2. 線
  check("2 有効証拠金の線と、損の線・目標の名前", (await p.locator(".tr-chart path.tr-equity").count()) === 1 && (await p.locator(".tr-floor text").allTextContents()).join("|") === "全体の損の線|1日の損の線|目標");
  // 3. 持っている物と注文
  const pos = (await p.locator('[aria-label="持っている物と置いてある注文"]').textContent()) ?? "";
  check("3 持っている物と注文(値は銘柄の桁のまま・注文の種類は言葉で)", pos.includes("EURUSD") && pos.includes("買い") && pos.includes("1.10000 → 今 1.11250") && pos.includes("注文: 売りの指値") && pos.includes("151.000") && pos.includes("なし"), pos.slice(0, 200));
  // 4. 売買の記録と見解
  const tr = (await p.locator('[aria-label="売買の記録"] .tr-meta').textContent()) ?? "";
  check("4 閉じた売買の数え(入金の行は数えない)", tr.includes("閉じた売買 2回(勝ち 1・負け 1)") && tr.includes("+14.82"), tr);
  const first = p.locator(".tr-trade").filter({ hasText: "EURUSD" });
  check("4 売買の行: 損益・保有・閉じた理由・見解あり", ((await first.textContent()) ?? "").match(/\+19\.92.*6時間・利確・見解あり/) !== null, (await first.textContent()) ?? "");
  await first.locator(".tr-trade-head").click();
  check("4 押すと AI の見解", ((await first.textContent()) ?? "").includes("TR892 利確まで届いた") && ((await first.textContent()) ?? "").includes("R 2 R"));
  // 5. 週のまとめ・相場の様子
  check("5 週のまとめ", ((await p.locator('[aria-label="週のまとめ"]').textContent()) ?? "").includes("2026-W02"));
  const sym = p.locator('[aria-label="相場の様子"] .tr-note-sym').first();
  await sym.locator("summary").click();
  const nt = (await sym.textContent()) ?? "";
  check("5 相場の様子: 動きと理由・これからの材料・上と下の見方", nt.includes("TR892 ユーロは強い指標で上げた") && nt.includes("これからの材料TR892 来週の雇用統計") && nt.includes("下がる見方"), nt);
  // 6. 盤面は押した時だけ読む。金額は出さない
  const beforeBoard = hits.filter((h) => h === "/v/board").length;
  await p.getByRole("button", { name: /盤面の数字を読む/ }).click();
  await p.locator('[aria-label="盤面の数字"] table').waitFor({ timeout: 10_000 });
  const bd = (await p.locator('[aria-label="盤面の数字"]').textContent()) ?? "";
  check("6 盤面は押した時だけ・数字だけ", beforeBoard === 0 && bd.includes("EURUSD") && bd.includes("1.4") && bd.includes("82%") && !bd.includes("98765"), bd.slice(0, 120));
  // 7. 番号と鍵は出ない
  const html = await p.content();
  check("7 口座の番号の全部と、鍵の値は、ページに出ない", !html.includes("10000123") && !html.includes("e2e-view-key") && !html.includes("98765"));
  // 8. 読み直しても、30秒の内はサーバーを読まない(1分に6回の決まり)
  const n0 = hits.length;
  await p.getByRole("button", { name: "読み直す" }).click();
  await p.waitForTimeout(800);
  check("8 30秒の内の読み直しは、サーバーを読まない", hits.length === n0, `${n0} → ${hits.length}`);
  check("8 はじめの1回で読んだのは5本(盤面は除く)", ["/v/state", "/v/equity", "/v/deals", "/v/reviews", "/v/notes"].every((x) => hits.includes(x)) && n0 === 6, JSON.stringify(hits));
  await p.screenshot({ path: `${SP}/tr892-pc.png`, fullPage: true });
  await ctx.close();

  // 9. スマホ: 横にはみ出さない
  const m = await open({ width: 390, height: 844 });
  const wide = await m.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("9 スマホで横にはみ出さない", wide <= 0, String(wide));
  // 線の名前は、縮めずに 11px のまま描く(縮めると 5px ほどになり読めない)
  const fontPx = await m.p.locator(".tr-floor text").first().evaluate((el) => el.getBoundingClientRect().height);
  check("9 スマホでも線の名前が読める大きさ", fontPx >= 10, String(fontPx));
  await m.p.screenshot({ path: `${SP}/tr892-phone.png`, fullPage: true });
  await m.ctx.close();
} finally {
  await browser.close();
  mock.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
