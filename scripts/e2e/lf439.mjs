import { chromium } from "playwright-core";
// #439: 記録庫。店名が空の決済も受けて残し、画面に「店名なし」と出す。scripts/e2e/run.sh から起動する
// ウォレットの取引の作動の代わりに送る(店名が空・金額だけ・どちらも無い)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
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
const url = await p.getByLabel("受け口の URL").inputValue();
const key = await p.getByLabel("記録庫の鍵").inputValue();
const send = (body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Lifelog-Key": key }, body: JSON.stringify(body) });
// 同じサーバーで先に動いた E2E(lf406)の決済が、今日の分に残っていることがある。前後の差で確かめる
const yenOf = async () => Number((((await p.locator(".lifelog-spent").textContent().catch(() => "")) ?? "").match(/¥([\d,]+)/)?.[1] ?? "0").replace(/,/g, ""));
await p.locator(".lifelog-item, .empty").first().waitFor({ timeout: 10_000 });
const spentBefore = await yenOf();
const now = Date.now();
const at = (minAgo) => new Date(now - minAgo * 60_000).toISOString();
const results = [
  await send({ type: "payment", at: at(3), merchant: "", amount: 480, card: "テストカード" }),
  await send({ type: "payment", at: at(2), merchant: "", amount: "" }),
];
check("payments with an empty store name are accepted", results.every((r) => r.status === 200), results.map((r) => r.status).join(","));

await p.reload();
const empty = p.locator(".lifelog-item.kind-payment", { hasText: "店名なし" });
await empty.nth(1).waitFor({ timeout: 10_000 });
const rows = await empty.allTextContents();
check("each one says 店名なし", rows.length === 2, JSON.stringify(rows));
check("the amount and card stay when they came", rows.some((r) => r.includes("¥480") && r.includes("テストカード")), JSON.stringify(rows));
check("the day total counts the amount", (await yenOf()) === spentBefore + 480, `${spentBefore} -> ${await yenOf()}`);
await p.screenshot({ path: `${SP}/lf439-day.png`, fullPage: true });

check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
