import { chromium } from "playwright-core";
// #946: 今日の3つの「替える」「候補から足す」に、ほかのタスク(理由の付かない、済んでいないタスク)を状況の札つきで出す。
// 人間は「今日の三つの変える候補が少ない、他にもタスク登録されてると思うんだけど」と書いた。
// 前は理由の付く物の9件までしか出さず、日付の無い Todo は、どこにも出なかった。
// 差し戻しで「先の予定・Backlog・AIの担当・AIの報告待ち・Inbox も出し、状況がわかるように」と書いた。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const jst = (offsetDays, hh) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  return { date: d, at: new Date(`${d}T${String(hh).padStart(2, "0")}:00:00+09:00`) };
};
const TODAY = jst(0, 8);
const LATER = jst(7, 8);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const add = async (title, extra = {}) => (await human("POST", "/api/tasks", { title, status: "todo", ...extra })).json.task;

const due = await add("TT946 締切の物", { dueDate: "2020-01-01" });
const a = await add("TT946 日付の無い A");
await new Promise((r) => setTimeout(r, 20));
const b = await add("TT946 日付の無い B");
const someday = await add("TT946 いつか", { status: "backlog" });
const later = await add("TT946 来週から", { scheduledDate: LATER.date });
const inbox = await add("TT946 未整理", { status: "inbox" });
const aiTask = await add("TT946 AIの担当", { assigneeType: "ai" });
const aiDoing = await add("TT946 AIが作業中", { assigneeType: "ai", status: "doing" });
const waiting = await add("TT946 返事待ち", { waitingFor: "役所" });
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

