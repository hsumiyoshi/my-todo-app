import { chromium } from "playwright-core";
// #401・#434: AIのおすすめ。AIが MCP で材料を読んで出し、人間がホライズン・全体を見渡す・おすすめの画面で1件ずつ答える。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
// #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
await ctx.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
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
const dentist = (await api("POST", "/api/tasks", { title: "SG401 歯医者の予約", status: "todo", assigneeType: "human", priority: 0 })).task;

// AIが材料を読み、おすすめを出す
const context = await mcp("claude-code:private", "get_suggestion_context", {});
check("the AI sees the overdue task as a reminder candidate", context.candidates?.some((c) => c.id === task.id && c.why.some((w) => w.includes("締切を過ぎている"))), JSON.stringify(context.candidates?.slice(0, 2)));
check("an anonymous session cannot add suggestions", (await mcp("", "add_suggestions", { items: [{ kind: "new", title: "x", reason: "y" }] })).error?.includes("X-Actor-Id"));
const added = await mcp("claude-code:private", "add_suggestions", {
  items: [
    { kind: "remind", task_id: task.id, reason: "締切を過ぎて3週間たっています", step: "必要な書類を机に出す" },
    { kind: "remind", task_id: dentist.id, reason: "優先度が高いまま止まっています" },
    { kind: "new", title: "SG401 冬用タイヤの交換", reason: "去年の今ごろに替えていました", step: "店の予約の空きを見る" },
    { kind: "new", title: "SG401 防災袋の点検", reason: "半年に1度見ていました" },
  ],
});
check("the AI adds reminders and ideas", added.suggestions?.length === 4, JSON.stringify(added).slice(0, 200));

await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

// ホライズンに、おすすめをその場で答えられる形で出す(#434)。3件から先はたたむ
// #1781: ふだんは1行。このテストは開いた中身を見るので、開いた事にしておく(1行の形は hf1597 が見る)
await ctx.addInitScript(() => { try { localStorage.setItem("todo:home-fold:suggest", "1"); } catch { /* 覚えられない時は、そのまま */ } });
await p.goto(`${B}/`);
const panel = p.locator(".suggest-panel");
await panel.locator(".suggest-item").first().waitFor({ timeout: 10_000 });
check("the horizon shows the suggestions with the count", ((await panel.locator(".suggest-panel-title").textContent()) ?? "").includes("AIのおすすめ4"));
const home = (await panel.textContent()) ?? "";
check("each card shows why and the first step", home.includes("締切を過ぎて3週間たっています") && home.includes("次の一歩: 必要な書類を机に出す"));
check("the horizon shows 3 and folds the rest", (await panel.locator(".suggest-item").count()) === 3 && home.includes("ほか1件を見る"));
await panel.getByRole("button", { name: "ほか1件を見る" }).click();
check("the fold opens in place", (await panel.locator(".suggest-item").count()) === 4 && (await panel.getByRole("button", { name: "たたむ" }).count()) === 1);
await p.screenshot({ path: `${SP}/sg434-horizon.png`, fullPage: true });

// 今日やる: ホライズンで答えると、対象のタスクが今日の物になり、カードが消える
const remind = panel.locator(".suggest-item.remind", { hasText: "SG401 区役所に書類を出す" });
await remind.getByRole("button", { name: "今日やる" }).click();
await p.locator(".app-toast", { hasText: "を今日やる物にしました" }).waitFor({ timeout: 10_000 }).catch(() => {});
await remind.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
const after = (await api("GET", `/api/tasks/${task.id}`)).task;
check("today makes the task today's and lifts it out of Backlog", after.scheduledDate === today && after.status === "todo", JSON.stringify([after.scheduledDate, after.status]));
check("the answered card leaves the horizon", (await panel.locator(".suggest-item", { hasText: "SG401 区役所に書類を出す" }).count()) === 0 && ((await panel.locator(".suggest-panel-title").textContent()) ?? "").includes("AIのおすすめ3"));

// 今日の始めの「全体を見渡す」にも出す(#434)。たたまずに全部出す
await p.goto(`${B}/start?step=2`);
const overview = p.locator(".start-overview .suggest-panel");
await overview.locator(".suggest-item").first().waitFor({ timeout: 10_000 });
check("the overview step shows every open suggestion", (await overview.locator(".suggest-item").count()) === 3 && (await overview.locator(".suggest-panel-more").count()) === 0);
await p.screenshot({ path: `${SP}/sg434-overview.png`, fullPage: true });

