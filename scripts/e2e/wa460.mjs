import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// #460: あなたの番の報告を「待ちにする」。待つ手続きを自分のタスクとして作り、報告は「待っている」の欄にたたむ。
// 手続きを完了にすると、報告はあなたの番に戻る。スマホの幅でも欄がはみ出さない。scripts/e2e/run.sh から起動する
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

// AI が報告を出した、人間が選ぶ前の項目
const item = (await req("POST", "/api/tasks", { title: "WA460 ローンの書類をそろえる", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
const mcp = new Client({ name: "wa460", version: "1" });
await mcp.connect(
  new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI } },
  }),
);
await mcp.callTool({ name: "claim_task", arguments: { task_id: item.id } });
await mcp.callTool({ name: "update_task", arguments: { id: item.id, status: "doing" } });
await mcp.callTool({ name: "complete_task", arguments: { purpose: "画面の流れを試すため", id: item.id, report: "何の話か: テストの報告です。書類の要否を調べた。事前審査の結果が出たら続ける。あなたの分は、ありません" } });
await mcp.close();
const before = (await req("GET", "/api/counts?stale=0")).json;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await phone.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/ai`);
await p.waitForTimeout(1500);
const tab = p.locator('[role="tab"]', { hasText: "開発AI" });
if (await tab.count()) await tab.first().click();
const row = p.locator(`#ai-thread-${item.id}`);
await row.waitFor({ timeout: 10_000 });
check("the report offers to wait", (await row.getByRole("button", { name: "待ちにする" }).count()) === 1);
await row.getByRole("button", { name: "待ちにする" }).click();
await row.getByLabel("待っている手続き").fill("事前審査の結果を見る");
await row.locator('input[type="date"]').first().fill(day(10));
const w0 = await p.evaluate(() => document.documentElement.scrollWidth);
check("no horizontal overflow on a phone", w0 <= 390, String(w0));
await p.screenshot({ path: `${SP}/wa460-form.png`, fullPage: true });
await row.locator(".wait-ask-actions").getByRole("button", { name: "待ちにする" }).click();
await p.locator(".app-toast", { hasText: "待っている" }).waitFor({ timeout: 10_000 });

const pre = (await req("GET", `/api/tasks/${item.id}`)).json;
const procedure = (await req("GET", "/api/tasks?limit=1000")).json.tasks.find((t) => t.title === "事前審査の結果を見る");
check("the procedure is my task on that day", procedure && procedure.assigneeType === "human" && procedure.scheduledDate === day(10), JSON.stringify(procedure));
check("the report stays a pending report", pre.task.status === "doing" && !!pre.task.reportedAt, JSON.stringify(pre.task).slice(0, 120));
const after = (await req("GET", "/api/counts?stale=0")).json;
check("your turn no longer counts it", after.review === before.review - 1 && after.waiting === (before.waiting ?? 0) + 1, JSON.stringify([before, after]));

// 「待っている」の欄にたたむ。開くと、待っている手続きの番号が出る
await p.waitForTimeout(800);
const section = p.locator("button.ai-section-toggle", { hasText: "待っている" }).first();
await section.waitFor({ timeout: 10_000 });
if ((await section.getAttribute("aria-expanded")) !== "true") await section.click();
await row.waitFor({ timeout: 10_000 });
check("the waiting row names the procedure", ((await row.locator(".ai-waiting").textContent()) ?? "").includes(`#${procedure?.seq}`));
await p.screenshot({ path: `${SP}/wa460-waiting.png`, fullPage: true });

// 手続きを完了にすると、あなたの番に戻る
await req("PATCH", `/api/tasks/${procedure.id}`, { status: "done" });
await p.reload();
await p.waitForTimeout(1500);
if (await tab.count()) await tab.first().click();
await row.waitFor({ timeout: 10_000 });
check("finishing the procedure brings the report back", (await row.locator(".ai-waiting").count()) === 0 && (await row.getByRole("button", { name: "完了にする" }).count()) === 1);
const back = (await req("GET", "/api/counts?stale=0")).json;
check("your turn counts it again", back.review === before.review, JSON.stringify(back));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
