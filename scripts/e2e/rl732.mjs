import { chromium } from "playwright-core";
// #732: どの画面にも「今日のタイムライン」を出す。広い画面は右の列(たためる・たたんだ事を覚える)。
// 狭い画面とスマホは本文の上の1行(今と次)で、押すと下から今日のタイムラインが開く。日のタイムラインの画面では出さない。
// 押すとタスクが開く。予定を足すと、画面を開き直さなくても列に出る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];

// 時計を今日の 10:30(日本時間)に止める。今と次の予定が、いつ流しても同じになる
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const NOW = new Date(`${today}T10:30:00+09:00`);
const at = (hhmm) => `${today}T${hhmm}:00`;

async function open(options) {
  const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...options });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const api = async (method, path, data) =>
    (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
  // 済み・Archive は人間しか付けられないので、人間の側(ログインの合鍵)で送る
  const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const human = async (method, path, data) =>
    (await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: JSON.stringify(data) })).json();
  const p = await ctx.newPage();
  await p.clock.setFixedTime(NOW);
  p.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, api, human, p };
}

const { ctx, api, human, p } = await open({ viewport: { width: 1280, height: 900 } });
const add = async (title, extra = {}) => (await api("POST", "/api/tasks", { title, status: "todo", assigneeType: "human", ...extra })).task;
const meet = await add("RL 打ち合わせ", { timeBlockStart: at("10:00"), timeBlockEnd: at("11:00") });
const noon = await add("RL 昼の作業", { timeBlockStart: at("13:00"), timeBlockEnd: at("14:30") });
const hadMorning = await add("RL 済んだ朝の作業", { timeBlockStart: at("08:00"), timeBlockEnd: at("09:00") });
await human("PATCH", `/api/tasks/${hadMorning.id}`, { status: "done" });
await add("RL 今日が締切", { dueDate: today });
await add("RL 今日やる", { scheduledDate: today });
const shelved = await add("RL 片付けた", { timeBlockStart: at("15:00"), timeBlockEnd: at("16:00") });
await human("PATCH", `/api/tasks/${shelved.id}`, { status: "archived" });

// 1. 広い画面: ホームの右に列が出る
await p.goto(`${B}/`);
const rail = p.locator("aside.today-rail");
await rail.locator(".rail-block").first().waitFor({ timeout: 10_000 });
check("wide: the rail is on the home screen", (await rail.count()) === 1);
check("wide: no one-line strip on a wide screen", (await p.locator(".today-strip").count()) === 0);
check("wide: the rail shows today's date", ((await rail.locator(".rail-title").textContent()) ?? "").startsWith("今日 "));
const blockOf = (text) => rail.locator(".rail-block", { hasText: text });
check("wide: today's blocks are shown", (await blockOf("RL 打ち合わせ").count()) === 1 && (await blockOf("RL 昼の作業").count()) === 1);
check("wide: an archived block is not shown", (await blockOf("RL 片付けた").count()) === 0);
check("wide: a done block is struck", ((await blockOf("RL 済んだ朝の作業").getAttribute("class")) ?? "").includes("done"));
check("wide: the running block is marked live", ((await blockOf("RL 打ち合わせ").getAttribute("class")) ?? "").includes("live"));
check("wide: the next block is not live", !((await blockOf("RL 昼の作業").getAttribute("class")) ?? "").includes("live"));
const chips = rail.locator(".rail-chip");
// 題名に「締切」が入っていても当たらないように、札の頭の印だけを読む
const kindOf = async (title) => (await chips.filter({ hasText: title }).locator(".rail-chip-kind").allTextContents()).join(",");
check("wide: date-only tasks are chips (締切 and 予定)", (await kindOf("RL 今日が締切")) === "締切" && (await kindOf("RL 今日やる")) === "予定", `${await kindOf("RL 今日が締切")} / ${await kindOf("RL 今日やる")}`);
check("wide: the now line is drawn", (await rail.locator(".rail-now").count()) === 1);
// 10:30 の線は、10:00〜11:00 の枠の上下の間にある
const nowBox = await rail.locator(".rail-now").boundingBox();
const meetBox = await blockOf("RL 打ち合わせ").boundingBox();
check("wide: the now line sits inside the running block", !!nowBox && !!meetBox && nowBox.y > meetBox.y && nowBox.y < meetBox.y + meetBox.height, JSON.stringify([nowBox?.y, meetBox?.y, meetBox?.height]));
// 今の1時間前から見える位置に送ってある(9:30 より前の 0〜8時は上に隠れる)
const scrolled = await rail.locator(".rail-scroll").evaluate((el) => el.scrollTop);
check("wide: the rail is scrolled near now", scrolled > 300, String(scrolled));
await p.screenshot({ path: `${SP}/rl732-wide.png` });

// 2. 押すとタスクが開く
await blockOf("RL 打ち合わせ").click();
const meetHead = p.locator(".modal-head .task-id", { hasText: `#${meet.seq}` });
await meetHead.waitFor({ timeout: 10_000 }).catch(() => {});
check("wide: clicking a block opens the task", (await meetHead.count()) === 1);
await p.locator(".modal-close").first().click();
await meetHead.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});

