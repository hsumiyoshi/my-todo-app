import { chromium } from "playwright-core";
// #380: 今日の始めで、頭の中を書き出して Inbox に入れ、登録済みの全体を見渡す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
// 台帳は鍵で用意する(ログインのクッキーは Secure なので、http の 127.0.0.1 へは画面からしか送れない)
const api = async (method, path, data) =>
  (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
const add = async (o) => (await api("POST", "/api/tasks", { status: "todo", assigneeType: "human", ...o })).task;
const plan = await add({ title: "SD380 引っ越し", project: "SD380家" });
await add({ title: "SD380 業者を決める", parentId: plan.id, status: "doing" });
await add({ title: "SD380 役所に届ける", parentId: plan.id, status: "backlog" });
await add({ title: "【SD380計画】口座を申し込む" });
await add({ title: "SD380 請求書を出す", project: "SD380仕事" });
await add({ title: "SD380 AIの下調べ", assigneeType: "ai" });

await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
const current = async () => (await p.locator(".weekly-steps li.current").textContent()) ?? "";
await p.goto(`${B}/start`);
await p.locator(".start-dump textarea").waitFor({ timeout: 10_000 });
check("the start begins with writing things down", (await current()).includes("頭の中を書き出す"), await current());
check("nothing written: only the skip button", (await p.locator(".weekly-actions .btn").allTextContents()).join("|") === "今は無いので次へ");

// 書きかけは、読み込み直しても残る
await p.locator(".start-dump textarea").fill("・SD380 歯医者の予約\nSD380 実家に電話する\n\nSD380 歯医者の予約");
check("the lines to add are counted (bullets and repeats dropped)", ((await p.locator(".start-dump-status").textContent()) ?? "").includes("2件を Inbox に入れます"));
await p.reload();
await p.locator(".start-dump textarea").waitFor({ timeout: 10_000 });
check("the draft survives a reload", (await p.locator(".start-dump textarea").inputValue()).includes("SD380 実家に電話する"));
await p.screenshot({ path: `${SP}/sd380-dump.png` });

// 入れると、書いた行が人間の Inbox のタスクになり、見渡す手順へ進む
await p.getByRole("button", { name: "Inbox に入れて次へ(2件)" }).click();
await p.locator(".start-overview").waitFor({ timeout: 10_000 });
const inbox = ((await api("GET", "/api/tasks?status=inbox")).tasks ?? []).filter((t) => t.title.startsWith("SD380 "));
check("each line became one inbox task", inbox.map((t) => t.title).sort().join("|") === "SD380 実家に電話する|SD380 歯医者の予約", JSON.stringify(inbox.map((t) => t.title)));
check("the inbox tasks are the person's own", inbox.every((t) => t.createdBy === "human" && t.assigneeType === "human"), JSON.stringify(inbox.map((t) => [t.createdBy, t.assigneeType])));
check("the overview says what was added", ((await p.locator(".start-overview-note").textContent()) ?? "").includes("Inbox に 2件 入れました"));
check("the draft is cleared after adding", await p.evaluate(() => localStorage.getItem("start:dump-draft") === null));

// 見渡す: 計画・プロジェクトごとにまとめ、AI担当は数だけ
const groupOf = async (title) => {
  const g = p.locator(".overview-group").filter({ has: p.locator(".overview-title", { hasText: title }) });
  if (!(await g.count())) return null;
  // 6件以上のまとまりは5件だけ見せている。台帳に元からある物の後ろに並ぶこともあるので、開いてから読む
  const more = g.first().locator(".overview-more");
  if (await more.count()) await more.click();
  return (await g.first().locator(".overview-list").textContent()) ?? "";
};
const planItems = await groupOf("SD380 引っ越し");
check("the plan lists its steps under the parent", planItems?.includes("業者を決める") && planItems.includes("役所に届ける") && !planItems.includes("SD380 引っ越し"), planItems);
check("a 【name】 plan is its own group", (await groupOf("【SD380計画】"))?.includes("口座を申し込む"));
check("a project is its own group", (await groupOf("SD380仕事"))?.includes("請求書を出す"));
check("the new inbox tasks are in the overview", (await groupOf("どこにも入っていない物"))?.includes("SD380 歯医者の予約"));
check("AI tasks are not listed", !((await p.locator(".start-overview").textContent()) ?? "").includes("SD380 AIの下調べ"));
check("AI tasks are only counted", /AIに任せている物は \d+件/.test((await p.locator(".overview-ai").textContent()) ?? ""));
await p.screenshot({ path: `${SP}/sd380-overview.png`, fullPage: true });

// 項目を押すと、その場でタスクを開ける
await p.locator(".overview-task", { hasText: "SD380 請求書を出す" }).click();
await p.waitForTimeout(800);
check("a task opens from the overview", (await p.locator(".modal-overlay").count()) >= 1);
await p.keyboard.press("Escape");
await p.waitForTimeout(500);

await p.getByRole("button", { name: "見渡したので次へ" }).click();
await p.waitForTimeout(800);
check("after looking over, the flow goes on to the tidy-up steps", !(await current()).includes("全体を見渡す"), await current());
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
