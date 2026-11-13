import { chromium } from "playwright-core";
// #439・#443: 記録庫。店名が空の決済も受けて残し、画面に「店名なし」と出す。受け口の様子は AI も MCP で読める。scripts/e2e/run.sh から起動する
// ウォレットの取引の作動の代わりに送る(店名が空・金額だけ・どちらも無い)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
// 流す時刻で結果が変わらないよう、ブラウザの時計を今日の正午(日本時間)から始め、決済もその時刻から数えて送る(lf406 と同じ)。
// 本当の時刻から数えると、0時0〜3分に流した時に、3分前・2分前の決済が前の日に入り、今日の画面に出ない
const NOW = new Date(`${new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" })}T12:00:00+09:00`);
await ctx.clock.install({ time: NOW });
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
// 同じサーバーで先に動いた E2E(lf406)の決済が、今日の分に残っていることがある。前後の差で確かめる
const yenOf = async () => Number((((await p.locator(".lifelog-spent").textContent().catch(() => "")) ?? "").match(/¥([\d,]+)/)?.[1] ?? "0").replace(/,/g, ""));
await p.locator(".lifelog-item, .empty").first().waitFor({ timeout: 10_000 });
const spentBefore = await yenOf();
const now = NOW.getTime();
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

// 受け口の様子(#443): AIの鍵でも MCP の lifelog_intake で読める。中身(店・金額・カード)は返さない
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return { raw: res.content[0].text, json: res.isError ? null : JSON.parse(res.content[0].text) };
};
const intake = await mcp("claude-code:haruki", "lifelog_intake", {});
const pay = intake.json?.kinds?.find((k) => k.kind === "payment");
check("an AI reads when payments last arrived through MCP", !!pay && pay.lastBatch === 1 && pay.last24h >= 2 && !!pay.lastReceivedAt, intake.raw.slice(0, 300));
check("the intake summary carries no contents", !intake.raw.includes("テストカード") && !intake.raw.includes("480"), intake.raw.slice(0, 300));
const aiRead = await fetch(`${B}/api/lifelog?day=${new Date(now).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" })}`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:haruki" } });
check("the day's records still refuse AI keys", aiRead.status === 403, String(aiRead.status));

check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