// タスクにする: 提案がタスクになり、見渡す一覧にすぐ出る
const totalOf = async () => Number(((await p.locator(".start-overview-total b").textContent()) ?? "").replace(/\D/g, ""));
const before = await totalOf();
const idea = overview.locator(".suggest-item.new", { hasText: "SG401 冬用タイヤの交換" });
await idea.getByRole("button", { name: "タスクにする" }).click();
await idea.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
const made = (await api("GET", `/api/tasks?q=${encodeURIComponent("SG401 冬用タイヤの交換")}`)).tasks ?? [];
check("the idea became a Todo with the reason", made.length === 1 && made[0].status === "todo" && (made[0].description ?? "").includes("去年の今ごろに替えていました"), JSON.stringify(made.map((t) => [t.status, t.description])));
// 見渡す一覧は読み直す(まとまりの6件目より後ろだと、たたまれて見えないので、件数で確かめる)
await p.waitForFunction((n) => Number(document.querySelector(".start-overview-total b")?.textContent?.replace(/\D/g, "")) === n + 1, before, { timeout: 10_000 }).catch(() => {});
check("the overview reloads and counts the new task at once", (await totalOf()) === before + 1, `${before} -> ${await totalOf()}`);
await overview.locator(".suggest-item", { hasText: "SG401 歯医者の予約" }).getByRole("button", { name: "後で" }).click();
await overview.locator(".suggest-item", { hasText: "SG401 防災袋の点検" }).getByRole("button", { name: "要らない" }).click();
await overview.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
check("the overview drops the panel when all are answered", (await p.locator(".suggest-panel").count()) === 0);

// 答え待ちが無くなれば、ホライズンからも消える
await p.goto(`${B}/`);
await p.locator(".view-title", { hasText: "ホライズン" }).waitFor({ timeout: 10_000 });
await p.waitForTimeout(800);
check("the horizon panel goes away", (await p.locator(".suggest-panel").count()) === 0);

// おすすめの画面(通知から開く): 種類ごとに並べる。要らない: また出そうとしても断る
const t2 = (await api("POST", "/api/tasks", { title: "SG401 要らない物", status: "todo", assigneeType: "human", priority: 0 })).task;
const again = await mcp("claude-code:private", "add_suggestions", {
  items: [
    { kind: "remind", task_id: t2.id, reason: "優先度が高い" },
    { kind: "new", title: "SG401 窓の掃除", reason: "年末に毎年していました", step: "洗剤を買う" },
  ],
});
await p.goto(`${B}/suggest`);
await p.locator(".suggest-item").first().waitFor({ timeout: 10_000 });
const page = (await p.locator("main").textContent()) ?? "";
check("the page groups reminders and ideas", page.includes("今あるタスク") && page.includes("新しくやってみては"));
check("the page shows why and the first step", page.includes("年末に毎年していました") && page.includes("次の一歩: 洗剤を買う"));
check("the one-line banner of today's three stays off this page", (await p.locator(".three-banner").count()) === 0);
await p.screenshot({ path: `${SP}/sg401-suggest.png`, fullPage: true });
const dismissItem = p.locator(".suggest-item", { hasText: "SG401 要らない物" });
await dismissItem.getByRole("button", { name: "要らない", exact: true }).click();
await dismissItem.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
const blocked = await mcp("claude-code:private", "add_suggestions", { items: [{ kind: "remind", task_id: t2.id, reason: "もう一度" }] });
check("a dismissed reminder cannot come back soon", again.suggestions?.length === 2 && (blocked.error ?? "").includes("要らない"), blocked.error);
await p.locator(".suggest-item", { hasText: "SG401 窓の掃除" }).getByRole("button", { name: "要らない", exact: true }).click();
await p.locator(".empty", { hasText: "今はおすすめがありません" }).waitFor({ timeout: 10_000 }).catch(() => {});
check("the page says when nothing is left", (await p.locator(".empty", { hasText: "今はおすすめがありません" }).count()) === 1);

// 人間の画面の口は、AIの鍵では使えない
const aiList = await ctx.request.fetch(`${B}/api/suggestions`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:private" } });
check("the page API refuses AI keys", aiList.status() === 403);
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
