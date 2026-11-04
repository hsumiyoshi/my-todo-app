import { chromium } from "playwright-core";
// #446: 記録庫。同じアプリの「閉じた」が開かないまま続いたら、2つ目から出さない。scripts/e2e/run.sh から起動する
// iPhone のショートカットの「閉じた時」の代わりに送る(裏に行った時と、払って消した時の両方で届く)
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
// 鍵は設定を開いた後に読み込んで入る。入る前に読むと空の鍵で送り、401 になる(#457 で見つけた揺れ)
const keyBox = p.getByLabel("記録庫の鍵");
for (let i = 0; i < 100 && !(await keyBox.inputValue()); i++) await p.waitForTimeout(100);
const url = await p.getByLabel("受け口の URL").inputValue();
const key = await keyBox.inputValue();
// 今日・前の日は、ほかの E2E が使う。ずっと前の日に送る
const DAY = "2025-01-06";
const app = (hhmm, action) => ({ type: "app", at: `${DAY}T${hhmm}:00+09:00`, app: "LINE", action });
const res = await fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Lifelog-Key": key },
  body: JSON.stringify({ events: [app("13:03", "open"), app("13:04", "close"), app("13:05", "close"), app("13:45", "close"), app("13:46", "open"), app("13:47", "close")] }),
});
check("the app records are accepted", res.status === 200 && (await res.json()).added === 6);

await p.getByLabel("見る日").fill(DAY);
await p.getByRole("button", { name: /^アプリ \d+$/ }).waitFor({ timeout: 10_000 });
// 日を選んだ直後は、前に開いていた日(今日)の数がまだ出ている。選んだ日の数に変わるのを待ってから読む
await p.getByRole("button", { name: "アプリ 4" }).waitFor({ timeout: 10_000 }).catch(() => {});
const appCount = await p.getByRole("button", { name: /^アプリ \d+$/ }).textContent();
check("the app count leaves out the repeated closes", appCount === "アプリ 4", appCount ?? "");
check("the note stays hidden until the app filter is on", (await p.locator(".lifelog-hidden-closes").count()) === 0);
await p.getByRole("button", { name: /^アプリ \d+$/ }).click();
const rows = await p.locator(".lifelog-item").allTextContents();
check("each open is followed by one close", rows.length === 4 && rows.filter((r) => r.includes("閉じた")).length === 2, JSON.stringify(rows));
check("the first close of each pair is the one shown", rows[2].startsWith("13:04") && rows[0].startsWith("13:47"), JSON.stringify(rows));
const note = (await p.locator(".lifelog-hidden-closes").textContent()) ?? "";
check("the app filter says how many closes were left out", note === "続けて届いた「閉じた」2件は出していません", note);
await p.screenshot({ path: `${SP}/ap446-apps.png`, fullPage: true });

check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
