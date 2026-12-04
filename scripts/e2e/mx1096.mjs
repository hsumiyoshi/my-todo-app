import { chromium } from "playwright-core";
// #1096: タイムラインを画面いっぱいに広げる。見出しの「広げる」で、左の一覧と今日の3つをしまう。スマホは下のタブと浮かぶボタンもしまう。
// 端末に覚え、開き直しても広げたまま。ほかの画面では効かない。「戻す」で元に戻る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, path, extra = {}) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + path);
  return { ctx, p };
};
const shown = (p, sel) => p.locator(sel).first().isVisible().catch(() => false);
const maxed = (p) => p.evaluate(() => document.documentElement.classList.contains("tl-max"));
const bodyWidth = (p) => p.evaluate(() => Math.round(document.querySelector(".timeline-body")?.getBoundingClientRect().width ?? 0));

try {
  // 1. PC: 広げると、左の一覧と今日の3つがしまわれ、タイムラインが広がる
  const { ctx, p } = await open({ width: 1280, height: 900 }, "/timeline");
  await p.locator(".timeline-body").waitFor({ timeout: 15_000 });
  // 今日の3つは、読み込んでから出る
  await p.locator(".three-banner").waitFor({ timeout: 10_000 }).catch(() => {});
  const btn = p.locator(".tl-max-btn");
  check("1 the button reads 広げる at first", (await btn.textContent())?.includes("広げる") && (await btn.getAttribute("aria-pressed")) === "false");
  check("1 the side menu and 今日の3つ show at first", (await shown(p, ".sidebar")) && (await shown(p, ".three-banner")));
  const before = await bodyWidth(p);
  await btn.click();
  await p.waitForTimeout(300);
  const after = await bodyWidth(p);
  check("1 広げる hides the side menu and 今日の3つ", !(await shown(p, ".sidebar")) && !(await shown(p, ".three-banner")) && (await maxed(p)));
  check("1 the timeline gets wider", after >= before + 150, `${before} -> ${after}`);
  check("1 the button now reads 戻す", (await btn.textContent())?.includes("戻す") && (await btn.getAttribute("aria-pressed")) === "true");
  await p.screenshot({ path: `${SP}/mx1096-pc-max.png` });
  // 週と月も広げたまま
  await p.getByRole("tab", { name: "週" }).click();
  await p.locator(".cal-week-body").waitFor({ timeout: 10_000 });
  check("1 the week view stays maximized", (await maxed(p)) && !(await shown(p, ".sidebar")));
  await p.getByRole("tab", { name: "日" }).click();
  await p.locator(".timeline-body").waitFor({ timeout: 10_000 });
  // 開き直しても広げたまま
  await p.reload();
  await p.locator(".timeline-body").waitFor({ timeout: 15_000 });
  await p.waitForTimeout(300);
  check("1 a reload keeps it maximized", (await maxed(p)) && !(await shown(p, ".sidebar")));
  // ほかの画面では効かない
  await p.goto(`${B}/items`);
  await p.locator(".sidebar").waitFor({ timeout: 10_000 });
  check("1 other pages are not maximized", !(await maxed(p)) && (await shown(p, ".sidebar")));
  // 戻すで元に戻る
  await p.goto(`${B}/timeline`);
  await p.locator(".timeline-body").waitFor({ timeout: 15_000 });
  await p.waitForTimeout(300);
  await p.locator(".tl-max-btn").click();
  await p.locator(".three-banner").waitFor({ timeout: 10_000 }).catch(() => {});
  check("1 戻す brings the side menu back", !(await maxed(p)) && (await shown(p, ".sidebar")) && (await shown(p, ".three-banner")));
  await ctx.close();

  // 2. スマホ: 下のタブと浮かぶボタンもしまう。ボタンは画面の中
  const m = await open({ width: 390, height: 844 }, "/timeline", { isMobile: true, hasTouch: true });
  await m.p.locator(".timeline-body").waitFor({ timeout: 15_000 });
  await m.p.locator(".three-banner").waitFor({ timeout: 10_000 }).catch(() => {});
  const mbtn = m.p.locator(".tl-max-btn");
  const box = await mbtn.boundingBox();
  check("2 phone: the button is on the screen", !!box && box.x >= 0 && box.x + box.width <= 390 && box.height >= 28, JSON.stringify(box));
  check("2 phone: the tab bar shows at first", await shown(m.p, ".tabbar"));
  await mbtn.tap();
  await m.p.waitForTimeout(300);
  check("2 phone: 広げる hides the tab bar, the + and camera buttons, and 今日の3つ", !(await shown(m.p, ".tabbar")) && !(await shown(m.p, ".add-fab")) && !(await shown(m.p, ".capture-fab")) && !(await shown(m.p, ".three-banner")));
  check("2 phone: the day/week/month switch is still there", await shown(m.p, ".timeline-modes"));
  check("2 phone: the page is not widened", (await m.p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await m.p.screenshot({ path: `${SP}/mx1096-phone-max.png` });
  await m.p.locator(".tl-max-btn").tap();
  await m.p.waitForTimeout(300);
  check("2 phone: 戻す brings the tab bar back", await shown(m.p, ".tabbar"));
  await m.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