await ctx.clock.setFixedTime(TODAY.at);
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/`);
const card = p.locator(".today-three");
await card.waitFor({ timeout: 10_000 });
const titles = async () => (await card.locator(".three-list .three-title").allTextContents()).map((t) => t.trim());
check("morning: the oldest deadline comes first", (await titles())[0] === due.title, JSON.stringify(await titles()));
// 見本のデータ(run.sh の seed)のタスクも入るので、期待する並びはアプリの答えから読む
const overview = (await human("GET", `/api/three?date=${TODAY.date}`)).json;
const restIds = overview.suggestion.rest.map((x) => x.taskId);
check("api: the plain Todo are in the other-task list", restIds.includes(a.id) && restIds.includes(b.id), JSON.stringify(overview.suggestion.rest.map((x) => x.title)));
check("api: newest first, like the task list", restIds.indexOf(b.id) < restIds.indexOf(a.id));
check("api: the plain Todo are not in the morning three", !overview.suggestion.picks.some((x) => x.taskId === a.id || x.taskId === b.id));
const reasonOf = (id) => overview.suggestion.rest.find((x) => x.taskId === id)?.reason;
check("api: each other task carries its state", reasonOf(a.id) === "Todo" && reasonOf(later.id) === `予定 ${md(LATER.date)} から` && reasonOf(someday.id) === "Backlog" && reasonOf(inbox.id) === "Inbox" && reasonOf(aiTask.id) === "AIの担当", JSON.stringify([a, later, someday, inbox, aiTask].map((t) => reasonOf(t.id))));
check("api: waiting-on-others is not listed", reasonOf(waiting.id) === undefined);
check("api: AI work in progress is labelled", reasonOf(aiDoing.id) === "AIが作業中", reasonOf(aiDoing.id));
const pos = (t) => restIds.indexOf(t.id);
check(
  "api: order is in-progress → Todo → AI → scheduled → Backlog → Inbox",
  pos(aiDoing) < pos(a) && pos(a) < pos(aiTask) && pos(aiTask) < pos(later) && pos(later) < pos(someday) && pos(someday) < pos(inbox),
  JSON.stringify([aiDoing, a, aiTask, later, someday, inbox].map(pos))
);

// 1. 候補から足す: 2つを外して、ほかのタスクから A を足す
const rows = card.locator(".three-list .three-row");
while ((await rows.count()) > 1) await rows.nth(1).getByRole("button", { name: "2番目を外す" }).click();
const addBox = card.locator(".three-add");
await addBox.locator("summary").first().click();
const rest = addBox.locator(".three-rest");
const reasoned = await addBox.locator(":scope > .three-choices").count();
check("add: the group is folded under reasoned candidates, open when there are none", ((await rest.getAttribute("open")) !== null) === (reasoned === 0));
if ((await rest.getAttribute("open")) === null) await rest.locator("summary").click();
check("add: the group says how many", ((await rest.locator("summary").textContent()) ?? "").trim() === `ほかのタスクから選ぶ(${restIds.length}件)`, await rest.locator("summary").textContent());
const choiceA = rest.locator(".three-choice", { hasText: a.title });
check("add: the state chip shows on the list", ((await choiceA.locator(".chip").textContent()) ?? "") === "Todo" && ((await rest.locator(".three-choice", { hasText: someday.title }).locator(".chip").textContent()) ?? "") === "Backlog");
await choiceA.click();
check("add: choosing adds the row", JSON.stringify(await titles()) === JSON.stringify([due.title, a.title]), JSON.stringify(await titles()));

// 2. 替える: 1行目を、ほかのタスクの B と替える
await rows.nth(0).getByRole("button", { name: "替える" }).click();
const swapRest = rows.nth(0).locator(".three-rest");
await swapRest.waitFor({ timeout: 5_000 });
check("swap: the other-task group is under 替える, without the chosen one", ((await swapRest.locator("summary").textContent()) ?? "").includes(`(${restIds.length - 1}件)`), await swapRest.locator("summary").textContent());
if ((await swapRest.getAttribute("open")) === null) await swapRest.locator("summary").click();
await swapRest.locator(".three-choice", { hasText: b.title }).click();
check("swap: the row is replaced by the other Todo", JSON.stringify(await titles()) === JSON.stringify([b.title, a.title]), JSON.stringify(await titles()));

// 3. 外れた締切の物は、理由の付く候補に戻る
await rows.nth(1).getByRole("button", { name: "替える" }).click();
check("swap: the dropped task is back as a reasoned candidate", (await rows.nth(1).locator(":scope > .three-choices .three-choice-title", { hasText: due.title }).count()) === 1);
await rows.nth(1).getByRole("button", { name: "替える" }).click();
await p.screenshot({ path: `${SP}/tt946-morning.png` });

// 4. これでいく: ほかのタスクから選んだ物も、そのまま残る
await card.getByRole("button", { name: "これでいく" }).click();
await card.locator(".three-check").first().waitFor({ timeout: 10_000 });
const plan = (await human("GET", `/api/three?date=${TODAY.date}`)).json.plan;
check("decide: the picks from the other Todo are saved", JSON.stringify(plan.picks.map((x) => x.taskId)) === JSON.stringify([b.id, a.id]), JSON.stringify(plan.picks.map((x) => x.title)));

// 5. スマホの幅: 決め直して、ほかのタスクを開いても横にはみ出さない。長い時は枠の中で送る
await human("PATCH", "/api/three", { date: TODAY.date });
for (let i = 1; i <= 14; i++) await add(`TT946 予備 ${i}`);
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
await phone.clock.setFixedTime(TODAY.at);
await phone.addCookies(await ctx.cookies());
const q = await phone.newPage();
q.on("pageerror", (e) => errors.push(String(e)));
await q.goto(`${B}/`);
const qcard = q.locator(".today-three");
await qcard.locator(".three-row").first().waitFor({ timeout: 10_000 });
await qcard.locator(".three-row").first().getByRole("button", { name: "替える" }).click();
const qrest = qcard.locator(".three-row").first().locator(".three-rest");
await qrest.waitFor({ timeout: 5_000 });
if ((await qrest.getAttribute("open")) === null) await qrest.locator("summary").click();
check("phone: all 14 extra Todo are listed", (await qrest.locator(".three-choice-title", { hasText: "TT946 予備" }).count()) === 14);
const overflow = await q.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("phone: no sideways scroll with the group open", overflow <= 0, String(overflow));
check("phone: the long list scrolls inside its box", (await qrest.locator(".three-choices").evaluate((el) => getComputedStyle(el).overflowY)) === "auto");
const tap = await qrest.locator("summary").boundingBox();
check("phone: the group's toggle is easy to tap", !!tap && tap.height >= 28, JSON.stringify(tap));
await q.screenshot({ path: `${SP}/tt946-phone.png` });
await phone.close();

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
