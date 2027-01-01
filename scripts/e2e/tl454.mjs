import { chromium } from "playwright-core";
// #454: 終日の欄を「予定」の行と「締切」の行に分け、札に相手の日付を添える。週の画面では、マウスを載せた札と同じ件に印を付ける。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
// 札を置いた日(seen)と違う年の日付には、画面が年を付ける(年末に来年の日付で、年始に去年の日付で落ちた)
const md = (d, seen = day(0)) => `${d.slice(0, 4) === seen.slice(0, 4) ? "" : `${d.slice(0, 4)}/`}${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const today = day(0);
// 週の画面で、予定日と締切が同じ週に入るよう、今日の週(日曜始まり)の中で日を選ぶ
const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
const inWeek = (n) => day(n - dow);
// 今日は避ける(日の画面の行に混ざる)
const [wPlan, wDue] = dow <= 3 ? [day(1), day(3)] : [inWeek(1), inWeek(3)];

const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const api = async (method, path, data) =>
  (
    await phone.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })
  ).json();
const add = async (o) => (await api("POST", "/api/tasks", { status: "todo", assigneeType: "human", ...o })).task;
await add({ title: "TL454 予定だけ", scheduledDate: today });
await add({ title: "TL454 予定と後の締切", scheduledDate: today, dueDate: day(3) });
await add({ title: "TL454 予定と同じ日の締切", scheduledDate: today, dueDate: today });
await add({ title: "TL454 締切は今日・予定は前", dueDate: today, scheduledDate: day(-2) });
await add({ title: "TL454 締切は今日・予定は後", dueDate: today, scheduledDate: day(2) });
await add({ title: "TL454 締切だけ", dueDate: today });
await add({ title: "TL454 週の対", scheduledDate: wPlan, dueDate: wDue });

const errors = [];
const p = await phone.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/timeline?mode=day`);
const box = p.getByRole("group", { name: "この日の時刻なしの予定" });
const sched = box.getByRole("group", { name: "この日が予定日の物" });
const due = box.getByRole("group", { name: "この日が締切の物" });
await sched.locator(".cal-chip", { hasText: "TL454" }).first().waitFor({ timeout: 10_000 });
const texts = async (row) => (await row.locator(".cal-chip").allTextContents()).filter((t) => t.includes("TL454"));
const s = await texts(sched);
const d = await texts(due);
check(
  "the 予定 row holds the day's scheduled tasks",
  ["予定だけ", "予定と後の締切", "予定と同じ日の締切"].every((x) => s.some((t) => t.includes(x))) && s.length === 3,
  JSON.stringify(s),
);
check(
  "the 締切 row holds tasks due today and planned elsewhere",
  ["締切は今日・予定は前", "締切は今日・予定は後", "締切だけ"].every((x) => d.some((t) => t.includes(x))) && d.length === 3,
  JSON.stringify(d),
);
check("rows read 予定 then 締切", (await box.locator(".timeline-allday-label").allTextContents()).join(",") === "予定,締切");
const pairOf = async (row, title) => {
  const el = row.locator(".cal-chip", { hasText: title }).locator(".cal-chip-pair");
  return (await el.count())
    ? { text: await el.textContent(), late: (await el.getAttribute("class")).includes("late"), shown: await el.isVisible() }
    : null;
};
const p1 = await pairOf(sched, "予定と後の締切");
check("a scheduled chip shows its deadline", p1?.text === `締切 ${md(day(3))}` && !p1.late && p1.shown, JSON.stringify(p1));
check("a deadline on the same day reads 当日", (await pairOf(sched, "予定と同じ日の締切"))?.text === "締切 当日");
check("a chip with no deadline adds nothing", (await pairOf(sched, "予定だけ")) === null);
const p2 = await pairOf(due, "締切は今日・予定は前");
check("a deadline chip shows its plan day", p2?.text === `予定 ${md(day(-2))}` && !p2.late, JSON.stringify(p2));
const p3 = await pairOf(due, "締切は今日・予定は後");
check("a plan after the deadline is marked late", p3?.text === `予定 ${md(day(2))}` && p3.late, JSON.stringify(p3));
check("the chip itself no longer says 締切 (the row label does)", (await due.locator(".cal-chip-due").count()) === 0);
const m = await p.evaluate(() => ({
  overflow: document.documentElement.scrollHeight - window.innerHeight,
  width: document.documentElement.scrollWidth,
}));
check("the page itself does not scroll with two rows", m.overflow <= 1, JSON.stringify(m));
check("no horizontal overflow on a phone", m.width <= 390, JSON.stringify(m));
await p.screenshot({ path: `${SP}/tl454-day.png` });

// 週の画面(スマホ): 2行に分かれ、狭い札には相手の日付を出さない
await p.goto(`${B}/timeline?mode=week`);
await p.locator(".cal-allday .cal-chip", { hasText: "TL454" }).first().waitFor({ timeout: 10_000 });
check(
  "the week shows a 予定 row and a 締切 row",
  (await p.locator(".cal-allday .cal-allday-label").allTextContents()).join(",") === "予定,締切",
);
const wk = p.getByRole("group", { name: "この日が締切の物" }).locator(".cal-chip", { hasText: "TL454 週の対" });
check("the week puts the pair's deadline in the 締切 row", (await wk.count()) === 1);
check("narrow week chips hide the counterpart date", !(await wk.locator(".cal-chip-pair").isVisible()));
const wm = await p.evaluate(() => document.documentElement.scrollWidth);
check("no horizontal overflow in the week on a phone", wm <= 390, String(wm));
await p.screenshot({ path: `${SP}/tl454-week-phone.png` });

// 週の画面(パソコン): 相手の日付を出し、マウスを載せた札と同じ件のもう一方の札に印を付ける
const desk = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await desk.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const q = await desk.newPage();
q.on("pageerror", (e) => errors.push(String(e)));
await q.goto(`${B}/timeline?mode=week`);
const plan = q.getByRole("group", { name: "この日が予定日の物" }).locator(".cal-chip", { hasText: "TL454 週の対" });
const dl = q.getByRole("group", { name: "この日が締切の物" }).locator(".cal-chip", { hasText: "TL454 週の対" });
await plan.waitFor({ timeout: 10_000 });
check(
  "the desktop week shows the counterpart date",
  (await plan.locator(".cal-chip-pair").textContent()) === `締切 ${md(wDue, wPlan)}` && (await plan.locator(".cal-chip-pair").isVisible()),
);
await plan.hover();
await q.waitForTimeout(100);
check(
  "hovering a chip marks the same task in the other row",
  (await dl.getAttribute("class")).includes("paired") && (await plan.getAttribute("class")).includes("paired"),
);
const other = q.getByRole("group", { name: "この日が予定日の物" }).locator(".cal-chip", { hasText: "TL454 予定だけ" });
check("other tasks are not marked", !(await other.getAttribute("class")).includes("paired"));
await q.screenshot({ path: `${SP}/tl454-week-desk.png` });
await q.mouse.move(5, 5);
await q.waitForTimeout(100);
check("moving away clears the mark", !(await dl.getAttribute("class")).includes("paired"));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
