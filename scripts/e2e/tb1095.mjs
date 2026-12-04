import { chromium } from "playwright-core";
// #1095: タイムラインのテーマの帯の名前を、予定に隠させない。名前は帯の右の細い列に縦書きで出し、予定はその手前で止める。
// 短い帯(30分)でも名前が読めるよう、名前は次の帯の始まりまで伸ばす。帯の無い日は、予定を今まで通り右端まで広げる。
// 日・週の画面と、スマホの幅で確かめる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
// 日本時間の今日から n 日
const jst = (n = 0) => new Date(Date.now() + 9 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);
const today = jst(0);
const tomorrow = jst(1);
const dow = new Date(`${today}T00:00:00Z`).getUTCDay();

// 今日の曜日だけ: ロボット 9:00〜11:00、家のこと 13:00〜13:30(短い帯)
const put = await req("PUT", "/api/frames", {
  categories: [{ id: "robot", name: "ロボット" }, { id: "home", name: "家のこと" }],
  restId: null,
  rules: [],
  slots: [
    { id: "s1", categoryId: "robot", days: [dow], start: "09:00", end: "11:00" },
    { id: "s2", categoryId: "home", days: [dow], start: "13:00", end: "13:30" },
  ],
});
check("0 the frames are saved", put.status === 200, JSON.stringify(put.json).slice(0, 120));
const mk = async (title, day, from, to) => (await req("POST", "/api/tasks", { title, status: "todo", timeBlockStart: `${day}T${from}:00`, timeBlockEnd: `${day}T${to}:00` })).json?.task;
// 帯の頭に重なる予定と、それと重なって横に2列になる予定。短い帯をまるごと覆う予定。帯の無い明日の予定
const made = [
  await mk("TB1095 帯の頭の予定", today, "09:00", "10:00"),
  await mk("TB1095 並ぶ予定", today, "09:30", "10:30"),
  await mk("TB1095 短い帯の予定", today, "13:00", "13:30"),
  await mk("TB1095 明日の予定", tomorrow, "09:00", "10:00"),
];
check("0 the appointments are made", made.every((t) => t?.id), JSON.stringify(made.map((t) => t?.seq)));

// 名前の箱と予定の箱が重ならないか、名前が縦書きで全部入っているかを、同じ瞬間に測る
const names = (page, scope, blockSel) =>
  page.evaluate(
    ([scope, blockSel]) => {
      const root = document.querySelector(scope);
      if (!root) return null;
      const blocks = [...root.querySelectorAll(blockSel)].map((b) => b.getBoundingClientRect());
      const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      return [...root.querySelectorAll(".frame-band-name")].map((n) => {
        const r = n.getBoundingClientRect();
        return { text: n.textContent, vertical: getComputedStyle(n).writingMode === "vertical-rl", whole: n.scrollHeight <= n.clientHeight + 1, covered: blocks.some((b) => hit(r, b)), blocks: blocks.length };
      });
    },
    [scope, blockSel]
  );
const allClear = (list) => !!list && list.length === 2 && list.every((n) => n.vertical && n.whole && !n.covered);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, path, extra = {}) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + path);
  return { ctx, p };
};
const scrollW = (p) => p.evaluate(() => document.documentElement.scrollWidth);

try {
  // 1. 日のタイムライン(PC)
  const { ctx, p } = await open({ width: 1280, height: 900 }, "/timeline");
  await p.locator(".timeline-body .frame-band-name", { hasText: "家のこと" }).waitFor({ timeout: 15_000 });
  await p.locator(".timeline-body .time-block", { hasText: "TB1095 短い帯の予定" }).waitFor({ timeout: 10_000 });
  const day = await names(p, ".timeline-body", ".time-block");
  check("1 day: both names are vertical, whole and not under an appointment", allClear(day), JSON.stringify(day));
  check("1 day: the 30-minute band shows its whole name", day?.find((n) => n.text === "家のこと")?.whole === true, JSON.stringify(day));
  await p.locator(".timeline-body .time-block", { hasText: "TB1095 帯の頭の予定" }).scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/tb1095-day-pc.png` });
  // 帯の無い日は、予定を右端まで広げる(名前の列を空けない)
  await p.getByRole("button", { name: "次の日" }).click();
  const tm = p.locator(".timeline-body .time-block", { hasText: "TB1095 明日の予定" });
  await tm.waitFor({ timeout: 10_000 });
  const gap = await p.evaluate(() => {
    const body = document.querySelector(".timeline-body").getBoundingClientRect();
    const b = [...document.querySelectorAll(".timeline-body .time-block")].find((x) => x.textContent.includes("TB1095 明日の予定")).getBoundingClientRect();
    return Math.round(body.right - b.right);
  });
  check("1 day: a day without bands keeps appointments to the right edge", (await p.locator(".timeline-body .frame-band").count()) === 0 && gap <= 12, String(gap));

  // 2. 週(PC)
  await p.goto(`${B}/timeline?mode=week`);
  await p.locator(`.cal-day-col[data-day="${today}"] .frame-band-name`, { hasText: "家のこと" }).waitFor({ timeout: 15_000 });
  await p.locator(`.cal-day-col[data-day="${today}"] .cal-block`).first().waitFor({ timeout: 10_000 });
  const week = await names(p, `.cal-day-col[data-day="${today}"]`, ".cal-block");
  check("2 week: both names are vertical, whole and not under an appointment", allClear(week), JSON.stringify(week));
  await p.locator(`.cal-day-col[data-day="${today}"] .frame-band`).first().scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/tb1095-week-pc.png` });
  await ctx.close();

  // 3. スマホ
  const m = await open({ width: 390, height: 844 }, "/timeline", { isMobile: true, hasTouch: true });
  await m.p.locator(".timeline-body .frame-band-name", { hasText: "家のこと" }).waitFor({ timeout: 15_000 });
  await m.p.locator(".timeline-body .time-block", { hasText: "TB1095 短い帯の予定" }).waitFor({ timeout: 10_000 });
  const mday = await names(m.p, ".timeline-body", ".time-block");
  check("3 phone day: both names are clear of appointments", allClear(mday), JSON.stringify(mday));
  check("3 phone day: the page is not widened", (await scrollW(m.p)) <= 390, String(await scrollW(m.p)));
  await m.p.locator(".timeline-body .time-block", { hasText: "TB1095 帯の頭の予定" }).scrollIntoViewIfNeeded();
  await m.p.screenshot({ path: `${SP}/tb1095-day-phone.png` });
  await m.p.goto(`${B}/timeline?mode=week`);
  await m.p.locator(`.cal-day-col[data-day="${today}"] .frame-band-name`, { hasText: "家のこと" }).waitFor({ timeout: 15_000 });
  await m.p.locator(`.cal-day-col[data-day="${today}"] .cal-block`).first().waitFor({ timeout: 10_000 });
  const mweek = await names(m.p, `.cal-day-col[data-day="${today}"]`, ".cal-block");
  check("3 phone week: both names are clear of appointments", allClear(mweek), JSON.stringify(mweek));
  check("3 phone week: the page is not widened", (await scrollW(m.p)) <= 390, String(await scrollW(m.p)));
  await m.p.locator(`.cal-day-col[data-day="${today}"] .frame-band`).first().scrollIntoViewIfNeeded();
  await m.p.screenshot({ path: `${SP}/tb1095-week-phone.png` });
  await m.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
