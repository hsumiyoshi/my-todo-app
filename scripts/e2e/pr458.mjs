import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// #458: 先に下調べを頼む。AI 画面の予定日待ちの行とタスクの詳細から頼み、下調べは AI 担当・予定日なしの子タスクとしてすぐ AI に届く。
// 元のタスクは自分の担当に移り、予定日は残る。下調べの報告は元のタスクの詳細に出る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const login = await fetch(B + "/api/login", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ password: PASSWORD }),
});
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => {
  const r = await fetch(B + p, {
    method: m,
    headers: { Cookie: COOKIE, "content-type": "application/json" },
    body: b ? JSON.stringify(b) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const AI = "claude-code:app-dev";
const aiTask = (
  await req("POST", "/api/tasks", {
    title: "PR458 旅程を決める",
    status: "todo",
    assigneeType: "ai",
    assigneeId: AI,
    scheduledDate: day(6),
  })
).json.task;
const mine = (await req("POST", "/api/tasks", { title: "PR458 見積りを出す", status: "todo", scheduledDate: day(4) })).json.task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];

// AI 画面: 予定日待ちの行から頼む
const desk = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await desk.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await desk.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/ai`);
await p.waitForTimeout(1500);
const tab = p.locator('[role="tab"]', { hasText: "開発AI" });
if (await tab.count()) await tab.first().click();
const later = p.locator("button.ai-section-toggle", { hasText: "予定日待ち" }).first();
await later.waitFor({ timeout: 10_000 });
if ((await later.getAttribute("aria-expanded")) !== "true") await later.click();
const row = p.locator(`#ai-thread-${aiTask.id}`);
await row.waitFor({ timeout: 10_000 });
check("the waiting row offers prep", (await row.getByRole("button", { name: "先に下調べを頼む" }).count()) === 1);
await row.getByRole("button", { name: "先に下調べを頼む" }).click();
// 頼む AI を選べる。最初はこの列の AI
const pick = row.getByLabel("下調べを頼む AI");
check("the AI picker starts on this column's AI", (await pick.inputValue()) === AI, await pick.inputValue());
await pick.selectOption("claude-code:private");
await row.getByRole("button", { name: "AI に頼む" }).click();
await p.locator(".app-toast", { hasText: "として" }).waitFor({ timeout: 10_000 });
const parent = (await req("GET", `/api/tasks/${aiTask.id}`)).json;
check(
  "the original task moves to me and keeps its date",
  parent.task.assigneeType === "human" && parent.task.scheduledDate === day(6),
  JSON.stringify(parent.task),
);
check("one prep task was made", parent.prep.length === 1, JSON.stringify(parent.prep));
const child = (await req("GET", `/api/tasks/${parent.prep[0].id}`)).json.task;
check(
  "the prep task goes to the chosen AI now, due on my work day",
  child.assigneeType === "ai" &&
    child.assigneeId === "claude-code:private" &&
    child.scheduledDate === null &&
    child.dueDate === day(6) &&
    child.tags.includes("下調べ"),
  JSON.stringify(child),
);
await p.reload();
await p.waitForTimeout(1500);
if (await tab.count()) await tab.first().click();
const priv = p.locator('[role="tab"]', { hasText: "プライベートAI" });
if (await priv.count()) await priv.first().click();
await p.locator(`#ai-thread-${child.id}`).waitFor({ timeout: 10_000 });
check("the prep task shows in the AI's turn", (await p.locator(`#ai-thread-${child.id}`).count()) === 1);
await p.screenshot({ path: `${SP}/pr458-ai.png` });

// AI が報告で閉じると、元のタスクの詳細に報告が出る
const mcp = new Client({ name: "pr458", version: "1" });
await mcp.connect(
  new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:private" } },
  }),
);
await mcp.callTool({ name: "claim_task", arguments: { task_id: child.id } });
await mcp.callTool({ name: "update_task", arguments: { id: child.id, status: "doing" } });
await mcp.callTool({ name: "complete_task", arguments: { purpose: "画面の流れを試すため", id: child.id, report: "何の話か: テストの報告です。京都は片道2時間15分、金沢は2時間30分。あなたの分は、ありません" } });
await mcp.close();

// タスクの詳細(スマホ): 報告を読み、別のタスクから頼む
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const q = await phone.newPage();
q.on("pageerror", (e) => errors.push(String(e)));
await q.goto(`${B}/tasks/${aiTask.id}`);
const prep = q.locator(".prep");
await prep.waitFor({ timeout: 10_000 });
check("the original task shows the prep report", (await prep.locator(".prep-report").textContent()).includes("京都は片道2時間15分"));
check("the report starts without the report header", !(await prep.locator(".prep-report").textContent()).startsWith("✅"));
// 報告は作業中のまま待つ(#459)。完了にするまで、同じ下調べを重ねて頼まない
check("a reported prep waits for my choice", (await prep.locator(".prep-state").first().textContent()) === "報告待ち");
check("a reported prep is not asked again", (await prep.getByRole("button", { name: "先に下調べを頼む" }).count()) === 0);
await req("POST", `/api/review/${child.id}`, { action: "approve" });
await q.reload();
await prep.waitFor({ timeout: 10_000 });
check("a closed prep can be asked again", (await prep.getByRole("button", { name: "先に下調べを頼む" }).count()) === 1);

