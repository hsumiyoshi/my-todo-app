import { chromium } from "playwright-core";
// #493: ライフプランの年表。家族を足すと年齢・学年・節目が並び、節目からタスクを起こせる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const api = async (path) => (await ctx.request.get(`${B}${path}`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/lifeplan`);
await p.getByText("まず本人を足してください").waitFor({ timeout: 10_000 });

// 本人を足す(最初は続柄が「本人」)
const form = p.locator(".lp-add");
await form.getByLabel("呼び名").fill("テスト本人");
await form.getByLabel("生年月").fill("1990-06");
await form.getByLabel("性別").selectOption("m");
await form.getByRole("button", { name: "足す" }).click();
await p.locator(".lp-person", { hasText: "テスト本人" }).waitFor();
check("the first person defaults to 本人", (await p.locator(".lp-person .lp-tag").first().textContent()) === "本人");
check("the person shows life expectancy from the life table", ((await p.locator(".lp-person", { hasText: "テスト本人" }).textContent()) ?? "").includes("平均余命"));
check("the person shows the births of the birth year", ((await p.locator(".lp-person", { hasText: "テスト本人" }).textContent()) ?? "").includes("生まれた年の出生数 122.2万人"));

// 早生まれの子を足す(2021年2月生まれは2027年4月に小学校)
await p.getByText("家族を足す").click();
await form.getByLabel("呼び名").fill("テスト子");
await form.getByLabel("続柄").selectOption("子");
await form.getByLabel("生年月").fill("2021-02");
await form.getByRole("button", { name: "足す" }).click();
await p.locator(".lp-person", { hasText: "テスト子" }).waitFor();
const y2027 = p.locator("#y2027");
check("the year row shows age and school grade", ((await y2027.textContent()) ?? "").includes("テスト子 6歳・小1"), (await y2027.textContent()) ?? "");
check("the year row shows the milestone", ((await y2027.locator(".lp-marks").textContent()) ?? "").includes("テスト子: 小学校入学"));
check("this year is marked", (await p.locator(".lp-year.is-now .lp-now").count()) === 1);

// 節目からタスクを起こす(1年以内なので Inbox)
await y2027.getByRole("button", { name: "タスクにする" }).click();
check("the task draft is prefilled", (await p.getByLabel("起こすタスクの題名").inputValue()) === "テスト子の小学校入学(2027年)" && (await p.getByLabel("起こすタスクの締切").inputValue()) === "2027-04-01");
await y2027.getByRole("button", { name: "起こす" }).click();
const link = y2027.getByRole("link", { name: /を起こした/ });
await link.waitFor();
const taskId = (await link.getAttribute("href")).split("/").pop();
const got = await api(`/api/tasks/${taskId}`);
const task = got.task ?? {};
if (!got.task) console.log("task response", taskId, JSON.stringify(got).slice(0, 200));
check("the task is created with the milestone as due date", task.title === "テスト子の小学校入学(2027年)" && task.dueDate === "2027-04-01" && task.status === "inbox", JSON.stringify({ t: task.title, d: task.dueDate, s: task.status }));

// 先の節目は Backlog に置き、1年前に浮上させる
const y2050 = p.locator("#y2050");
await y2050.getByRole("button", { name: "タスクにする" }).click();
check("a far milestone goes to Backlog and surfaces a year before", ((await y2050.locator(".lp-task-draft").textContent()) ?? "").includes("2049-06-01 に浮上"));
await y2050.getByRole("button", { name: "やめる" }).click();

// 過ぎた節目からは起こさない(過ぎた10年は畳んであるので、開いてから確かめる)
const past = p.locator(".lp-decade", { has: p.locator("summary", { hasText: "20代(2010〜2019)" }) });
check("past decades are folded", (await past.getAttribute("open")) === null);
await past.locator("summary").click();
await p.locator("#y2010 .lp-marks").waitFor();
check("past milestones have no task button", ((await p.locator("#y2010 .lp-marks").textContent()) ?? "").includes("テスト本人: 成人") && (await p.locator("#y2010").getByRole("button", { name: "タスクにする" }).count()) === 0);

// 10年ごとのメモ(離れると残る)
const note = p.getByLabel("30代(2020〜2029)のメモ");
await note.fill("家を探す");
await note.blur();
await p.waitForTimeout(800);
// 人間の画面と同じく、ページの中から読む
const lp = await p.evaluate(async () => (await fetch("/api/lifeplan")).json());
check("the decade note is saved", lp.notes?.["30"] === "家を探す", JSON.stringify(lp).slice(0, 200));
await p.screenshot({ path: `${SP}/lp493.png`, fullPage: false });

// AIの鍵では読めない
const ai = await ctx.request.get(`${B}/api/lifeplan`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } });
check("AI keys cannot read the family", ai.status() === 403, String(ai.status()));
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
