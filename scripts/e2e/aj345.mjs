import { chromium } from "playwright-core";
// AIの画面の上の分類ボタン(#338)を押すと、その分類のタスクを1行ずつ開く(#345)。
// 1行は番号・題名・短い状況・やり取りの回数。押すと、そのタスクの画面(モーダル)が開く(#1094)。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const add = async (b, ai) => (await req("POST", "/api/tasks", b, ai)).json.task;

const ai = "claude-code:aj345";
// AIの番: 2件(1件は返事を1回もらった物)。あなたの番: 報告が届いた1件。完了: 1件
const work1 = await add({ title: "AJ 作業中のタスク", status: "todo", assigneeType: "ai", assigneeId: ai });
const work2 = await add({ title: "AJ とても長い題名のタスクで、1行に収まらない時は末尾を省いて見せることを確かめるための物", status: "todo", assigneeType: "ai", assigneeId: ai });
await req("POST", `/api/tasks/${work2.id}/comments`, { text: "受け取りました" }, ai);
const rep = await add({ title: "AJ 報告が届いたタスク", status: "doing", assigneeType: "ai", assigneeId: ai }, ai);
await req("PATCH", `/api/tasks/${rep.id}`, { status: "done", report: "やった" }, ai);
// 列に出る完了は、人間が頼んだ物(AIが自分で起こした物は、選ぶ前の報告の間だけ出る)
const fin = await add({ title: "AJ 完了したタスク", status: "todo", assigneeType: "ai", assigneeId: ai });
await req("PATCH", `/api/tasks/${fin.id}`, { status: "doing" }, ai);
await req("PATCH", `/api/tasks/${fin.id}`, { status: "done", report: "終えた" }, ai);
check("setup: approve the finished one", (await req("POST", `/api/review/${fin.id}`, { action: "approve" })).status === 200);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

for (const [name, vp] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 700 }]]) {
  const ctx = await browser.newContext({ viewport: vp, ...(name === "phone" ? { isMobile: true, hasTouch: true } : {}) });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  await p.goto(`${B}/ai`);
  await p.waitForTimeout(1500);
  // スマホは列ごとのタブ。このAIのタブを選ぶ
  if (name === "phone") {
    const tab = p.locator('[role="tab"]', { hasText: "aj345" });
    if (await tab.count()) await tab.first().click();
    await p.waitForTimeout(500);
  }
  const col = p.locator(`section.ai-col:has(#ai-thread-${work1.id})`);
  check(`${name}: column found`, (await col.count()) === 1);
  const btn = (label) => col.locator(".ai-jump-item", { hasText: label });
  check(`${name}: list closed at first`, (await col.locator(".ai-jump-list").count()) === 0);

  // AIの番を開く: 2行。番号・題名・短い状況・回数が並ぶ
  await btn("AIの番").click();
  await p.waitForTimeout(300);
  const list = col.locator(".ai-jump-list");
  const rows = list.locator(".ai-jump-row");
  check(`${name}: AIの番 opens a list`, (await list.count()) === 1 && (await rows.count()) === 2, String(await rows.count()));
  check(`${name}: button says expanded`, (await btn("AIの番").getAttribute("aria-expanded")) === "true");
  const texts = await rows.allTextContents();
  check(`${name}: rows show seq, title, status and count`, texts.some((t) => t.includes(`#${work1.seq}`) && t.includes("AJ 作業中のタスク") && /受け取り待ち|受け取り済み|作業中/.test(t) && /\d+回/.test(t)), texts.join(" | "));
  check(`${name}: replied task shows 受け取り済み`, texts.some((t) => t.includes(`#${work2.seq}`) && t.includes("受け取り済み")), texts.join(" | "));
  // 長い題名は1行に収め、横にはみ出さない
  const longRow = rows.filter({ hasText: `#${work2.seq}` });
  const box = await longRow.boundingBox();
  const lh = await longRow.locator(".ai-jump-title").evaluate((e) => [e.scrollWidth > e.clientWidth, Math.round(e.getBoundingClientRect().height)]);
  check(`${name}: long title is cut to one line`, lh[0] === true && lh[1] < 30, JSON.stringify(lh));
  check(`${name}: no horizontal overflow`, (await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)) && box.x + box.width <= vp.width + 1);
  await p.screenshot({ path: `${SP}/aj345-${name}-list.png` });

  // 同じボタンをもう一度押すと閉じる。Escape でも閉じる
  await btn("AIの番").click();
  await p.waitForTimeout(200);
  check(`${name}: pressing again closes`, (await col.locator(".ai-jump-list").count()) === 0);
  await btn("AIの番").click();
  await p.waitForTimeout(200);
  await col.locator(".ai-jump-row").first().focus();
  await p.keyboard.press("Escape");
  await p.waitForTimeout(200);
  check(`${name}: Escape closes`, (await col.locator(".ai-jump-list").count()) === 0);

  // ほかの分類を押すと、一覧が替わる
  await btn("AIの番").click();
  await p.waitForTimeout(200);
  await btn("あなたの番").click();
  await p.waitForTimeout(300);
  const mine = await col.locator(".ai-jump-list .ai-jump-row").allTextContents();
  check(`${name}: あなたの番 lists the report`, mine.length === 1 && mine[0].includes(`#${rep.seq}`) && mine[0].includes("報告"), mine.join(" | "));

  // 行を押すと、そのタスクの画面(モーダル)が開く(#1094。前は下のやりとりへ飛んでいた)。一覧は開いたまま
  const modal = p.locator(".task-modal");
  await col.locator(".ai-jump-row", { hasText: `#${rep.seq}` }).click();
  await modal.waitFor({ timeout: 10_000 });
  check(`${name}: row opens the task modal`, (await modal.textContent()).includes("AJ 報告が届いたタスク"));
  check(`${name}: a one-row list shows no 前へ・次へ`, (await modal.locator(".modal-nav-at").count()) === 0);
  await modal.locator(".modal-close").click();
  await modal.waitFor({ state: "detached", timeout: 5_000 });
  check(`${name}: the list stays open after closing the modal`, (await col.locator(".ai-jump-list").count()) === 1);

  // AIの番の2行目を押すと、その行が開き、前へ・次へで同じ一覧の行へ移れる
  await btn("AIの番").click();
  await p.waitForTimeout(300);
  const aiRows = await col.locator(".ai-jump-list .ai-jump-row").allTextContents();
  await col.locator(".ai-jump-list .ai-jump-row").nth(1).click();
  await modal.waitFor({ timeout: 10_000 });
  check(`${name}: the second row opens at 2 / 2`, (await modal.locator(".modal-nav-at").textContent()) === "2 / 2", aiRows.join(" | "));
  await modal.getByRole("button", { name: "前のタスクへ" }).click();
  await p.waitForTimeout(800);
  check(`${name}: 前へ moves to the first row of the same list`, (await modal.locator(".modal-nav-at").textContent()) === "1 / 2");
  await modal.locator(".modal-close").click();
  await modal.waitFor({ state: "detached", timeout: 5_000 });

  // たたんだ「完了」の行も、モーダルで開く
  await btn("完了").click();
  await p.waitForTimeout(300);
  await col.locator(".ai-jump-row", { hasText: `#${fin.seq}` }).click();
  await modal.waitFor({ timeout: 10_000 });
  check(`${name}: a done row opens the task modal`, (await modal.textContent()).includes("AJ 完了したタスク"));
  await p.screenshot({ path: `${SP}/aj345-${name}-jump.png` });
  await ctx.close();
}

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
