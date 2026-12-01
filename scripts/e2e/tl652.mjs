import { chromium } from "playwright-core";
// #652: スマホのタイムライン(週)で、時刻の格子だけが動き、画面(ページ)は動かない。
// 高さを決め打ちにしていたため、ページが画面より長くなり、指で送ると曜日の行ごと上へ流れて、格子の下に空きが出た。
// 上の行(予定日・締切)が増えても、格子が縮んで画面に収まる事も見る。scripts/e2e/run.sh から起動する
// 時計は先の日(2031年5月14日 水曜 9:16)に止める。ほかのテストのタスクと、週が重ならないようにするため
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const AI = "claude-code:tl652";
const req = async (m, path, b, ai) => {
  const headers = ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
  const r = await fetch(B + path, { method: m, headers, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mk = async (title, extra = {}) => (await req("POST", "/api/tasks", { title, status: "todo", project: "t652", assigneeType: "human", ...extra }, AI)).json.task;
const done = (t) => req("PATCH", `/api/tasks/${t.id}`, { status: "done" });

// --- 作り物のタスク(2031年5月11日〜17日の週) ---
// 締切の行に、済みの数が出る日を作る(月曜1件・火曜2件)。水曜は、開いた締切が1件
await done(await mk("T652 書類を出す", { dueDate: "2031-05-12" }));
await done(await mk("T652 返事を書く", { dueDate: "2031-05-13" }));
await done(await mk("T652 予約を取る", { dueDate: "2031-05-13" }));
await mk("T652 見積りを返す", { dueDate: "2031-05-14" });
// 済みの時間枠(水曜 10:00〜12:00)
await done(await mk("T652 掃除をする", { scheduledDate: "2031-05-14", timeBlockStart: "2031-05-14T10:00:00", timeBlockEnd: "2031-05-14T12:00:00" }));

const NOW = new Date(2031, 4, 14, 9, 16, 0);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
// iPhone の大きさ(ホーム画面アプリの見えている高さ 873)
const ctx = await browser.newContext({ viewport: { width: 430, height: 873 }, isMobile: true, hasTouch: true });
await ctx.clock.setFixedTime(NOW);
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
// 時計を止めると、サーバーの描いた日付と食い違い、React が #418 を出す。時計を止めたテストだけの事なので、除いて数える
const realErrors = () => errors.filter((e) => !/Minified React error #418/.test(e));
const open = async () => {
  await p.goto(`${B}/timeline?mode=week`);
  await p.locator(".cal-week-scroll").waitFor({ timeout: 10_000 });
  await p.locator(".cal-chip", { hasText: "T652 見積りを返す" }).first().waitFor({ timeout: 10_000 });
  await p.waitForTimeout(1200);
};
await open();

const measure = () =>
  p.evaluate(() => {
    const el = document.querySelector(".cal-week-scroll");
    const box = el.getBoundingClientRect();
    const rows = [...document.querySelectorAll(".cal-allday")].map((r) => Math.round(r.getBoundingClientRect().height));
    return {
      pageOverflow: document.documentElement.scrollHeight - window.innerHeight,
      scrollY: window.scrollY,
      headTop: document.querySelector(".cal-week-head").getBoundingClientRect().top,
      rows,
      boxTop: box.top,
      boxBottom: box.bottom,
      boxHeight: box.height,
      scrollTop: el.scrollTop,
      chain: getComputedStyle(el).overscrollBehaviorY,
      innerH: window.innerHeight,
    };
  });

const TAB = 52;
const before = await measure();
check("phone: the week shown is the week of the held clock", (await p.locator(".cal-day-head.today .cal-dom").textContent()) === "14");
check("phone: the deadline row shows the finished counts", (await p.locator(".cal-row-due .cal-done-toggle").count()) >= 2, String(await p.locator(".cal-row-due .cal-done-toggle").count()));
check("phone: the page itself does not scroll", before.pageOverflow <= 1, JSON.stringify(before));
check("phone: the hours box ends above the floating buttons", before.boxBottom <= before.innerH - TAB - 66 && before.boxBottom >= before.innerH - TAB - 80, JSON.stringify(before));
check("phone: the week opens on the morning hours", before.scrollTop > 200, String(before.scrollTop));
check("phone: scrolling the hours does not pass on to the page", before.chain === "contain", before.chain);

// 時刻の格子を動かしても、曜日の行は動かない
await p.evaluate(() => (document.querySelector(".cal-week-scroll").scrollTop += 300));
await p.mouse.move(215, before.boxTop + 100);
await p.mouse.wheel(0, 400);
await p.waitForTimeout(500);
const scrolled = await measure();
check("phone: scrolling the hours keeps the weekday row in place", scrolled.headTop === before.headTop && scrolled.scrollY === 0 && scrolled.scrollTop > before.scrollTop, JSON.stringify(scrolled));
await p.evaluate(() => window.scrollTo(0, 300));
await p.waitForTimeout(300);
check("phone: the page cannot be scrolled away", (await measure()).scrollY === 0);

// --- 格子の外から縦に払った指も、格子を送る(#652 の続き) ---
// 画面は動かないので、iPhone は、格子の外から払った指を画面全体の引き伸ばしに使い、戻るまで格子が固まって見えた。
// 外から始めた縦の指の動きは、ブラウザに渡さず、格子を同じだけ送る
const cdp = await ctx.newCDPSession(p);
// hold は、指を離す前に止めておく長さ(止めてから離すと、ブラウザの惰性の送りが付かない)
const swipe = async (x, y0, dy, dx = 0, hold = 0, steps = 8) => {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0 }] });
  for (let i = 1; i <= steps; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / steps, y: y0 + (dy * i) / steps }] });
  if (hold) {
    await p.waitForTimeout(hold);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx, y: y0 + dy }] });
    await p.waitForTimeout(hold);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await p.waitForTimeout(300);
};
const top = () => p.evaluate(() => document.querySelector(".cal-week-scroll").scrollTop);
const weekOf = () => p.locator(".cal-day-head.today .cal-dom").count();
// 指の動きをブラウザに渡したか(渡さなかった動きは true)。window は document の後に受けるので、画面の判断の後の値が見える
await p.evaluate(() => { window.__tm = []; window.addEventListener("touchmove", (e) => window.__tm.push(e.defaultPrevented)); });
const kept = async () => p.evaluate(() => { const v = window.__tm; window.__tm = []; return v; });
check("phone: the page does not stretch as a whole", (await p.evaluate(() => [getComputedStyle(document.documentElement).overscrollBehaviorY, getComputedStyle(document.body).overscrollBehaviorY].join())) === "none,none");
await p.evaluate(() => (document.querySelector(".cal-week-scroll").scrollTop = 400));
const head = await p.locator(".cal-week-head").boundingBox();
// 曜日の行から、上へ 120px 払う → 格子が 120px 先へ進む
await kept();
await swipe(215, head.y + head.height / 2, -120);
const up = await top();
check("phone: a finger swiped up from the weekday row scrolls the hours", Math.abs(up - 520) <= 2, String(up));
const outside = await kept();
check("phone: that finger is not handed to the browser (no whole-page stretch)", outside.length >= 6 && outside.every(Boolean), JSON.stringify(outside));
// 下へ 80px 払う → 80px 戻る
await swipe(215, head.y + head.height / 2, 80);
const down = await top();
check("phone: a finger swiped down from the weekday row scrolls the hours back", Math.abs(down - 440) <= 2, String(down));
// 予定日・締切の行から払っても同じ
const row = await p.locator(".cal-allday").first().boundingBox();
await swipe(40, row.y + row.height / 2, -60);
check("phone: the rows above the hours take the same swipe, fractions included", Math.abs((await top()) - 500) <= 1, String(await top()));
check("phone: the page stays put while the finger moves outside", (await measure()).scrollY === 0 && (await measure()).headTop === before.headTop);
// 横に動かした指は、格子を送らない(前後の週へめくる操作に残す。60px より短いので、週は変わらない)
const aside = await top();
await swipe(215, head.y + head.height / 2, 3, 40);
check("phone: a sideways finger outside the hours leaves them alone", (await top()) === aside && (await weekOf()) === 1, String(await top()));
// 格子の中から払った指は、ブラウザが送る(二重には送らない)
const inside = await top();
await kept();
await swipe(215, before.boxTop + 200, -120, 0, 250);
const moved = (await top()) - inside;
check("phone: a finger inside the hours scrolls them once, not twice", moved > 60 && moved <= 125, String(moved));
const native = await kept();
check("phone: a finger inside the hours is left to the browser", native.every((v) => !v), JSON.stringify(native));
// 小さな窓(置き場を選ぶシートなど)の上の指は、触らない
await p.evaluate(() => { const d = document.createElement("div"); d.id = "t652-pop"; d.className = "popover"; d.style.cssText = "position:fixed;left:20px;top:60px;width:200px;height:80px;z-index:999"; document.body.appendChild(d); });
const held = await top();
await swipe(100, 100, -60);
check("phone: a finger on an open popover does not scroll the hours", (await top()) === held, String(await top()));
await p.evaluate(() => document.getElementById("t652-pop").remove());
// 予定を指で運んでいる間(指の上に見出しが出ている間)は、格子を送らない(運ぶ側が、格子の端で送る)
await p.evaluate(() => { const d = document.createElement("div"); d.id = "t652-ghost"; d.className = "drag-ghost"; d.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none"; document.body.appendChild(d); });
await swipe(215, head.y + head.height / 2, -60);
check("phone: while a task is being carried, the swipe does not scroll the hours", (await top()) === held, String(await top()));
await p.evaluate(() => document.getElementById("t652-ghost").remove());

// 最後の時刻(23時)は、左下のカメラより上まで送れる
await p.evaluate(() => { const el = document.querySelector(".cal-week-scroll"); el.scrollTop = el.scrollHeight; });
await p.waitForTimeout(300);
const last = await p.evaluate(() => {
  const labels = [...document.querySelectorAll(".cal-week-scroll .cal-hour-label")];
  const label = labels.at(-1)?.getBoundingClientRect();
  const cam = document.querySelector(".capture-fab")?.getBoundingClientRect();
  return { labelBottom: label?.bottom ?? null, camTop: cam?.top ?? null, text: labels.at(-1)?.textContent };
});
check("phone: the last hour scrolls above the camera button", last.text === "23:00" && last.labelBottom !== null && last.camTop !== null && last.labelBottom <= last.camTop, JSON.stringify(last));

// 開いている間に上の行が高くなったら(同じ日に、時刻の無い予定が3件)、格子を縮めて画面に収める。画面は開き直さない
for (const title of ["T652 買い物に行く", "T652 本を返す", "T652 電話をかける"]) await mk(title, { scheduledDate: "2031-05-15" });
await p.evaluate(() => window.dispatchEvent(new Event("todo:refresh")));
await p.locator(".cal-chip", { hasText: "T652 電話をかける" }).first().waitFor({ timeout: 10_000 });
await p.waitForTimeout(800);
const after = await measure();
const sum = (list) => list.reduce((a, b) => a + b, 0);
check("phone: the rows above the hours grew", sum(after.rows) > sum(before.rows) + 20, `${before.rows} -> ${after.rows}`);
check("phone: the hours box shrinks by the same amount", Math.abs(after.boxBottom - before.boxBottom) <= 1 && after.boxTop > before.boxTop + 20, JSON.stringify(after));
check("phone: still no page scroll after the rows grew", after.pageOverflow <= 1, JSON.stringify(after));
check("phone: the timeline raises no errors of its own", realErrors().length === 0, JSON.stringify(realErrors()));
await ctx.close();

// 低い画面(iPhone SE の大きさ)でも、格子を縮めて収める(PC 向けの最小の高さ 320px を、そのまま使わない)
const small = await browser.newContext({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
await small.clock.setFixedTime(NOW);
await small.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const s = await small.newPage();
await s.goto(`${B}/timeline?mode=week`);
await s.locator(".cal-chip", { hasText: "T652 見積りを返す" }).first().waitFor({ timeout: 10_000 });
await s.waitForTimeout(1200);
const low = await s.evaluate(() => {
  const box = document.querySelector(".cal-week-scroll").getBoundingClientRect();
  return { pageOverflow: document.documentElement.scrollHeight - window.innerHeight, boxBottom: box.bottom, boxHeight: box.height, innerH: window.innerHeight };
});
check("small phone: the page itself does not scroll", low.pageOverflow <= 1, JSON.stringify(low));
// 上の行が高い時は、最小の高さ(240px)で止まる。それでも、下のタブの裏には入らない
check("small phone: the hours box stays above the tab bar", low.boxBottom <= low.innerH - TAB && low.boxHeight >= 240 && low.boxHeight < 320, JSON.stringify(low));
await small.close();

// PC も、格子を画面の残りの高さに収め、画面(ページ)は動かさない(#992。前は画面の高さからの決め打ちだった)
const pc = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await pc.clock.setFixedTime(NOW);
await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const d = await pc.newPage();
await d.goto(`${B}/timeline?mode=week`);
await d.locator(".cal-week-scroll").waitFor({ timeout: 10_000 });
await d.waitForTimeout(800);
const desk = await d.evaluate(() => { const el = document.querySelector(".cal-week-scroll"); const cs = getComputedStyle(el); return { pad: cs.paddingBottom, bottom: Math.round(el.getBoundingClientRect().bottom), innerH: innerHeight, pageOverflow: document.documentElement.scrollHeight - innerHeight }; });
check("pc: the hours box fits the screen and the page does not scroll", desk.pad === "0px" && desk.bottom <= desk.innerH && desk.pageOverflow <= 1, JSON.stringify(desk));
check("pc: the page keeps the browser's own stretch", (await d.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY)) === "auto");
await pc.close();

// PC の大きさで指を使う端末(iPad)も、スマホと同じにする(#992)。画面(ページ)が動かなくなったので、
// 格子の外から縦に払った指は、格子を同じだけ送り、ブラウザに渡さない。画面全体の引き伸ばしも止める
const pad = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });
await pad.clock.setFixedTime(NOW);
await pad.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const t = await pad.newPage();
await t.goto(`${B}/timeline?mode=week`);
await t.locator(".cal-week-scroll").waitFor({ timeout: 10_000 });
await t.waitForTimeout(800);
const tcdp = await pad.newCDPSession(t);
await t.evaluate(() => { document.querySelector(".cal-week-scroll").scrollTop = 300; window.__tm = []; window.addEventListener("touchmove", (e) => window.__tm.push(e.defaultPrevented)); });
const th = await t.locator(".cal-week-head").boundingBox();
await tcdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: th.x + th.width / 2, y: th.y + th.height / 2 }] });
for (let i = 1; i <= 8; i++) await tcdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: th.x + th.width / 2, y: th.y + th.height / 2 - i * 10 }] });
await tcdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await t.waitForTimeout(300);
const wide = await t.evaluate(() => ({ top: document.querySelector(".cal-week-scroll").scrollTop, kept: window.__tm }));
check("tablet: a finger swiped up outside the hours scrolls them", Math.abs(wide.top - 380) <= 2, JSON.stringify(wide));
check("tablet: that finger is not handed to the browser", wide.kept.length > 0 && wide.kept.some((v) => v), JSON.stringify(wide.kept));
check("tablet: the page does not stretch as a whole", (await t.evaluate(() => [getComputedStyle(document.documentElement).overscrollBehaviorY, getComputedStyle(document.body).overscrollBehaviorY].join())) === "none,none");
await pad.close();

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
