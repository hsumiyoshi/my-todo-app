import { chromium } from "playwright-core";
// #380: 週次レビューの最初に、タスクやAIの報告を見る前に自分の言葉で書く。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
// API は画面の中から呼ぶ(ログインのクッキーは Secure なので、http の 127.0.0.1 へは画面からしか送れない)
const api = () => p.evaluate(async () => (await fetch("/api/reflections")).json());
const put = (body) => p.evaluate(async (b) => (await fetch("/api/reflections", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) })).json(), body);
const current = () => p.locator(".weekly-steps li.current").textContent();
const fields = p.locator(".weekly-think textarea");

// 先週の答えを残しておく(画面が読んだ週の前の週には書ける)
await p.goto(`${B}/todo`);
const { week } = await api();
const prev = new Date(`${week}T00:00:00Z`);
prev.setUTCDate(prev.getUTCDate() - 7);
const prevWeek = prev.toISOString().slice(0, 10);
const seeded = await put({ week: prevWeek, concern: "先週の気がかり", wish: "", letGo: "夜のスマホ" });
check("the previous week can be written", seeded.week === prevWeek, JSON.stringify(seeded));

await p.goto(`${B}/weekly`);
await fields.first().waitFor({ timeout: 10_000 });
check("the review starts with the think step", (await current()).includes("立ち止まって考える"), await current());
check("three questions in own words", (await fields.count()) === 3);
check("no task cards while thinking", (await p.locator(".weekly-title").count()) === 0);
const prevText = await p.locator(".weekly-think-prev").allTextContents();
check("the previous answers are shown under the questions", prevText.length === 2 && prevText[0].includes("先週の気がかり") && prevText[1].includes("夜のスマホ"), JSON.stringify(prevText));
check("nothing written: skip button only", (await p.locator(".weekly-actions .btn").allTextContents()).join("|") === "今週は書かずに次へ");

// 書くと、手が止まってから残す
await fields.nth(0).fill("引っ越しの段取りが気になる");
await p.waitForTimeout(2500);
check("the answer is kept while typing", (await p.locator(".weekly-think-status").textContent()) === "残しました");
check("the server has the answer", (await api()).current?.concern === "引っ越しの段取りが気になる");
await p.screenshot({ path: `${SP}/th380-think.png` });

// 手順帯で別の段へ移っても、書いた分は残る
await fields.nth(1).fill("今週中に業者を決める");
await p.locator(".weekly-steps li").nth(1).locator("button").click();
await p.waitForTimeout(1500);
check("moving away keeps the unsent answer", (await api()).current?.wish === "今週中に業者を決める");

// 読み込み直すと、書いた答えが入っている。「書いて次へ」で Inbox へ進む
await p.goto(`${B}/weekly`);
await fields.first().waitFor({ timeout: 10_000 });
check("the written answers come back", (await fields.nth(0).inputValue()) === "引っ越しの段取りが気になる" && (await fields.nth(1).inputValue()) === "今週中に業者を決める");
await p.locator(".weekly-actions .btn", { hasText: "書いて次へ" }).click();
await p.waitForURL(/step=1/, { timeout: 5000 }).catch(() => {});
check("write and go on to the inbox", p.url().includes("/weekly?step=1") && (await current()).includes("Inbox"), p.url());

// 全部消して「書かずに次へ」なら、今週の答えは残さない
await p.goto(`${B}/weekly`);
await fields.first().waitFor({ timeout: 10_000 });
await fields.nth(0).fill("");
await fields.nth(1).fill("");
await p.locator(".weekly-actions .btn", { hasText: "今週は書かずに次へ" }).click();
await p.waitForTimeout(1500);
const after = await api();
check("emptied answers are removed", after.current === null && after.previous?.week === prevWeek, JSON.stringify(after));
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);

// パソコン: 考える段では要対応のベルを出さず、片付けの段で戻す(スマホのベルはメニューの中)
const d = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
d.on("pageerror", (e) => errors.push(String(e)));
await d.context().request.post(`${B}/api/login`, { data: { password: PASSWORD } });
await d.goto(`${B}/weekly`);
await d.locator(".weekly-think textarea").first().waitFor({ timeout: 10_000 });
check("desktop: no attention bell while thinking", (await d.locator(".page-header .bell-btn").count()) === 0);
await d.screenshot({ path: `${SP}/th380-desktop.png` });
await d.locator(".weekly-actions .btn", { hasText: "今週は書かずに次へ" }).click();
await d.waitForTimeout(800);
check("desktop: the bell is back on the inbox step", (await d.locator(".page-header .bell-btn").count()) === 1);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
