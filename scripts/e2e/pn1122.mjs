import { chromium } from "playwright-core";
// #1122 の C: 計画の現在地。ホームの「走っている計画」に、止まっている段(誰の何を待っているか)と、最後に動いた日を出す。
// scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const ai = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:pn1122" }, body: data ? JSON.stringify(data) : undefined })).json();
const add = async (title, extra = {}) => (await ai("POST", "/api/tasks", { title, status: "todo", assigneeType: "human", steps: ["確かめる"], ...extra })).task;
const parent = await add("PN1122 引っ越しの準備");
await add("PN1122 管理会社に聞く", { parentId: parent.id, waitingFor: "管理会社" });
await add("PN1122 荷物を減らす", { parentId: parent.id });
check("setup: a plan with a step waiting on someone", !!parent?.id);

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
    await p.goto(`${B}/`);
    // 計画は目標の欄のテーマの行の下(#1483 の D)。日曜に目標を選んでいる間は、前の別の欄
    const strip = p.locator(".goals-card.strong, section.plans-strip").first();
    await strip.waitFor({ timeout: 10_000 });
    // 計画が多い時は、たたまれた所にある事がある(テーマごとに「ほかの計画」がある)
    const more = strip.locator('.plan-more button[aria-expanded="false"]');
    for (let i = await more.count(); i > 0; i--) await more.first().click();
    const title = strip.locator(".plan-title", { hasText: "PN1122 引っ越しの準備" });
    check(`${label}: the plan is listed`, await title.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    // 計画の行の後ろにある、現在地の行
    const now = title.locator("xpath=following-sibling::span[contains(@class,'plan-now')][1]");
    const text = (await now.textContent().catch(() => "")) ?? "";
    check(`${label}: it shows where the plan is stuck and on whom`, text.includes("止まっている所") && text.includes("管理会社に聞く") && text.includes("管理会社の返事待ち"), text);
    check(`${label}: it shows when the plan last moved`, text.includes("最後に動いた: 今日"), text);
    const fits = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    check(`${label}: no sideways scroll`, fits);
    await now.scrollIntoViewIfNeeded().catch(() => {});
    await p.screenshot({ path: `${SP}/pn1122-${label}.png` });
    // 止まっている段を押すと開く
    // 頭に今の詰まりの候補(#1348)も同じ段で出るので、止まっている所の段を押す
    await now.locator(".plan-stuck .plan-next-title", { hasText: "管理会社に聞く" }).click();
    check(`${label}: clicking the stuck step opens it`, await p.locator(".task-modal").waitFor({ timeout: 5_000 }).then(() => true, () => false));
    await ctx.close();
  }
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
