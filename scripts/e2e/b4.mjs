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
const SP = __E2E.out;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const api = async (path) => (await fetch(B + path, { headers: { Authorization: `Bearer ${__E2E.token}` } })).json();
const get = async (id) => (await api(`/api/tasks/${id}`)).task;
const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = fmt(new Date());
const inbox = (await api("/api/tasks?status=inbox")).tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const browser = await chromium.launch({ executablePath: __E2E.chromium });
const d = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await d.context().request.post(`${B}/api/login`, { data: { password: __E2E.password } });
await d.goto(`${B}/`);
await d.waitForTimeout(1200);
// #1781: 「要対応」の行をやめた。Inbox の数は、左のメニューに出る
check("horizon has no attention strip; the menu counts the inbox", (await d.locator(".attention-strip").count()) === 0 && (await d.locator('.sidebar a[href="/inbox"] .nav-count').textContent()) === String(inbox.length));
const horizonIds = await d.locator(".horizon-group .task-id").allTextContents();
// #203: Inbox もホームに出す(日付の無い物は「日付なし」の欄の、決めた物の後ろ)
check("horizon shows inbox tasks", inbox.every((t) => horizonIds.includes(`#${t.seq}`)));
await d.goto(`${B}/inbox`);
await d.waitForTimeout(800);
check("inbox page has 整理する", await d.locator(".process-start").isVisible());
await d.locator(".process-start").click();
await d.waitForURL(`${B}/process`);
await d.waitForSelector(".process-card");
check("process shows oldest first", (await d.locator(".process-card .task-id").textContent()) === `#${inbox[0].seq}`);
// 26回目: カードが替わってから0.7秒は判断の押下を捨てる(連打で次のカードを片付けない)。人の間合いで押す
const settle = () => d.waitForTimeout(800);
// 1: today with title rewrite
await d.locator(".process-title").fill(inbox[0].title + "(電話する)");
await d.locator("body").click({ position: { x: 5, y: 5 } });
await d.keyboard.press("1");
await d.waitForTimeout(600);
let t = await get(inbox[0].id);
check("1 → todo + scheduled today + title rewritten", t.status === "todo" && t.scheduledDate === today && t.title.endsWith("(電話する)"), JSON.stringify([t.status, t.scheduledDate, t.title]));
// 4: AI with acceptance(8回目以降: 最初の「AIへ」で受け入れ条件の欄が出て、もう一度押すと移す)
await settle();
await d.locator(".process-actions .btn", { hasText: "AIへ" }).click();
await d.waitForTimeout(200);
check("4 first press asks acceptance", (await d.locator(".process-fields textarea").count()) === 1 && (await get(inbox[1].id)).status === "inbox");
await d.locator(".process-fields textarea").fill("請求額をスクショで添付");
await d.locator(".process-actions .btn", { hasText: "AIへ" }).click();
await d.waitForTimeout(600);
t = await get(inbox[1].id);
check("4 → AI todo with acceptance", t.status === "todo" && t.assigneeType === "ai" && t.acceptance === "請求額をスクショで添付", JSON.stringify([t.status, t.assigneeType, t.acceptance]));
// 4 without acceptance is allowed(空のまま2回押す)
await settle();
await d.locator(".process-actions .btn", { hasText: "AIへ" }).click();
await d.waitForTimeout(200);
await d.locator(".process-actions .btn", { hasText: "AIへ" }).click();
await d.waitForTimeout(600);
t = await get(inbox[2].id);
check("AI without acceptance allowed", t.status === "todo" && t.assigneeType === "ai");
// 5 without waitingFor -> 1回目は欄を出す。空のまま2回目 -> 拒否
await settle();
await d.keyboard.press("5");
await d.waitForTimeout(300);
check("5 first press asks waitingFor", (await d.locator(".process-fields input").count()) === 1 && (await get(inbox[3].id)).status === "inbox");
await d.locator(".process-actions .btn", { hasText: "待ち" }).click();
await d.waitForTimeout(400);
// 前の振り分けの取り消しのトースト(#215)と並ぶので、文で探す
check("5 needs waitingFor", (await d.locator(".app-toast", { hasText: "誰の何を待つか" }).count()) === 1 && (await get(inbox[3].id)).status === "inbox");
await d.locator(".process-fields input").fill("大家さんの返事");
await d.locator(".process-actions .btn", { hasText: "待ち" }).click();
await d.waitForTimeout(600);
t = await get(inbox[3].id);
// 24回目: 他者待ちは「Todo + 待ち相手」で持つ
check("5 → 待ち(Todo + 待ち相手)", t.status === "todo" && t.waitingFor === "大家さんの返事");
await d.keyboard.press("s");
await d.waitForTimeout(200);
check("s skips", (await d.locator(".process-card .task-id").textContent()) === `#${inbox[5].seq}` && (await get(inbox[4].id)).status === "inbox");
await settle();
await d.keyboard.press("6");
await d.waitForTimeout(600);
check("6 → done", (await get(inbox[5].id)).status === "done");
await d.screenshot({ path: `${SP}/b4-desktop.png` });
// mobile
const m = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
await m.context().request.post(`${B}/api/login`, { data: { password: __E2E.password } });
await m.goto(`${B}/process`);
await m.waitForSelector(".process-card");
await m.screenshot({ path: `${SP}/b4-mobile.png`, fullPage: true });
const btns = await m.locator(".process-actions .btn").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
check("mobile buttons ≥44px", btns.every((h) => h >= 44), JSON.stringify(btns));
// 画面下のタブ(#566): 4つのタブに無い画面では、メニューのタブを今いる場所として光らせる。判断のボタンはタブより上に置く
check("mobile menu tab is lit", (await m.locator(".tabbar .status-fab.active").count()) === 1);
const tabTop = (await m.locator(".tabbar").boundingBox()).y;
const actions = await m.locator(".process-actions").boundingBox();
check("mobile decision buttons sit above the tab bar", actions.y + actions.height <= tabTop, JSON.stringify({ actions, tabTop }));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