// 3. ほかの画面でも出る。日のタイムラインでは出さない
await p.goto(`${B}/ai`);
await rail.waitFor({ timeout: 10_000 });
check("wide: the rail is on the AI screen", (await rail.count()) === 1);
await p.goto(`${B}/timeline?mode=day`);
await p.locator(".time-block").first().waitFor({ timeout: 10_000 });
check("wide: no rail on the timeline screen", (await p.locator("aside.today-rail").count()) === 0 && (await p.locator(".today-strip").count()) === 0);

// 4. 予定を足すと、開き直さなくても列に出る(1分ごとの読み直しを待たず、足した時の合図で読む)
await p.goto(`${B}/`);
await blockOf("RL 打ち合わせ").waitFor({ timeout: 10_000 });
await add("RL あとから足した", { timeBlockStart: at("16:00"), timeBlockEnd: at("17:00") });
await p.evaluate(() => window.dispatchEvent(new CustomEvent("todo:refresh")));
await blockOf("RL あとから足した").waitFor({ timeout: 10_000 }).catch(() => {});
check("wide: a new block appears after a refresh signal", (await blockOf("RL あとから足した").count()) === 1);

// 5. たたむと細い札になり、開き直しても覚えている
await rail.getByRole("button", { name: "今日のタイムラインをたたむ" }).click();
check("wide: folding leaves a thin tab", (await p.locator("aside.today-rail.closed").count()) === 1 && (await p.locator(".rail-block").count()) === 0);
await p.reload();
await p.locator("aside.today-rail").waitFor({ timeout: 10_000 });
check("wide: folding is remembered", (await p.locator("aside.today-rail.closed").count()) === 1);
await p.getByRole("button", { name: "今日のタイムラインを開く" }).click();
await blockOf("RL 打ち合わせ").waitFor({ timeout: 10_000 });
check("wide: the tab opens the rail again", (await p.locator("aside.today-rail.closed").count()) === 0);

// 6. 狭いPC(1180px より狭い): 列は出さず、本文の上の1行を出す
await p.setViewportSize({ width: 1000, height: 800 });
await p.locator(".today-strip").waitFor({ timeout: 10_000 });
check("narrow: no rail below 1180px", (await p.locator("aside.today-rail").count()) === 0);
await ctx.close();

// 7. スマホ: 1行に今と次。押すと下から開き、押すとタスクが開く
const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await phone.p.goto(`${B}/`);
const strip = phone.p.locator(".today-strip");
await strip.waitFor({ timeout: 10_000 });
await phone.p.waitForFunction(() => document.querySelector(".today-strip-text")?.textContent?.includes("今 "), null, { timeout: 10_000 }).catch(() => {});
const text = (await strip.locator(".today-strip-text").textContent()) ?? "";
check("phone: the strip shows now", text.includes("今 10:00–11:00 RL 打ち合わせ"), text);
check("phone: the strip shows next", text.includes("次 13:00 RL 昼の作業"), text);
// 種の台帳にも今日の物があるので、数は API から数える(時間枠のある物・済み・Archive は数えない)
const dayTasks = (await phone.api("GET", `/api/tasks?view=calendar&from=${today}&to=${today}`)).tasks ?? [];
const allDay = dayTasks.filter(
  (t) => !t.timeBlockStart?.startsWith(today) && (t.scheduledDate === today || t.dueDate === today) && t.status !== "done" && t.status !== "archived"
).length;
check("phone: the strip counts date-only tasks", ((await strip.locator(".today-strip-n").textContent()) ?? "") === `終日 ${allDay}` && allDay >= 2, `${await strip.locator(".today-strip-n").textContent()} / ${allDay}`);
check("phone: no rail on the phone", (await phone.p.locator("aside.today-rail").count()) === 0);
await phone.p.screenshot({ path: `${SP}/rl732-phone.png` });
await strip.click();
const sheet = phone.p.getByRole("dialog", { name: "今日のタイムライン" });
await sheet.waitFor({ timeout: 10_000 });
check("phone: the sheet shows today's blocks", (await sheet.locator(".rail-block", { hasText: "RL 昼の作業" }).count()) === 1);
await phone.p.screenshot({ path: `${SP}/rl732-sheet.png` });
await sheet.locator(".rail-block", { hasText: "RL 昼の作業" }).click();
await phone.p.waitForFunction(() => !document.querySelector(".today-sheet"), null, { timeout: 10_000 }).catch(() => {});
check("phone: picking a block closes the sheet", (await phone.p.locator(".today-sheet").count()) === 0);
const noonHead = phone.p.locator(".modal-head .task-id", { hasText: `#${noon.seq}` });
await noonHead.waitFor({ timeout: 10_000 }).catch(() => {});
check("phone: picking a block opens the task", (await noonHead.count()) === 1);
await phone.ctx.close();

// 8. 時間の予定が無い日は「ありません」と出す
const empty = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
for (const t of (await empty.api("GET", `/api/tasks?view=calendar&from=${today}&to=${today}`)).tasks ?? []) {
  if (t.timeBlockStart) await empty.human("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
}
await empty.p.goto(`${B}/`);
await empty.p.locator(".today-strip").waitFor({ timeout: 10_000 });
await empty.p.waitForFunction(() => document.querySelector(".today-strip-text")?.textContent !== "今日の予定", null, { timeout: 10_000 }).catch(() => {});
check("phone: an empty day says so", ((await empty.p.locator(".today-strip-text").textContent()) ?? "") === "今日の時間の予定はありません", await empty.p.locator(".today-strip-text").textContent());
await empty.ctx.close();

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
