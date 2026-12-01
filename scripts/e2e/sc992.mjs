import { chromium } from "playwright-core";
// E2E: PC と iPad の日・週のタイムラインで、画面(ページ)が動かず、時刻の枠の中だけが動くか(#992)。
// 人間が iPad で開くと、画面と枠の両方が動き、枠の中を払うだけでは下端まで送れなかった。
// 枠の高さを決め打ち(画面 - 210px・240px)にしていて、上に「今日の3つ」や予定・締切の行が並ぶと、下端が画面の外へ出ていた。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: __E2E.password }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined }); return r.json().catch(() => null); };
const today = new Date().toLocaleDateString("sv-SE");

// 予定・締切の行を増やす(枠の上端が下がる。決め打ちの高さでは、ここで下端が画面の外へ出た)
for (let i = 1; i <= 4; i++) {
  await req("POST", "/api/tasks", { title: `sc992 予定の行を増やす${i}（長めの題名で行を折り返させる）`, status: "todo", scheduledDate: today, dueDate: today });
}

const browser = await chromium.launch({ executablePath: __E2E.chromium });

/** 画面が動かず、枠と右の列が画面の中に収まっているか */
const measure = (p, frameSel) => p.evaluate((sel) => {
  const de = document.documentElement;
  const f = document.querySelector(sel);
  const tray = document.querySelector(".unscheduled-tray");
  const r = f.getBoundingClientRect();
  return {
    pageOver: de.scrollHeight - innerHeight,
    frameBottom: Math.round(r.bottom),
    frameScrolls: f.scrollHeight > f.clientHeight + 1,
    trayBottom: tray ? Math.round(tray.getBoundingClientRect().bottom) : null,
    vh: innerHeight,
  };
}, frameSel);

for (const [label, w, h] of [["iPad landscape", 1180, 820], ["iPad portrait", 820, 1180], ["PC", 1440, 900]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: label.startsWith("iPad") });
  await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
  const p = await ctx.newPage();

  // 日
  await p.goto(`${B}/timeline`);
  await p.waitForSelector(".timeline-scroll .hour-label");
  await p.waitForTimeout(800);
  let m = await measure(p, ".timeline-scroll");
  check(`${label} day: page does not scroll`, m.pageOver <= 1, `over=${m.pageOver}`);
  check(`${label} day: frame bottom inside the screen`, m.frameBottom <= m.vh, `bottom=${m.frameBottom} vh=${m.vh}`);
  check(`${label} day: frame scrolls inside`, m.frameScrolls);
  check(`${label} day: tray bottom inside the screen`, m.trayBottom !== null && m.trayBottom <= m.vh, `tray=${m.trayBottom} vh=${m.vh}`);
  // 枠の中だけで、最後の時刻(23時)まで送れる
  await p.locator(".timeline-scroll").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await p.waitForTimeout(200);
  const last = await p.locator(".timeline-scroll .hour-label", { hasText: /^23:00$/ }).boundingBox();
  check(`${label} day: 23:00 visible after scrolling the frame`, !!last && last.y + last.height <= m.vh, `y=${last && Math.round(last.y)}`);
  check(`${label} day: page still at the top`, (await p.evaluate(() => scrollY)) === 0);

  // 画面の高さが変わったら、測り直して収め直す(iPad を回した・窓を縮めた)
  await p.setViewportSize({ width: w, height: h - 120 });
  await p.waitForTimeout(500);
  m = await measure(p, ".timeline-scroll");
  check(`${label} day: refits after resize`, m.pageOver <= 1 && m.frameBottom <= m.vh && m.trayBottom <= m.vh, JSON.stringify(m));
  await p.setViewportSize({ width: w, height: h });

  // 週
  await p.goto(`${B}/timeline?mode=week`);
  await p.waitForSelector(".cal-week-scroll .cal-hour-label");
  await p.waitForTimeout(800);
  m = await measure(p, ".cal-week-scroll");
  check(`${label} week: page does not scroll`, m.pageOver <= 1, `over=${m.pageOver}`);
  check(`${label} week: grid bottom inside the screen`, m.frameBottom <= m.vh, `bottom=${m.frameBottom} vh=${m.vh}`);
  check(`${label} week: grid scrolls inside`, m.frameScrolls);
  await ctx.close();
}

// iPad の日: 画面が動かないので、枠の外から縦に払った指は、枠を同じだけ送る(スマホと同じ。#652 の続き)。
// 画面全体の引き伸ばしも止める。マウスの PC は、今までどおりブラウザに任せる
const pad = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });
await pad.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const t = await pad.newPage();
await t.goto(`${B}/timeline`);
await t.waitForSelector(".timeline-scroll .hour-label");
await t.waitForTimeout(800);
const cdp = await pad.newCDPSession(t);
await t.evaluate(() => { document.querySelector(".timeline-scroll").scrollTop = 300; window.__tm = []; window.addEventListener("touchmove", (e) => window.__tm.push(e.defaultPrevented)); });
const head = await t.locator(".timeline-pane-head").boundingBox();
const x = head.x + head.width / 2, y = head.y + head.height / 2;
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - i * 10 }] });
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await t.waitForTimeout(300);
const moved = await t.evaluate(() => ({ top: document.querySelector(".timeline-scroll").scrollTop, kept: window.__tm, page: scrollY }));
check("iPad day: a finger swiped up outside the frame scrolls it", Math.abs(moved.top - 380) <= 2 && moved.page === 0, JSON.stringify(moved));
check("iPad day: that finger is not handed to the browser", moved.kept.some((v) => v), JSON.stringify(moved.kept));
check("iPad day: the page does not stretch as a whole", (await t.evaluate(() => [getComputedStyle(document.documentElement).overscrollBehaviorY, getComputedStyle(document.body).overscrollBehaviorY].join())) === "none,none");
await pad.close();
const pc = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await pc.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const d = await pc.newPage();
await d.goto(`${B}/timeline`);
await d.waitForSelector(".timeline-scroll .hour-label");
check("PC day: the page keeps the browser's own stretch", (await d.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY)) === "auto");
await pc.close();

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
