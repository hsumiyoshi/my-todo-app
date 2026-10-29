import { chromium } from "playwright-core";
import Database from "better-sqlite3";
// E2E テスト(リポジトリ外から取り込んだ物)。scripts/e2e/run.sh から起動する。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN / E2E_DB(直接書き換える物だけ)
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  db: process.env.E2E_DB ?? "",
  out: new URL("./out", import.meta.url).pathname,
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
const SP = __E2E.out;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: __E2E.password }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined }); return r.json().catch(() => null); };
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString("sv-SE"); };
const get = async (id) => (await req("GET", `/api/tasks/${id}`)).task;
// data
for (let i = 0; i < 9; i++) await req("POST", "/api/tasks", { title: `R3 いつでも${i}`, status: "todo" });
// 「来週」= 今週の終わり(次の日曜)の翌日から7日間。今日の曜日に関係なく必ず来週に入る日を選ぶ
const dow = new Date().getDay();
const toSunday = (7 - dow) % 7;
const nw = (await req("POST", "/api/tasks", { title: "R3 来週の物", status: "todo", scheduledDate: day(toSunday + 3) })).task;
// 停滞レーダー用に古いInboxを作る
const oldInbox = (await req("POST", "/api/tasks", { title: "R3 古いInbox" })).task;
{
  const db = new Database(__E2E.db);
  const d10 = new Date(Date.now() - 10 * 86400000).toISOString();
  db.prepare("UPDATE tasks SET created_at=?, updated_at=? WHERE id=?").run(d10, d10, oldInbox.id);
  db.close();
}
const waitDated = (await req("POST", "/api/tasks", { title: "R3 日付付き他者待ち", status: "waiting_ext", waitingFor: "相手", scheduledDate: day(3) })).task;
const prio = (await req("POST", "/api/tasks", { title: "R3 優先度P1", status: "todo", priority: 1, scheduledDate: day(0) })).task;
const overdueT = (await req("POST", "/api/tasks", { title: "R3 締切超過", status: "todo", dueDate: day(-2) })).task;

const browser = await chromium.launch({ executablePath: __E2E.chromium });
const d = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await d.context().request.post(`${B}/api/login`, { data: { password: __E2E.password } });
await d.goto(`${B}/`);
await d.waitForTimeout(1500);
const heads = await d.locator(".horizon-head").evaluateAll((els) => els.map((e) => ({ t: e.firstChild.textContent, exp: e.getAttribute("aria-expanded") })));
check("home: 来週 group exists", heads.some((h) => h.t === "来週"), JSON.stringify(heads));
// 待ちは一番下なので既定で開く(畳むと、待ちにしたタスクが消えたように見えた。#237)
check("home: 待ち open by default", heads.find((h) => h.t === "待ち")?.exp === "true");
const groupOf = (title) => d.evaluate((title) => { for (const g of document.querySelectorAll(".horizon-group")) { if ([...g.querySelectorAll(".row-title")].some((e) => e.textContent.startsWith(title))) return g.querySelector(".horizon-head").firstChild.textContent; } return null; }, title);
check("home: next-week item in 来週", (await groupOf("R3 来週の物")) === "来週");
check("home: dated waiting goes to 待ち", (await groupOf("R3 日付付き他者待ち")) === "待ち");
await d.locator(".horizon-head", { hasText: "待ち" }).click();
await d.waitForTimeout(200);
await d.reload();
await d.waitForTimeout(1500);
check("home: collapse state persists", (await d.locator(".horizon-head", { hasText: "待ち" }).getAttribute("aria-expanded")) === "false");
await d.locator(".horizon-head", { hasText: "待ち" }).click();
await d.waitForTimeout(200);
// 日付なしは畳まずに全部出す(#203。前は7件で畳んでいた)
const anyRows = await d.locator(".horizon-group", { has: d.locator(".horizon-head", { hasText: "日付なし" }) }).locator(".row").count();
check("home: 日付なし shows all", anyRows >= 9, String(anyRows));
check("home: radar is one-line summary", (await d.locator(".radar-summary").count()) === 1 && (await d.locator(".radar-item").count()) === 0);
await d.locator(".radar-summary").click();
await d.waitForTimeout(200);
check("home: radar expands by bundle", (await d.locator(".radar-bundle-head").count()) >= 1);
await d.screenshot({ path: `${SP}/r3-home.png` });
// desktop popover has no 判断待ち
await d.locator(".row .status-btn").first().click();
await d.waitForTimeout(200);
const items = await d.locator(".popover .status-grid-item, .popover .status-more-item").allTextContents();
check("popover: no 判断待ち", !items.some((t) => t.includes("判断待ち")), JSON.stringify(items));
await d.keyboard.press("Escape");
// desktop x key → undo toast
await d.goto(`${B}/todo`);
await d.waitForTimeout(1200);
await d.locator(".row", { hasText: "R3 いつでも0" }).first().click({ position: { x: 600, y: 10 } });
await d.waitForTimeout(300);
await d.keyboard.press("Escape");
await d.keyboard.press("x");
await d.waitForTimeout(800);
check("desktop x: completion toast with undo", (await d.locator(".app-toast", { hasText: "完了にしました" }).count()) === 1 && (await d.locator(".app-toast .ghost-btn", { hasText: "取り消す" }).count()) >= 1);
check("todo page: no view mode switch", (await d.locator(".page-header .seg-control").count()) === 0);
// quick add 開く opens modal on same page
await d.locator(".quick-add input").first().fill("R3 開くテスト");
await d.locator(".quick-add input").first().press("Enter");
await d.waitForTimeout(800);
await d.locator(".app-toast .ghost-btn", { hasText: "開く" }).click();
await d.waitForTimeout(800);
check("開く: modal on same page", d.url().endsWith("/todo") && (await d.locator(".modal-panel").count()) === 1, d.url());
await d.keyboard.press("Escape");
await d.waitForTimeout(300);
// bell tabs
await d.locator(".page-header .bell-btn").click();
await d.waitForTimeout(300);
// 右端の「閉じる」(#209)はタブではないので数えない
const tabs = await d.locator('.attention-tabs button[role="tab"]').allTextContents();
check("bell: close button", (await d.locator(".attention-tabs .attention-close").count()) === 1);
check("bell: two tabs 質問/履歴", tabs.length === 2 && tabs[0].startsWith("質問") && tabs[1].startsWith("履歴"), JSON.stringify(tabs));
await d.keyboard.press("Escape");
check("sidebar: timeline link & push toggle area", (await d.locator('.sidebar a[href="/timeline"]').count()) === 1 && (await d.locator(".sidebar-push").count()) === 1);
await d.goto(`${B}/timeline`);
await d.waitForTimeout(1200);
check("timeline page renders", (await d.locator(".view-title").textContent()) === "タイムライン" && (await d.locator(".timeline, .tl-grid, [class*=timeline]").count()) > 0);
for (const path of ["/process", "/stats"]) {
  await d.goto(B + path);
  await d.waitForTimeout(1000);
  check(`bell on ${path}`, (await d.locator(".page-header .bell-btn").count()) === 1);
}
await d.goto(`${B}/tasks/${prio.id}`);
await d.waitForTimeout(1200);
check("task page: back + bell", (await d.locator(".back-btn").count()) === 1 && (await d.locator(".page-header .bell-btn").count()) === 1);
// weekly step 3(締切超過・持ち越し): four buttons
await d.goto(`${B}/weekly?step=2`);
await d.waitForTimeout(1500);
const wbtns = await d.locator(".weekly-actions .btn").allTextContents();
check("weekly step2: 4 actions", wbtns.length === 4, JSON.stringify(wbtns));
for (let i = 0; i < 40; i++) {
  const t = await d.locator(".weekly-card .weekly-title").textContent({ timeout: 3000 }).catch(() => "");
  if (!t || t.includes("R3 締切超過")) break;
  await d.keyboard.press("1");
  // 次のカードに切り替わるまで待つ(切り替わる前に読むと、次のカードに誤って押してしまう)
  for (let k = 0; k < 30; k++) {
    await d.waitForTimeout(100);
    const now = await d.locator(".weekly-card .weekly-title").textContent({ timeout: 500 }).catch(() => "");
    if (now !== t) break;
  }
  await d.waitForTimeout(800);
}
await d.locator(".weekly-date input").fill(day(6));
// 26回目: カードが替わってから0.7秒は判断の押下を捨てる。人の間合いで押す
await d.waitForTimeout(800);
await d.locator(".weekly-actions .btn", { hasText: "日付を決め直す" }).click();
await d.waitForTimeout(800);
const ot = await get(overdueT.id);
check("weekly: 日付を決め直す moves sched and passed due", ot.scheduledDate === day(6) && ot.dueDate === day(6), JSON.stringify([ot.scheduledDate, ot.dueDate]));

