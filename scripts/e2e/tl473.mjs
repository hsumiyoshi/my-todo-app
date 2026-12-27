import { chromium } from "playwright-core";
// #473 の続き: 繰り返しの先の回(まだ作られていない回)を、タイムラインの日・週・月に点線で出す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const api = async (method, path, data) =>
  (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const timed = (await api("POST", "/api/tasks", {
  title: "TL473 毎週の会議",
  status: "todo",
  assigneeType: "human",
  recur: "week",
  scheduledDate: today,
  timeBlockStart: `${today}T10:00:00`,
  timeBlockEnd: `${today}T11:00:00`,
})).task;
await api("POST", "/api/tasks", { title: "TL473 毎週の時刻なし", status: "todo", assigneeType: "human", recur: "week", scheduledDate: today });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

// API: 週の範囲に、来週の回が入る
const next = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
const res = await api("GET", `/api/tasks?view=calendar&from=${next}&to=${next}`);
const mine = (res.projected ?? []).find((x) => x.task.id === timed.id);
check("the calendar API adds next week's occurrence", JSON.stringify(mine?.dates) === JSON.stringify([next]), JSON.stringify(mine?.dates));

// 週: 今週は本物だけ、来週は点線の先の回が出る
await p.goto(`${B}/timeline?mode=week`);
await p.locator(".cal-block", { hasText: "TL473 毎週の会議" }).first().waitFor({ timeout: 10_000 });
check("this week shows the real block only", (await p.locator(".cal-block.projected", { hasText: "TL473 毎週の会議" }).count()) === 0);
await p.getByRole("button", { name: "次の週" }).click();
const ghost = p.locator(".cal-block.projected", { hasText: "TL473 毎週の会議" });
await ghost.waitFor({ timeout: 10_000 }).catch(() => {});
check("next week shows the coming meeting as a dashed block", (await ghost.count()) === 1);
check("the coming all-day occurrence shows as a dashed chip", (await p.locator(".cal-chip.projected", { hasText: "TL473 毎週の時刻なし" }).count()) === 1);
check("a coming occurrence cannot be dragged", (await ghost.getAttribute("draggable")) === null);
await p.screenshot({ path: `${SP}/tl473-week.png` });
await ghost.click();
await p.locator(".modal-panel").waitFor({ timeout: 10_000 });
const values = await p.locator(".modal-panel input, .modal-panel textarea").evaluateAll((els) => els.map((e) => e.value));
check("clicking it opens the open occurrence (the real task)", values.includes("TL473 毎週の会議") && (await p.url()).includes("/timeline"), JSON.stringify(values.slice(0, 3)));
await p.locator(".modal-close").click();

// 日: 7日後の画面に、点線の枠と終日の札が出る
await p.goto(`${B}/timeline`);
await p.locator(".time-block", { hasText: "TL473 毎週の会議" }).first().waitFor({ timeout: 10_000 });
for (let i = 0; i < 7; i++) await p.getByRole("button", { name: "次の日" }).click();
const dayGhost = p.locator(".time-block.projected", { hasText: "TL473 毎週の会議" });
await dayGhost.waitFor({ timeout: 10_000 }).catch(() => {});
check("the day a week later shows the dashed block", (await dayGhost.count()) === 1);
check("and the dashed all-day chip", (await p.locator(".timeline-allday .cal-chip.projected", { hasText: "TL473 毎週の時刻なし" }).count()) === 1);
check("coming occurrences are not offered as candidates to place", (await p.locator(".tray-card", { hasText: "TL473 毎週の会議" }).count()) <= 1);
await p.screenshot({ path: `${SP}/tl473-day.png` });

// 月: 先の週に点線の札が並ぶ
await p.goto(`${B}/timeline?mode=month`);
await p.locator(".cal-chip", { hasText: "TL473 毎週の会議" }).first().waitFor({ timeout: 10_000 });
const inMonth = p.locator(".cal-chip.projected", { hasText: "TL473 毎週の会議" });
let monthGhosts = await inMonth.count();
if (monthGhosts < 2) {
  // 月末は、先の週が今月の画面に残らない。次の月も見る
  await p.getByRole("button", { name: "次の月" }).click();
  await inMonth.nth(1).waitFor({ timeout: 10_000 }).catch(() => {});
  monthGhosts = await inMonth.count();
}
check("the month shows the coming weeks as dashed chips", monthGhosts >= 2, String(monthGhosts));
await p.screenshot({ path: `${SP}/tl473-month.png` });
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
