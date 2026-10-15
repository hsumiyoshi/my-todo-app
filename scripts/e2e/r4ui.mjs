import { chromium } from "playwright-core";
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
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: __E2E.password }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined }); return r.json().catch(() => null); };
const find = async (title) => (await req("GET", "/api/tasks?view=all")).tasks.find((t) => t.title.startsWith(title));
const today = new Date().toLocaleDateString("sv-SE");
const browser = await chromium.launch({ executablePath: __E2E.chromium });

// デスクトップ: 締切超過の行で「今日」→ 締切も今日に揃い、今日グループへ。取り消しで元に戻る
const d = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await d.context().request.post(`${B}/api/login`, { data: { password: __E2E.password } });
await d.goto(`${B}/`);
await d.waitForTimeout(1200);
const before = await find("引越し見積り");
const row = d.locator(".row", { hasText: "引越し見積り" });
await row.hover();
await row.locator(".resched button", { hasText: "今日" }).click();
await d.waitForTimeout(900);
const toast = await d.locator(".app-toast").first().textContent();
check("resched toast names group and due change", toast.includes("「今日」") && toast.includes("締切も変更"), toast);
let after = await find("引越し見積り");
check("due follows to today", after.dueDate === today && after.scheduledDate === today, JSON.stringify([after.scheduledDate, after.dueDate]));
const groupOf = (title) => d.evaluate((title) => { for (const g of document.querySelectorAll(".horizon-group")) { if ([...g.querySelectorAll(".row-title")].some((e) => e.textContent.startsWith(title))) return g.querySelector(".horizon-head").firstChild.textContent; } return null; }, title);
check("row moved to 今日 group", (await groupOf("引越し見積り")) === "今日");
const act = await req("GET", `/api/tasks/${after.id}`);
// 8回目以降: 📅 の記録は更新と同時に台帳が残す(画面のタイマーに頼ると、iOS が PWA を止めた時に欠ける)
const notes = (activity) => activity.filter((a) => a.action === "comment" && String(a.detail).includes("📅")).map((a) => JSON.parse(a.detail).text);
check("📅 note recorded with the change", notes(act.activity).some((t) => t.includes("締切を")), JSON.stringify(notes(act.activity)));
await d.locator(".app-toast .ghost-btn", { hasText: "取り消す" }).click();
await d.waitForTimeout(900);
after = await find("引越し見積り");
check("undo restores dates", after.dueDate === before.dueDate && after.scheduledDate === before.scheduledDate, JSON.stringify([after.scheduledDate, after.dueDate]));
// 取り消しも記録する(履歴の最新の📅が実際の締切と食い違わない)
const act2 = await req("GET", `/api/tasks/${after.id}`);
check("undo is recorded as the latest 📅 note", (notes(act2.activity)[0] ?? "").includes("取り消した"), JSON.stringify(notes(act2.activity)));
// サブタスクに親(計画)の名前と何段目か(#227 で「↳ #番号」から「↳ 計画名 2/3」にした)
const sub = d.locator(".row", { hasText: "閾値と速度判定を決める" });
if (await sub.count()) check("subtask shows parent ref", /↳ \S.*\d+\/\d+/.test(await sub.locator(".parent-ref").textContent()), await sub.locator(".parent-ref").textContent());
else console.log("SKIP subtask not on home");

// モバイル: 長押しシートの +1w で行き先トースト
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await mctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await mctx.newPage();
await m.goto(`${B}/`);
await m.waitForTimeout(1200);
const target = m.locator(".row", { hasText: "図書館の本を返す" });
// 画面の下端に寄せると、固定の「ホライズン」ボタンの裏になって長押しがそちらに当たる。中央へ寄せる
await target.evaluate((e) => e.scrollIntoView({ block: "center" }));
await m.waitForTimeout(300);
const bb = await target.locator(".status-btn").boundingBox();
const cdp = await mctx.newCDPSession(m);
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: bb.x + 15, y: bb.y + 15 }] });
await m.waitForTimeout(650);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await m.waitForTimeout(400);
await m.locator(".status-sheet-dates button", { hasText: "+1w" }).tap();
await m.waitForTimeout(900);
const mt = await m.locator(".app-toast").first().textContent();
check("mobile sheet +1w toast names destination", /「(今週|来週)」へ移しました/.test(mt), mt);
// ログイン画面: 上に大きな空白を作らない
const lp = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true })).newPage();
await lp.goto(`${B}/login`);
await lp.waitForTimeout(500);
const lb = await lp.locator(".login-card").boundingBox();
check("login card near top on mobile", lb.y < 160, `y=${lb.y}`);
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
