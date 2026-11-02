import { chromium } from "playwright-core";
// #445: 記録庫。健康の値に単位が付いていても読み、読めなかった値は画面と受け口の様子で分かる。scripts/e2e/run.sh から起動する
// ショートカットの「統計を計算」の結果を文字で送った時の代わりに送る(「8,123 歩」のように単位が付く)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

await p.goto(`${B}/lifelog`);
await p.locator(".lifelog-settings > summary").click();
// 鍵は設定を開いた後に読み込んで入る。入る前に読むと空の鍵で送り、401 になる(#457 で見つけた揺れ)
const keyBox = p.getByLabel("記録庫の鍵");
for (let i = 0; i < 100 && !(await keyBox.inputValue()); i++) await p.waitForTimeout(100);
const url = await p.getByLabel("受け口の URL").inputValue();
const key = await keyBox.inputValue();
const send = (body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Lifelog-Key": key }, body: JSON.stringify(body) });
// 今日・前の日は、ほかの E2E が使う。ずっと前の2日に送る
const READ_DAY = "2025-01-05";
const NONE_DAY = "2025-01-04";
const results = [
  await send({ type: "health", date: READ_DAY, steps: "8,123 歩", distance_km: "5,620 m", floors: "たくさん" }),
  await send({ type: "health", date: NONE_DAY, steps: "--", distance_km: "", floors: "" }),
];
check("health with units is accepted", results.every((r) => r.status === 200), results.map((r) => r.status).join(","));

// 日を変えた後、前の日の健康の行が残っている間に読まないよう、その日に出るはずの文を待つ
const open = async (day, expect) => {
  await p.getByLabel("見る日").fill(day);
  await p.locator(".lifelog-health", { hasText: expect }).waitFor({ timeout: 10_000 });
};
await open(READ_DAY, "8,123歩");
const line = (await p.locator(".lifelog-health").textContent()) ?? "";
check("values with units show, and meters become km", line === "8,123歩・5.62km", line);
const unread = (await p.locator("p.lifelog-health-unread").textContent()) ?? "";
check("the value that could not be read shows with what was sent", unread === "読めなかった値: 階数「たくさん」", unread);
await p.screenshot({ path: `${SP}/hl445-read.png`, fullPage: true });

await open(NONE_DAY, "値が読めなかった");
const none = await p.locator("p.lifelog-health-unread").allTextContents();
check("a health record with no readable value says so instead of an empty line", none[0] === "健康: 値が読めなかった" && none[1] === "読めなかった値: 歩数「--」", JSON.stringify(none));

// 受け口の様子(#443): 読めた値と読めなかった値の名前だけ。数と送られた文字は返さない
const text = await fetch(`${B}/api/mcp`, {
  method: "POST",
  headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:haruki", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lifelog_intake", arguments: {} } }),
}).then((r) => r.text());
const raw = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.content[0].text;
const summary = JSON.parse(raw);
// 14日より前の日は healthDays に出ないので、今日の分を送って形を確かめる
check("old days stay out of the 14-day list", !summary.healthDays.some((h) => h.day === READ_DAY), raw.slice(0, 300));
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
await send({ type: "health", date: today, steps: "7,001 歩", floors: "多め" });
const raw2 = JSON.parse(
  (
    await fetch(`${B}/api/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:haruki", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "lifelog_intake", arguments: {} } }),
    }).then((r) => r.text())
  )
    .split("\n")
    .find((l) => l.startsWith("data:"))
    .slice(5)
).result.content[0].text;
const todayHealth = JSON.parse(raw2).healthDays.find((h) => h.day === today);
check("an AI sees which health values were read and which were not", JSON.stringify(todayHealth?.read) === '["steps"]' && JSON.stringify(todayHealth?.unread) === '["floors"]', raw2.slice(0, 300));
check("the intake summary carries no values or sent text", !raw2.includes("7001") && !raw2.includes("7,001") && !raw2.includes("多め"), raw2.slice(0, 300));

check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
