import { chromium } from "playwright-core";
// #384: 担当の付け替えは、選んだだけでは残さず、確かめてから残す。履歴には誰にしたかを出す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 430, height: 873 }, isMobile: true, hasTouch: true });
const H = { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:private" };
// #352 と同じ形: プライベートAIが、人の担当で起票した
const task = (await (await ctx.request.post(`${B}/api/tasks`, { headers: H, data: { title: "AS384 書留で送る", status: "todo", assigneeType: "human", project: "private" } })).json()).task;
const server = async () => (await (await ctx.request.get(`${B}/api/tasks/${task.id}`, { headers: H })).json());
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/tasks/${task.id}`);
const sel = p.locator("select").filter({ has: p.locator("option[value=human]") }).first();
await sel.waitFor({ timeout: 10_000 });

// 選んだだけでは残さない(スマホの選択の輪を指がかすめても、AIの担当にならない)
await sel.selectOption("ai:claude-code:private");
await p.waitForTimeout(2000);
check("choosing an AI asks first", ((await p.locator(".assignee-confirm").textContent()) ?? "").includes("担当を「プライベートAI」に変えますか(AIへの委任になります)"));
check("nothing is saved before confirming", (await server()).task.assigneeType === "human");
check("the select still shows the current assignee", (await sel.inputValue()) === "human");
await p.getByRole("button", { name: "やめる" }).click();
await p.waitForTimeout(1500);
check("cancel keeps the person as the assignee", (await p.locator(".assignee-confirm").count()) === 0 && (await server()).task.assigneeType === "human");

// 確かめて変えると残り、誰にしたかを知らせる
await sel.selectOption("ai:claude-code:private");
await p.getByRole("button", { name: "変える" }).click();
await p.waitForTimeout(2000);
const after = await server();
check("confirming saves the AI assignee", after.task.assigneeType === "ai" && after.task.assigneeId === "claude-code:private", JSON.stringify([after.task.assigneeType, after.task.assigneeId]));
check("a toast says who it went to", (await p.locator(".app-toast", { hasText: "担当を「プライベートAI」に変えました" }).count()) === 1);
await p.reload();
await p.locator(".activity-item").first().waitFor({ timeout: 10_000 }).catch(() => {});
const history = (await p.locator("body").textContent()) ?? "";
check("the history says who the task was given to", history.includes("担当をプライベートAIにした"), "");
await p.screenshot({ path: `${SP}/as384.png` });

// 自分に戻すのも確かめてから
await sel.selectOption("human");
check("taking it back also asks", ((await p.locator(".assignee-confirm").textContent()) ?? "").includes("担当を「自分」に変えますか"));
await p.getByRole("button", { name: "変える" }).click();
await p.waitForTimeout(2000);
check("the person is the assignee again", (await server()).task.assigneeType === "human");
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
