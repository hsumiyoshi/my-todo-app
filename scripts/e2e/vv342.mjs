import { chromium } from "playwright-core";
// アプリに戻った時、表示領域(visualViewport)の高さだけが低いまま残り、スクロールした分だけ画面下のボタンが上がる(#342)。
// iOS の振る舞いを、visualViewport の値と、画面下に固定した印(.vv-mark)の位置を差し替えて真似る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 440, height: 500 }, screen: { width: 440, height: 500 }, isMobile: true, hasTouch: true });
await ctx.addInitScript(() => {
  Object.defineProperty(Navigator.prototype, "standalone", { get: () => true });
  Object.defineProperty(Screen.prototype, "width", { get: () => 440 });
  Object.defineProperty(Screen.prototype, "height", { get: () => 500 });
  // __vvBug の間: 表示領域はキーボード1枚分(346px)低く、スクロールした分だけ下へずれ、固定の物はその分だけ上がる
  window.__vvBug = false;
  const proto = VisualViewport.prototype;
  const h = Object.getOwnPropertyDescriptor(proto, "height");
  const top = Object.getOwnPropertyDescriptor(proto, "offsetTop");
  Object.defineProperty(proto, "height", { get() { return window.__vvBug ? window.innerHeight - 346 : h.get.call(this); } });
  Object.defineProperty(proto, "offsetTop", { get() { return window.__vvBug ? window.scrollY : top.get.call(this); } });
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    const r = rect.call(this);
    if (!window.__vvBug || !this.classList?.contains("vv-mark")) return r;
    return new DOMRect(r.x, r.y - window.scrollY, r.width, r.height);
  };
});
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await ctx.newPage();
const shift = () => m.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--vv-shift").trim());
const nudge = () => m.evaluate(() => window.dispatchEvent(new Event("scroll"))).then(() => m.waitForTimeout(300));

await m.goto(`${B}/`);
await m.waitForTimeout(1500);
check("no shift normally", (await shift()) === "0px", await shift());

// 表示領域が縮んだまま、下へスクロールする
const y = await m.evaluate(() => {
  window.__vvBug = true;
  window.scrollTo(0, 200);
  return Math.round(window.scrollY);
});
await nudge();
check("page scrolled", y > 40, String(y));
check("buttons are sent down by the drift", (await shift()) === `${y}px`, `${await shift()} (scrollY ${y})`);

// 上へ戻せば、ずれも消える
await m.evaluate(() => window.scrollTo(0, 0));
await nudge();
check("no shift back at the top", (await shift()) === "0px", await shift());

// 欄を選んでいる間(キーボード表示中)は送らない
await m.evaluate(() => window.scrollTo(0, 200));
await m.locator(".add-fab").dispatchEvent("click");
await m.waitForSelector(".mqa-input");
await m.locator(".mqa-input").focus();
await nudge();
check("no shift while typing", (await shift()) === "0px", await shift());
await m.keyboard.press("Escape");

// 記録に、固定の印の位置が残る
const entry = await m.evaluate(() => JSON.parse(localStorage.getItem("vv-log") ?? "[]").filter((e) => typeof e.fx === "number").pop());
check("log has the fixed mark position", entry && typeof entry.sc === "number", JSON.stringify(entry));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
