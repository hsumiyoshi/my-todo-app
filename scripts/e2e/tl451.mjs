import { chromium } from "playwright-core";
// #451: タイムラインの日の画面に、時刻の無い予定(予定日・締切)を格子の上の「終日」の行で出す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const api = async (method, path, data) =>
  (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
const add = async (o) => (await api("POST", "/api/tasks", { status: "todo", assigneeType: "human", ...o })).task;
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const today = day(0);
await add({ title: "TL451 時刻なしの予定", scheduledDate: today });
await add({ title: "TL451 締切だけ今日", dueDate: today, scheduledDate: day(1) });
await add({ title: "TL451 時刻のある予定", scheduledDate: today, timeBlockStart: `${today}T10:00:00`, timeBlockEnd: `${today}T11:00:00` });
const done = await add({ title: "TL451 済んだ予定", scheduledDate: today });

const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/timeline?mode=day`);
// 人間として完了にする(AI の完了は報告になり、済んだ物にならない)
const patched = await p.evaluate(
  async (id) => (await fetch(`/api/tasks/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "done" }) })).status,
  done.id
);
check("the finished task is marked done by the human", patched === 200, String(patched));
await p.reload();
const row = p.getByRole("group", { name: "この日の時刻なしの予定" });
await row.locator(".cal-chip", { hasText: "TL451" }).first().waitFor({ timeout: 10_000 });
const chips = (await row.locator(".cal-chip").allTextContents()).filter((t) => t.includes("TL451"));
check("the all-day row shows the day's tasks without a time", chips.some((t) => t.includes("時刻なしの予定")), JSON.stringify(chips));
// 締切の札は「締切」の行に出す(#454。札の「締切」の文字は、行の見出しに替えた)
check(
  "a task due today but scheduled another day shows in the 締切 row even on a phone",
  await row.getByRole("group", { name: "この日が締切の物" }).locator(".cal-chip", { hasText: "締切だけ今日" }).isVisible(),
  JSON.stringify(chips)
);
check("a task with a time today stays in the hours, not the all-day row", !chips.some((t) => t.includes("時刻のある予定")) && (await p.locator(".time-block", { hasText: "TL451 時刻のある予定" }).count()) === 1);
check("finished tasks are not listed", !chips.some((t) => t.includes("済んだ予定")));
await p.screenshot({ path: `${SP}/tl451-day.png` });

// 押すと、そのタスクを開く
await row.locator(".cal-chip", { hasText: "TL451 時刻なしの予定" }).click();
await p.locator(".modal-panel").waitFor({ timeout: 10_000 });
const values = await p.locator(".modal-panel input, .modal-panel textarea").evaluateAll((els) => els.map((e) => e.value));
check("tapping a chip opens the task", values.includes("TL451 時刻なしの予定"), JSON.stringify(values.slice(0, 3)));
await p.locator(".modal-close").click();

// 時刻の枠は画面の残りに合わせたまま(#370)。終日の行が増えても、画面そのものは動かない
await p.waitForTimeout(500);
const m = await p.evaluate(() => ({ overflow: document.documentElement.scrollHeight - window.innerHeight, width: document.documentElement.scrollWidth }));
check("the page itself does not scroll with the all-day row", m.overflow <= 1, JSON.stringify(m));
check("no horizontal overflow", m.width <= 390, JSON.stringify(m));

// 週の画面の終日の行も、同じ決まりで選ぶ(lib/datedItems.ts)
await p.goto(`${B}/timeline?mode=week`);
await p.locator(".cal-allday .cal-chip", { hasText: "TL451" }).first().waitFor({ timeout: 10_000 });
const week = await p.locator(".cal-allday .cal-chip").evaluateAll((els) => els.filter((e) => e.textContent.includes("TL451")).map((e) => e.className.includes("cal-kind-due") + ":" + e.textContent));
// 「締切だけ今日」は予定日(明日)にも出るので、締切の札があるかだけを見る
check(
  "the week's all-day row picks the same tasks",
  week.some((w) => w.startsWith("false:") && w.includes("時刻なしの予定")) &&
    week.some((w) => w.startsWith("true:") && w.includes("締切だけ今日")) &&
    !week.some((w) => w.includes("時刻のある予定")),
  JSON.stringify(week)
);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
