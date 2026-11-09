import { chromium } from "playwright-core";
// 低い画面のまま読み込み直しても、画面下のボタンを下へ送れるか(#322)。scripts/e2e/run.sh から起動する。
// iOS のホーム画面アプリを、navigator.standalone と画面の大きさで真似る
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 440, height: 956 }, screen: { width: 440, height: 956 }, isMobile: true, hasTouch: true });
// 画面(screen)の大きさは端末で決まる。Playwright は表示の大きさを変えると screen も変えるので、端末の値に止める
await ctx.addInitScript(() => {
  Object.defineProperty(Navigator.prototype, "standalone", { get: () => true });
  Object.defineProperty(Screen.prototype, "width", { get: () => 440 });
  Object.defineProperty(Screen.prototype, "height", { get: () => 956 });
});
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await ctx.newPage();
const shift = () => m.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--vv-shift").trim());
const settle = () => m.waitForTimeout(1500);

// ふだん: 一番高い高さを端末に残し、ボタンは送らない
await m.goto(`${B}/`);
await settle();
const stored = await m.evaluate(() => JSON.parse(localStorage.getItem("vv-max-height") ?? "{}"));
check("full height is stored", stored["portrait:440"] === 956, JSON.stringify(stored));
check("no shift at full height", (await shift()) === "0px", await shift());

// キーボードの高さ分だけ低いまま、アプリが読み込み直された
await m.setViewportSize({ width: 440, height: 620 });
await m.reload();
await settle();
check("shift after reload while stuck", (await shift()) === "336px", await shift());
const fab = await m.locator(".add-fab").boundingBox();
// ＋は画面下のタブ(#566。52px)の上に置く
check("+ button is sent down by the stuck amount", Math.round(fab.y + fab.height) === 620 - 16 - 52 + 336, JSON.stringify(fab));
await m.screenshot({ path: `${SP}/vv322-stuck.png` });

// 欄を選んでいる間(キーボード表示中)は送らない
await m.locator(".add-fab").dispatchEvent("click"); // 下へ送ったので、この大きさの表示では画面の外にある
await m.waitForSelector(".mqa-input");
await m.locator(".mqa-input").focus();
await m.evaluate(() => window.dispatchEvent(new Event("scroll")));
await m.waitForTimeout(300);
check("no shift while typing", (await shift()) === "0px", await shift());
await m.keyboard.press("Escape");

// 記録を開ける(?vvlog)
await m.goto(`${B}/?vvlog=1`);
await settle();
const logText = (await m.locator(".vv-log").textContent()) ?? "";
check("measurement log is shown", /path:\/\+300 ih=620 vh=620 vt=0 sh=956 max=956 shift=336/.test(logText), logText.slice(0, 300));
await m.screenshot({ path: `${SP}/vv322-log.png` });
check("log hidden without vvlog", await m.goto(`${B}/`).then(() => m.locator(".vv-log").count()) === 0);

// 画面より高い値は測り違いとして使わない
await m.evaluate(() => localStorage.setItem("vv-max-height", JSON.stringify({ "portrait:440": 2000 })));
await m.setViewportSize({ width: 440, height: 956 });
await m.reload();
await settle();
check("stored value above the screen is capped", (await shift()) === "0px", await shift());

// 記録が無ければ、読み込んだ時の低い高さを基準にする(従来どおり送らない)
await m.evaluate(() => localStorage.clear());
await m.setViewportSize({ width: 440, height: 620 });
await m.reload();
await settle();
check("no stored height: no shift", (await shift()) === "0px", await shift());

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
