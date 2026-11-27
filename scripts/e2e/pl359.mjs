import { chromium } from "playwright-core";
// #359: 画面の行き来を記録してサーバーへ送り、開発のAIが MCP で読める。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.E2E_TOKEN ?? "testtoken"}`, "X-Actor-Id": "claude-code:app-dev", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(JSON.parse(line.slice(5)).result.content[0].text);
};
/** アプリを離れたことにする(離れた時は、待たずに送る) */
const hide = (page) =>
  page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });

// ログインの前の画面は記録しない
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const posts = [];
  page.on("request", (r) => { if (r.url().endsWith("/api/page-log")) posts.push(r); });
  await page.goto(`${B}/login`);
  await page.waitForTimeout(800);
  await hide(page);
  await page.waitForTimeout(800);
  check("the login page sends nothing", posts.length === 0, String(posts.length));
  await ctx.close();
}

const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const tasks = (await (await ctx.request.get(`${B}/api/tasks?status=todo`)).json()).tasks ?? [];
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const posts = [];
page.on("request", (r) => { if (r.url().endsWith("/api/page-log") && r.method() === "POST") posts.push(r); });

// 通知から開いた: src を記録し、URL から外す
await page.goto(`${B}/?src=push-daily-digest`);
await page.waitForTimeout(1500);
check("src is removed from the address", !page.url().includes("src="), page.url());
// 画面の中で移る(読み込み直さない)
// サイドバーの「タスク一覧」(#906 の A3 で、状態ごとの行は Inbox とタスク一覧にまとめた)
await page.locator('.sidebar a[href="/tasks"]').first().click();
await page.waitForURL(/\/tasks$/);
await page.waitForTimeout(800);
// 一覧の上でタスクを開く
await page.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), tasks[0]?.id ?? "none");
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
await page.locator('.sidebar a[href="/weekly"]').first().click();
await page.waitForURL(/\/weekly/);
await page.waitForTimeout(800);
const res = page.waitForResponse((r) => r.url().endsWith("/api/page-log"), { timeout: 10_000 }).catch(() => null);
await hide(page);
const sent = await res;
check("leaving the app sends the log at once", sent?.status() === 200, String(sent?.status()));
const body = posts[0] ? JSON.parse(posts[0].postData() ?? "{}") : {};
const kinds = (body.entries ?? []).map((e) => `${e.kind}:${e.path}`);
check("the log has the views, the task and the leave", ["view:/", "view:/tasks", "modal:/tasks/:id", "leave:/weekly"].every((k) => kinds.includes(k)), kinds.join(" "));
check("the log has no task text or id", !JSON.stringify(body).includes(tasks[0]?.title ?? "@@") && !JSON.stringify(body).includes(tasks[0]?.id ?? "@@"));

// 開発のAIが MCP で読む
const { summary, recent } = await mcp("get_usage_log", { days: 1, recent: 10 });
check("summary counts one visit from the push", summary.totals.visits === 1 && summary.pushOpens[0]?.src === "push-daily-digest", JSON.stringify(summary.totals) + JSON.stringify(summary.pushOpens));
check("summary has the move from home to the task list", summary.transitions.some((t) => t.from === "/" && t.to === "/tasks"), JSON.stringify(summary.transitions));
check("summary has where the task was opened", summary.modalsFrom[0]?.path === "/tasks", JSON.stringify(summary.modalsFrom));
check("summary has the stay on the last page", summary.pages.find((p) => p.path.startsWith("/weekly"))?.avgStaySec !== null, JSON.stringify(summary.pages));
check("raw entries come back when asked", Array.isArray(recent) && recent.length >= 4, String(recent?.length));

// 読み込み直しと、30分以内に通知から開き直した時は、同じ1回の利用として続ける
await page.reload();
await page.waitForTimeout(800);
await page.goto(`${B}/todo?src=push-question`);
await page.waitForTimeout(800);
const res2 = page.waitForResponse((r) => r.url().endsWith("/api/page-log"), { timeout: 10_000 }).catch(() => null);
await hide(page);
await res2;
const again = (await mcp("get_usage_log", { days: 1 })).summary;
check("a reload and a push within 30 minutes are the same visit", again.totals.visits === 1, JSON.stringify(again.totals));
check("the second push is counted", again.pushOpens.some((p) => p.src === "push-question"), JSON.stringify(again.pushOpens));
check("the push open keeps where it came from", again.transitions.some((t) => t.from.startsWith("/weekly") && t.to === "/todo"), JSON.stringify(again.transitions));
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
