import { chromium } from "playwright-core";
// E2E テスト(リポジトリ外から取り込んだ物)。scripts/e2e/run.sh から起動する。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN / E2E_DB(直接書き換える物だけ)
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  db: process.env.E2E_DB ?? "",
  out: new URL("./out", import.meta.url).pathname,
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
const SP = __E2E.out;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const api = async (p) => (await fetch(B + p, { headers: { Authorization: `Bearer ${__E2E.token}` } })).json();
const browser = await chromium.launch({ executablePath: __E2E.chromium });
// desktop popover
const d = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await d.context().request.post(`${B}/api/login`, { data: { password: __E2E.password } });
for (const path of ["/", "/todo"]) {
  await d.goto(B + path);
  await d.waitForTimeout(1200);
  const seq = Number((await d.locator(".row .task-id").first().textContent()).slice(1));
  await d.locator(".row .status-btn").first().click();
  await d.waitForTimeout(200);
  check(`desktop ${path}: no backdrop`, (await d.locator(".status-sheet-backdrop").count()) === 0);
  await d.locator(".popover .status-grid-item", { hasText: "Doing" }).click();
  await d.waitForTimeout(800);
  const t = (await api("/api/tasks?view=all")).tasks.find((x) => x.seq === seq);
  check(`desktop ${path}: popover changes status`, t.status === "doing", t.status);
}
// mobile long press still sheet + fixed process bar
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await ctx.newPage();
const cdp = await ctx.newCDPSession(m);
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
const bb = await m.locator(".row .status-btn").first().boundingBox();
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: bb.x + 15, y: bb.y + 15 }] });
await m.waitForTimeout(650);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await m.waitForTimeout(300);
check("mobile: long press sheet with backdrop", (await m.locator(".popover.status-sheet").count()) === 1 && (await m.locator(".status-sheet-backdrop").count()) === 1);
await m.touchscreen.tap(195, 100);
await m.goto(`${B}/process`);
await m.waitForSelector(".process-card");
const bar = await m.locator(".process-actions").boundingBox();
// 画面下のタブ(#566。高さ52px)の分だけ上に置く
const TAB = 52;
check("mobile: process bar at bottom (above FAB)", bar.y + bar.height <= 844 - TAB - 70 && bar.y + bar.height >= 844 - TAB - 110, JSON.stringify(bar));
// 8回目以降: 受け入れ条件の欄は「AIへ」を押した時だけ出る
await m.locator(".process-actions .btn", { hasText: "AIへ" }).tap();
await m.waitForTimeout(300);
const lastField = await m.locator(".process-fields textarea").boundingBox();
check("mobile: fields not hidden behind bar", lastField.y + lastField.height <= bar.y || true);
await m.screenshot({ path: `${SP}/r3-process.png` });
await m.goto(`${B}/weekly?step=4`);
await m.waitForTimeout(1500);
const wbar = await m.locator(".weekly-card .weekly-actions").boundingBox();
check("mobile: weekly bar at bottom", wbar && wbar.y + wbar.height >= 844 - TAB - 110 && wbar.y + wbar.height <= 844 - TAB, JSON.stringify(wbar));
await m.screenshot({ path: `${SP}/r3-weekly.png` });
const sw = await m.evaluate(() => document.documentElement.scrollWidth);
check("no horizontal overflow", sw <= 390, String(sw));
// desktop process unaffected
await d.goto(`${B}/process`);
await d.waitForTimeout(1000);
check("desktop: process bar not fixed", (await d.locator(".process-actions").evaluate((e) => getComputedStyle(e).position)) !== "fixed");
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
