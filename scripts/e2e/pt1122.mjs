import { chromium } from "playwright-core";
// #1122: 通知がスマホに届かない。「守り」の画面で、届け先ごとに届いているかを見て、試しに送れるようにした。
// 画面のテストの台帳には送る鍵が無いので、試しに送ると「サーバー未設定」と出る事を確かめる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const [label, options] of [
    ["pc", { viewport: { width: 1280, height: 900 } }],
    ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }],
  ]) {
    const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...options });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(`${B}/security`);
    const heading = p.locator("h2", { hasText: "通知の届け先" });
    check(`${label}: the destinations section is shown`, await heading.waitFor({ timeout: 10_000 }).then(() => true, () => false));
    check(`${label}: it explains which service is which device`, (await p.locator(".security-note", { hasText: "web.push.apple.com" }).count()) === 1);
    const btn = p.getByRole("button", { name: "試しに通知を送る" });
    check(`${label}: there is a test-send button`, (await btn.count()) === 1);
    await btn.click();
    const msg = p.locator(".push-test-error");
    check(`${label}: without server keys, it says so`, await msg.waitFor({ timeout: 5_000 }).then(async () => ((await msg.textContent()) ?? "").includes("サーバー未設定"), () => false));
    if (label === "phone") await p.screenshot({ path: `${SP}/pt1122-phone.png` });
    await ctx.close();
  }
  // AI の鍵では、試しに送れない
  const res = await fetch(`${B}/api/push/test`, { method: "POST", headers: { Authorization: `Bearer ${process.env.E2E_TOKEN ?? "testtoken"}`, "X-Actor-Id": "claude-code:pt1122" } });
  check("ai: an AI key cannot test-send (403)", res.status === 403, String(res.status));
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
