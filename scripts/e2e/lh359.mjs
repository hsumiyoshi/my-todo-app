import { chromium } from "playwright-core";
// #359: ホーム画面アプリを開いた時は、前の画面でなくホライズンから始める。
// #906 の A1: 描く前に移す / A2: AI 画面は、その日の最初に開いた時だけ移す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

/** 新しく開いたアプリ(前の利用の続きでない)。standalone はホーム画面アプリを真似る */
const open = async (standalone) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  if (standalone) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, "standalone", { get: () => true }));
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
};
const settle = (page) => page.waitForTimeout(1500);
const pathOf = (page) => new URL(page.url()).pathname;

// 開いた日(日本の日付)。#906 の A2 で、AI 画面はその日の最初だけホームへ移す
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(Date.now());
const yesterday = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(Date.now() - 86_400_000);
{
  const { ctx, page, errors } = await open(true);
  // #906 の A1: Todo の画面を描いてから移していた。描く前に移すので、Todo の画面は API を読まない
  const fromTodo = [];
  page.on("request", (r) => {
    try {
      if (new URL(r.url()).pathname.startsWith("/api/") && new URL(r.frame().url()).pathname === "/todo") fromTodo.push(r.url());
    } catch {}
  });
  await page.goto(`${B}/todo`);
  await page.waitForURL((u) => u.pathname === "/", { timeout: 10_000 }).catch(() => {});
  check("the app opened on Todo starts at the horizon", pathOf(page) === "/", page.url());
  check("the Todo page is not drawn before moving (no API reads from it)", fromTodo.length === 0, fromTodo.join(" "));
  await page.locator(".sidebar, .mobile-nav, nav").first().waitFor({ timeout: 10_000 }).catch(() => {});
  check("the horizon is visible after moving", (await page.evaluate(() => getComputedStyle(document.documentElement).visibility)) === "visible");
  // 30分以内に開き直した時は、その画面のまま(読み込み直しで、毎回ホライズンへ戻さない)
  await page.goto(`${B}/todo`);
  await settle(page);
  check("reopening within 30 minutes keeps the page", pathOf(page) === "/todo", page.url());
  check("no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
}
{
  const { ctx, page } = await open(true);
  await page.goto(`${B}/ai?task=none&src=push-reply`);
  await settle(page);
  check("a page opened from a notification stays", pathOf(page) === "/ai", page.url());
  await ctx.close();
}
{
  const { ctx, page } = await open(true);
  await page.goto(`${B}/capture`);
  await settle(page);
  check("the photo capture stays", pathOf(page) === "/capture", page.url());
  await ctx.close();
}
// #906 の A2: AI 画面は、今日もう開いていれば、30分を過ぎてもそのまま。今日の最初ならホームへ
for (const [label, lastDay, want] of [["already opened today", today, "/ai"], ["first open of the day", yesterday, "/"]]) {
  const { ctx, page } = await open(true);
  await ctx.addInitScript((d) => localStorage.setItem("launch-day", d), lastDay);
  await page.goto(`${B}/ai`);
  if (want === "/") await page.waitForURL((u) => u.pathname === "/", { timeout: 10_000 }).catch(() => {});
  else await settle(page);
  check(`the AI page, ${label}, goes to ${want}`, pathOf(page) === want, page.url());
  await ctx.close();
}
{
  const { ctx, page } = await open(false);
  await page.goto(`${B}/todo`);
  await settle(page);
  check("a browser tab is not moved", pathOf(page) === "/todo", page.url());
  await ctx.close();
}

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
