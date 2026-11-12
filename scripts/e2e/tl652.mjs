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

// PC は今までどおり(格子の高さは、画面の高さからの決め打ちのまま)
const pc = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await pc.clock.setFixedTime(NOW);
await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const d = await pc.newPage();
await d.goto(`${B}/timeline?mode=week`);
await d.locator(".cal-week-scroll").waitFor({ timeout: 10_000 });
await d.waitForTimeout(800);
const desk = await d.evaluate(() => { const cs = getComputedStyle(document.querySelector(".cal-week-scroll")); return { max: cs.maxHeight, pad: cs.paddingBottom }; });
check("pc: the hours box keeps its own height rule", desk.max === "560px" && desk.pad === "0px", JSON.stringify(desk));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
