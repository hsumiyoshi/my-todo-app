import { chromium } from "playwright-core";
// #380: 今日の始めで、頭の中を書き出し、登録済みの全体を見渡す。書き出した物の仕分けは so390。scripts/e2e/run.sh から起動する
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
await p.locator(".start-dump input").waitFor({ timeout: 10_000 });
check("the start begins with writing things down", (await current()).includes("頭の中を書き出す"), await current());
check("nothing written: only the skip button", (await p.locator(".weekly-actions .btn").allTextContents()).join("|") === "今は無いので次へ");

// 書きかけは、読み込み直しても残る
// 1行ずつ書いて Enter で札になる(#730)
for (const line of ["・SD380 歯医者の予約", "SD380 実家に電話する", "SD380 歯医者の予約"]) {
  await p.locator(".start-dump input").fill(line);
  await p.locator(".start-dump input").press("Enter");
}
check("the lines to sort are counted (bullets and repeats dropped)", ((await p.locator(".start-dump-status").textContent()) ?? "").includes("2件を、次の手順で1件ずつ仕分けます"));
await p.reload();
await p.locator(".start-dump input").waitFor({ timeout: 10_000 });
check("the draft survives a reload", ((await p.locator(".start-dump .three-dump-chips").textContent()) ?? "").includes("SD380 実家に電話する"));
await p.screenshot({ path: `${SP}/sd380-dump.png` });

// 仕分けへ進み、仕分けずに後へ回すと、書いた物は端末に残り、見渡す手順へ進む(タスクは作らない)
await p.getByRole("button", { name: "仕分けへ(2件)" }).click();
await p.locator(".start-sort").waitFor({ timeout: 10_000 });
// 後へ回すボタンは、画面下の判断ボタンから離して頭に置く(下にあると、親指で押し間違えた。#506)
const later = p.locator(".start-sort-left").getByRole("button", { name: "残りは後で仕分ける" });
const laterBox = await later.boundingBox();
const barBox = await p.locator(".start-sort .weekly-actions").boundingBox();
check("putting off sits at the top, away from the decision buttons", !!laterBox && !!barBox && laterBox.y + laterBox.height + 200 < barBox.y, JSON.stringify([laterBox, barBox]));
await p.screenshot({ path: `${SP}/sd380-sort.png` });
await later.click();
await p.locator(".start-overview").waitFor({ timeout: 10_000 });
const made = ((await api("GET", "/api/tasks?status=inbox,backlog,todo,doing")).tasks ?? []).filter((t) => t.title === "SD380 歯医者の予約" || t.title === "SD380 実家に電話する");
check("the written lines are not tasks yet", made.length === 0, JSON.stringify(made.map((t) => t.title)));
check("the overview says the lines are kept", ((await p.locator(".start-overview-note").textContent()) ?? "").includes("残りの 2件は書きかけに残しました"));
check("the draft is kept for later", (await p.evaluate(() => localStorage.getItem("start:dump-draft") ?? "")).includes("SD380 実家に電話する"));
// 押し間違えても、見渡す手順からすぐ仕分けに戻れる(#506)
const resume = p.getByRole("button", { name: "仕分けに戻る(残り 2件)" });
check("the overview offers going back to sorting", (await resume.count()) === 1);
await resume.click();
await p.locator(".start-sort").waitFor({ timeout: 10_000 });
check("going back resumes with the first line left", (await p.locator("#start-sort-title").inputValue()) === "SD380 歯医者の予約" && (await current()).includes("仕分ける"), await current());
await p.locator(".start-sort-left").getByRole("button", { name: "残りは後で仕分ける" }).click();
await p.locator(".start-overview").waitFor({ timeout: 10_000 });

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