// mobile
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await ctx.newPage();
const cdp = await ctx.newCDPSession(m);
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
// priority chip read-only on touch
const prow = m.locator(".row", { hasText: "R3 優先度P1" });
await prow.scrollIntoViewIfNeeded();
await prow.locator(".prio-chip").tap();
await m.waitForTimeout(600);
check("touch: prio chip tap doesn't clear", (await get(prio.id)).priority === 1);
await m.keyboard.press("Escape");
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
// long press sheet
const bb = await m.locator(".row .status-btn").first().boundingBox();
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: bb.x + 15, y: bb.y + 15 }] });
await m.waitForTimeout(650);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await m.waitForTimeout(300);
const sheetItems = await m.locator(".status-sheet .status-grid-item, .status-sheet .status-more-item").allTextContents();
check("sheet: no 判断待ち / Inbox", !sheetItems.some((t) => t.includes("判断待ち") || t.includes("Inbox")), JSON.stringify(sheetItems));
const datesY = (await m.locator(".status-sheet-dates").boundingBox()).y;
const lastItemY = (await m.locator(".status-sheet .status-more-item").last().boundingBox()).y;
check("sheet: date row at bottom", datesY > lastItemY);
await m.screenshot({ path: `${SP}/r3-sheet.png` });
await m.touchscreen.tap(195, 100);
await m.waitForTimeout(300);
// double tap guard + title toast
const before = (await req("GET", "/api/tasks?status=done")).tasks.length;
const firstTitle = await m.locator(".row .row-title").first().textContent();
await m.locator(".row .status-btn").first().tap();
await m.waitForTimeout(80);
await m.locator(".row .status-btn").first().tap();
await m.waitForTimeout(900);
const after = (await req("GET", "/api/tasks?status=done")).tasks.length;
check("guard: quick double tap completes one", after - before === 1, `${before}->${after}`);
check("toast: shows title", (await m.locator(".app-toast").first().textContent()).includes(firstTitle.slice(0, 8)), await m.locator(".app-toast").first().textContent());
await m.goto(`${B}/`);
await m.waitForTimeout(1500);
await m.screenshot({ path: `${SP}/r3-home-mobile.png`, fullPage: true });
const h = await m.evaluate(() => document.documentElement.scrollHeight);
console.log("mobile home height", h);
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