await q.goto(`${B}/tasks/${mine.id}`);
const ask = q.locator(".prep");
await ask.waitFor({ timeout: 10_000 });
await ask.getByRole("button", { name: "先に下調べを頼む" }).click();
check(
  "the form explains that the date stays mine",
  (await ask.locator(".prep-hint").textContent()).includes("予定日は自分の作業日として残ります"),
);
check("on my own task the picker starts on any AI", (await ask.getByLabel("下調べを頼む AI").inputValue()) === "");
await ask.getByLabel("下調べを頼む AI").selectOption(AI);
await ask.getByLabel("下調べで頼みたいこと").fill("相場を3社分");
await ask.getByRole("button", { name: "AI に頼む" }).click();
await q.locator(".app-toast", { hasText: "として" }).waitFor({ timeout: 10_000 });
await ask.locator(".prep-item").first().waitFor({ timeout: 10_000 });
check("the detail shows the prep in progress", (await ask.locator(".prep-state").first().textContent()) === "AIが下調べ中");
check("no second ask while one is open", (await ask.getByRole("button", { name: "先に下調べを頼む" }).count()) === 0);
const minePrep = (await req("GET", `/api/tasks/${mine.id}`)).json;
const mineChild = (await req("GET", `/api/tasks/${minePrep.prep[0].id}`)).json.task;
check(
  "my note reaches the chosen AI",
  mineChild.description.includes("頼みたいこと: 相場を3社分") && mineChild.assigneeId === AI,
  JSON.stringify(mineChild),
);
check("my task stays mine", minePrep.task.assigneeType === "human" && minePrep.task.scheduledDate === day(4));
// #790: 日付の無いタスクにも、過ぎたタスクにも頼める(前は予定日か締切が先の物だけに出した)
const noDate = (await req("POST", "/api/tasks", { title: "PR458 日付なし", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await q.goto(`${B}/tasks/${noDate.id}`);
const ndPrep = q.locator(".prep");
await ndPrep.waitFor({ timeout: 10_000 });
check("a task with no date offers prep (#790)", (await ndPrep.getByRole("button", { name: "先に下調べを頼む" }).count()) === 1);
await ndPrep.getByRole("button", { name: "先に下調べを頼む" }).click();
const ndHint = (await ndPrep.locator(".prep-hint").textContent()) ?? "";
check("with no date the form does not talk about a work date", !ndHint.includes("予定日は自分の作業日") && ndHint.includes("このタスクは自分の担当に移します"), ndHint);
await ndPrep.getByRole("button", { name: "AI に頼む" }).click();
await ndPrep.locator(".prep-item").first().waitFor({ timeout: 10_000 });
const ndView = (await req("GET", `/api/tasks/${noDate.id}`)).json;
const ndChild = (await req("GET", `/api/tasks/${ndView.prep[0].id}`)).json.task;
check("the prep for a dateless task has no deadline", ndChild.dueDate === null && ndChild.scheduledDate === null, JSON.stringify({ due: ndChild.dueDate }));
check("the dateless task moves to me", ndView.task.assigneeType === "human");
const pastDue = (await req("POST", "/api/tasks", { title: "PR458 過ぎた予定", status: "todo", scheduledDate: day(-2) })).json.task;
await q.goto(`${B}/tasks/${pastDue.id}`);
await q.locator(".prep").waitFor({ timeout: 10_000 });
check("a task with a past date offers prep (#790)", (await q.locator(".prep").getByRole("button", { name: "先に下調べを頼む" }).count()) === 1);
const doneTask = (await req("POST", "/api/tasks", { title: "PR458 済んだ物", status: "done" })).json.task;
await q.goto(`${B}/tasks/${doneTask.id}`);
await q.locator(".subtasks").waitFor({ timeout: 10_000 });
check("a finished task does not offer prep", (await q.locator(".prep").count()) === 0);
await q.goto(`${B}/tasks/${mine.id}`);
await q.locator(".prep").waitFor({ timeout: 10_000 });
const w = await q.evaluate(() => document.documentElement.scrollWidth);
check("no horizontal overflow on a phone", w <= 390, String(w));
await q.screenshot({ path: `${SP}/pr458-detail.png`, fullPage: true });
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
