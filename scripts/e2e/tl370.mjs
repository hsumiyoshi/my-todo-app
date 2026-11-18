import { chromium } from "playwright-core";
// #370: スマホのタイムライン(日)で、時刻の枠だけが動き、上の行(日付・置く物を選ぶ・空きに詰める)は動かない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

// iPhone の大きさ(ホーム画面アプリの見えている高さ 873)
const ctx = await browser.newContext({ viewport: { width: 430, height: 873 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/timeline?mode=day`);
await p.locator(".timeline-scroll").waitFor({ timeout: 10_000 });
await p.waitForTimeout(2000);

const measure = () =>
  p.evaluate(() => {
    const box = document.querySelector(".timeline-scroll").getBoundingClientRect();
    return {
      pageOverflow: document.documentElement.scrollHeight - window.innerHeight,
      scrollY: window.scrollY,
      headTop: document.querySelector(".tray-open").getBoundingClientRect().top,
      boxTop: box.top,
      boxBottom: box.bottom,
      boxHeight: box.height,
      banner: !!document.querySelector(".three-banner"),
      innerH: window.innerHeight,
    };
  });

const before = await measure();
check("the page itself does not scroll", before.pageOverflow <= 1, JSON.stringify(before));
// 画面下のタブ(#566。52px)の分だけ、枠を低くする
const TAB = 52;
check("the hours box ends above the floating buttons", before.boxBottom <= before.innerH - TAB - 66 && before.boxBottom >= before.innerH - TAB - 80, JSON.stringify(before));
check("the start banner is shown (the case that pushed the page)", before.banner);

// 時刻の枠を動かしても、上の行は動かない
await p.evaluate(() => (document.querySelector(".timeline-scroll").scrollTop += 600));
await p.mouse.move(215, before.boxTop + 100);
await p.mouse.wheel(0, 400);
await p.waitForTimeout(500);
const scrolled = await measure();
check("scrolling the hours keeps the top row in place", scrolled.headTop === before.headTop && scrolled.scrollY === 0, JSON.stringify(scrolled));
await p.evaluate(() => window.scrollTo(0, 300));
await p.waitForTimeout(300);
check("the page cannot be scrolled away", (await measure()).scrollY === 0);

// --- 枠の外から縦に払った指も、枠を送る(#652 の続き。週の表示と同じ) ---
const cdp = await ctx.newCDPSession(p);
const swipe = async (x, y0, dy, dx = 0, steps = 8) => {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0 }] });
  for (let i = 1; i <= steps; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / steps, y: y0 + (dy * i) / steps }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await p.waitForTimeout(300);
};
const top = () => p.evaluate(() => document.querySelector(".timeline-scroll").scrollTop);
check("the page does not stretch as a whole", (await p.evaluate(() => [getComputedStyle(document.documentElement).overscrollBehaviorY, getComputedStyle(document.body).overscrollBehaviorY].join())) === "none,none");
await p.evaluate(() => (document.querySelector(".timeline-scroll").scrollTop = 400));
// 枠のすぐ上の行(「置く物を選ぶ」の行)から払う。7.5px ずつ動かしても、端数を落とさない
const above = await p.locator(".tray-open").boundingBox();
await swipe(above.x + above.width / 2, above.y + above.height / 2, -120);
check("a finger swiped up from the row above the hours scrolls them", Math.abs((await top()) - 520) <= 1, String(await top()));
await swipe(above.x + above.width / 2, above.y + above.height / 2, 60);
check("a finger swiped down from the row above the hours scrolls them back", Math.abs((await top()) - 460) <= 1, String(await top()));
check("the page stays put while the finger moves outside", (await measure()).scrollY === 0 && (await measure()).headTop === before.headTop);

// 上の物が減ったら(今日の3つの1行を後でにした。#730)、枠を伸ばして空きを埋める
await p.locator(".three-banner-later").click();
await p.waitForTimeout(800);
const after = await measure();
check("the box grows when the banner goes away", !after.banner && after.boxHeight > before.boxHeight + 20, `${before.boxHeight} -> ${after.boxHeight}`);
check("still no page scroll after the banner goes away", after.pageOverflow <= 1, JSON.stringify(after));
// 最後の時刻(23時)は、左下のカメラより上まで送れる
await p.evaluate(() => { const el = document.querySelector(".timeline-scroll"); el.scrollTop = el.scrollHeight; });
await p.waitForTimeout(300);
const last = await p.evaluate(() => {
  const lines = [...document.querySelectorAll(".timeline-scroll .hour-label")];
  const label = lines.at(-1)?.getBoundingClientRect();
  const cam = document.querySelector(".capture-fab")?.getBoundingClientRect();
  return { labelBottom: label?.bottom ?? null, camTop: cam?.top ?? null, text: lines.at(-1)?.textContent };
});
check("the last hour scrolls above the camera button", last.labelBottom !== null && last.camTop !== null && last.labelBottom <= last.camTop, JSON.stringify(last));
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
