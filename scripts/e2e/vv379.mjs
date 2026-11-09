import { chromium } from "playwright-core";
// ステータスバーの分だけ高さの違う姿(932 と 873)を、低いまま残ったと見誤らない(#379)。scripts/e2e/run.sh から起動する。
// iOS のホーム画面アプリを、navigator.standalone と画面の大きさで真似る
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, screen: { width: 430, height: 932 }, isMobile: true, hasTouch: true });
// 画面(screen)の大きさは端末で決まる。Playwright は表示の大きさを変えると screen も変えるので、端末の値に止める
await ctx.addInitScript(() => {
  Object.defineProperty(Navigator.prototype, "standalone", { get: () => true });
  Object.defineProperty(Screen.prototype, "width", { get: () => 430 });
  Object.defineProperty(Screen.prototype, "height", { get: () => 932 });
});
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await ctx.newPage();
const errors = [];
m.on("pageerror", (e) => errors.push(String(e)));
const shift = () => m.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--vv-shift").trim());
const stored = () => m.evaluate(() => JSON.parse(localStorage.getItem("vv-max-height") ?? "{}")["portrait:430"]);
const fabBottom = async () => {
  const b = await m.locator(".add-fab").boundingBox();
  return b ? Math.round(b.y + b.height) : null;
};
const settle = () => m.waitForTimeout(1500);

// 10/28 の本番の値: 一度だけ画面いっぱい(932)で開いた
await m.goto(`${B}/`);
await settle();
check("the full-screen launch is stored", (await stored()) === 932, String(await stored()));
check("no shift at the full-screen launch", (await shift()) === "0px", await shift());

// その後は、ステータスバーの下(873)で開き直した。＋を送ると、画面の外へ出た
await m.setViewportSize({ width: 430, height: 873 });
await m.reload();
await settle();
check("no shift in the status-bar mode", (await shift()) === "0px", await shift());
// ＋は画面下のタブ(#566。52px)の上に置く: 873 - 16 - 52
check("+ stays on screen (bottom 805)", (await fabBottom()) === 805, String(await fabBottom()));
check("the stored height follows the mode", (await stored()) === 873, String(await stored()));
await m.screenshot({ path: `${SP}/vv379-873.png` });

// 読み込み直さずに姿が変わった時も送らない
await m.setViewportSize({ width: 430, height: 932 });
await settle();
await m.setViewportSize({ width: 430, height: 873 });
await settle();
await m.evaluate(() => window.dispatchEvent(new Event("scroll")));
await m.waitForTimeout(300);
check("no shift after the mode changes in place", (await shift()) === "0px", await shift());

// 端末に 932 が残ったまま、873 で開いた(直す前の端末)
await m.evaluate(() => localStorage.setItem("vv-max-height", JSON.stringify({ "portrait:430": 932 })));
await m.reload();
await settle();
check("an old stored 932 does not shift the buttons", (await shift()) === "0px", await shift());
check("an old stored 932 is replaced", (await stored()) === 873, String(await stored()));

// キーボードの高さ分だけ低いまま残った時は、これまでどおり送る(#244 #322)
await m.setViewportSize({ width: 430, height: 537 });
await m.reload();
await settle();
check("a keyboard-sized stuck height still shifts", (await shift()) === "336px", await shift());
check("the stored height is kept while stuck", (await stored()) === 873, String(await stored()));
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
