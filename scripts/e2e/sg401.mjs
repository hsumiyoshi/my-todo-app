import { chromium } from "playwright-core";
// #401: AIのおすすめ。AIが MCP で材料を読んで出し、人間がホームの1行から開いて1件ずつ答える。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const api = async (method, path, data) =>
  (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  const body = res.content[0].text;
  return res.isError ? { error: body } : JSON.parse(body);
};
const today = new Date().toLocaleDateString("sv-SE");
const task = (await api("POST", "/api/tasks", { title: "SG401 区役所に書類を出す", status: "backlog", assigneeType: "human", dueDate: "2020-01-05" })).task;

// AIが材料を読み、おすすめを出す
const context = await mcp("claude-code:private", "get_suggestion_context", {});
check("the AI sees the overdue task as a reminder candidate", context.candidates?.some((c) => c.id === task.id && c.why.some((w) => w.includes("締切を過ぎている"))), JSON.stringify(context.candidates?.slice(0, 2)));
check("an anonymous session cannot add suggestions", (await mcp("", "add_suggestions", { items: [{ kind: "new", title: "x", reason: "y" }] })).error?.includes("X-Actor-Id"));
const added = await mcp("claude-code:private", "add_suggestions", {
  items: [
    { kind: "remind", task_id: task.id, reason: "締切を過ぎて3週間たっています", step: "必要な書類を机に出す" },
    { kind: "new", title: "SG401 冬用タイヤの交換", reason: "去年の今ごろに替えていました", step: "店の予約の空きを見る" },
  ],
});
check("the AI adds a reminder and an idea", added.suggestions?.length === 2, JSON.stringify(added).slice(0, 200));

await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

// ホームの1行から開く
await p.goto(`${B}/`);
const link = p.locator(".suggest-link");
await link.waitFor({ timeout: 10_000 });
check("home shows a line with the count", ((await link.textContent()) ?? "").includes("AIのおすすめ 2件"));
await link.click();
await p.waitForURL(/\/suggest$/, { timeout: 10_000 });
await p.locator(".suggest-item").first().waitFor({ timeout: 10_000 });
const page = (await p.locator("main").textContent()) ?? "";
check("the page groups reminders and ideas", page.includes("今あるタスク") && page.includes("新しくやってみては"));
check("each item shows why and the first step", page.includes("締切を過ぎて3週間たっています") && page.includes("次の一歩: 必要な書類を机に出す"));
check("the daily-start banner stays off this page", (await p.locator(".start-card.compact").count()) === 0);
await p.screenshot({ path: `${SP}/sg401-suggest.png`, fullPage: true });

// 今日やる: 対象のタスクが今日の物になる
const remind = p.locator(".suggest-item.remind", { hasText: "SG401 区役所に書類を出す" });
await remind.getByRole("button", { name: "今日やる" }).click();
await p.locator(".app-toast", { hasText: "を今日やる物にしました" }).waitFor({ timeout: 10_000 }).catch(() => {});
await remind.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
const after = (await api("GET", `/api/tasks/${task.id}`)).task;
check("today makes the task today's and lifts it out of Backlog", after.scheduledDate === today && after.status === "todo", JSON.stringify([after.scheduledDate, after.status]));
check("the answered item leaves the page", (await p.locator(".suggest-item.remind").count()) === 0);

// タスクにする: 提案がタスクになる
const idea = p.locator(".suggest-item.new", { hasText: "SG401 冬用タイヤの交換" });
await idea.getByRole("button", { name: "タスクにする" }).click();
await p.locator(".empty", { hasText: "今はおすすめがありません" }).waitFor({ timeout: 10_000 });
const made = (await api("GET", `/api/tasks?q=${encodeURIComponent("SG401 冬用タイヤの交換")}`)).tasks ?? [];
check("the idea became a Todo with the reason", made.length === 1 && made[0].status === "todo" && (made[0].description ?? "").includes("去年の今ごろに替えていました"), JSON.stringify(made.map((t) => [t.status, t.description])));
check("the page says when nothing is left", (await p.locator(".empty").count()) === 1);

// ホームの1行は、答え待ちが無くなれば消える
await p.goto(`${B}/`);
await p.locator(".view-title", { hasText: "ホライズン" }).waitFor({ timeout: 10_000 });
await p.waitForTimeout(800);
check("the home line goes away", (await p.locator(".suggest-link").count()) === 0);

// 要らない: また出そうとしても断る
const t2 = (await api("POST", "/api/tasks", { title: "SG401 要らない物", status: "todo", assigneeType: "human", priority: 0 })).task;
const again = await mcp("claude-code:private", "add_suggestions", { items: [{ kind: "remind", task_id: t2.id, reason: "優先度が高い" }] });
await p.goto(`${B}/suggest`);
const dismissItem = p.locator(".suggest-item", { hasText: "SG401 要らない物" });
await dismissItem.waitFor({ timeout: 10_000 });
await dismissItem.getByRole("button", { name: "要らない", exact: true }).click();
await dismissItem.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
const blocked = await mcp("claude-code:private", "add_suggestions", { items: [{ kind: "remind", task_id: t2.id, reason: "もう一度" }] });
check("a dismissed reminder cannot come back soon", again.suggestions?.length === 1 && (blocked.error ?? "").includes("要らない"), blocked.error);

// 人間の画面の口は、AIの鍵では使えない
const aiList = await ctx.request.fetch(`${B}/api/suggestions`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:private" } });
check("the page API refuses AI keys", aiList.status() === 403);
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
