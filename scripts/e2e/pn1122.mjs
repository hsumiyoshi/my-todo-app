import { chromium } from "playwright-core";
// #1122 の C: 計画の現在地。ホームの「走っている計画」に、止まっている段(誰の何を待っているか)と、最後に動いた日を出す。
// #1524 で、カードは「今の1件」と「その次」になった。止まっている段は、頭の札(「管理会社の返事待ち」)で分かる。
// 動きなしの札は、今日動いた計画には出さない。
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

/** ホームの計画を全部出す(#1776: 上に3つまで出し、残りは1行にたたむ) */
const openPlans = async (page) => {
  const card = page.locator(".goals-card.strong");
  await card.locator(".mile-week").waitFor({ timeout: 15_000 });
  for (const f of await card.locator('.mile-fold[aria-expanded="false"]').elementHandles()) await f.click();
  return card;
};
/** 計画の名前を押し、今の1件と段の一覧を開く。返すのは計画の行 */
const openPlan = async (page, key) => {
  const row = page.locator(`.goals-card.strong li[data-plan="${key}"]`);
  const name = row.locator("button.mile-plan-name");
  await name.waitFor({ timeout: 10_000 });
  if ((await name.getAttribute("aria-expanded")) !== "true") await name.click();
  await row.locator(".mile-inside").waitFor({ timeout: 10_000 });
  return row;
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const [label, options] of [
    ["pc", { viewport: { width: 1280, height: 900 } }],
    ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }],
  ]) {
    const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...options });
    // #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
    await ctx.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(`${B}/`);
    // 計画は今週の目標の欄(#1776)。名前を押すと、今の1件と段の一覧が開く
    const strip = await openPlans(p);
    const row = strip.locator("li[data-plan]", { hasText: "PN1122 引っ越しの準備" });
    check(`${label}: the plan is listed`, await row.waitFor({ timeout: 5_000 }).then(() => true, () => false));
    await openPlan(p, parent.id);
    // 今の1件(#1524)
    const now = row.locator(".plan-cur");
    const text = (await now.textContent().catch(() => "")) ?? "";
    check(`${label}: it shows where the plan is stuck and on whom`, text.startsWith("管理会社の返事待ち") && text.includes("管理会社に聞く"), text);
    check(`${label}: a plan that moved today shows no idle tag`, !text.includes("動きなし") && (await now.locator(".plan-idle").count()) === 0, text);
    check(`${label}: the next step is in the list once, not in the current line`, (await row.locator(".plan-steps .plan-step", { hasText: "PN1122 荷物を減らす" }).count()) === 1 && !text.includes("荷物を減らす"), text);
    const fits = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    check(`${label}: no sideways scroll`, fits);
    await now.scrollIntoViewIfNeeded().catch(() => {});
    await p.screenshot({ path: `${SP}/pn1122-${label}.png` });
    // 段の一覧を開くと、止まっている段に誰の番かが付く(#1524)
    const stepRow = row.locator(".plan-steps .plan-step", { hasText: "PN1122 管理会社に聞く" });
    check(`${label}: the step list marks the waiting step`, ((await stepRow.locator(".plan-step-turn").textContent().catch(() => "")) ?? "") === "管理会社の返事待ち");
    // 今の1件を押すと開く
    await now.locator(".plan-cur-title", { hasText: "管理会社に聞く" }).click();
    check(`${label}: clicking the stuck step opens it`, await p.locator(".task-modal").waitFor({ timeout: 5_000 }).then(() => true, () => false));
    await ctx.close();
  }
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
