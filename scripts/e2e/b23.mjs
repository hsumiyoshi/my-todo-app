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
const statusOf = async (id) => (await api(`/api/tasks/${id}`)).task.status;
const browser = await chromium.launch({ executablePath: __E2E.chromium });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await ctx.newPage();
const cdp = await ctx.newCDPSession(m);
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
const rowId = async (i) => {
  const seq = Number((await m.locator(".row .task-id").nth(i).textContent()).slice(1));
  return (await api("/api/tasks?view=all")).tasks.find((t) => t.seq === seq);
};
// --- B2: one tap complete + undo
let t = await rowId(0);
const before = await m.locator(".row").count();
await m.locator(".row .status-btn").first().tap();
await m.waitForSelector(".app-toast");
await m.waitForTimeout(500);
check("B2: one tap completes", (await statusOf(t.id)) === "done");
check("B2: toast with undo", (await m.locator(".app-toast").textContent()).includes("完了にしました") && (await m.locator(".app-toast .ghost-btn").textContent()) === "取り消す");
check("B2: row removed from Todo", (await m.locator(".row").count()) === before - 1);
check("B2: no popover on tap", (await m.locator(".popover").count()) === 0);
await m.screenshot({ path: `${SP}/b2-toast.png` });
await m.locator(".app-toast .ghost-btn").tap();
await m.waitForTimeout(800);
check("B2: undo restores todo", (await statusOf(t.id)) === "todo");
// long press -> sheet
t = await rowId(await m.locator(".row").count() - 1);
await m.locator(".row .status-btn").last().scrollIntoViewIfNeeded();
const btn = await m.locator(".row .status-btn").last().boundingBox();
const x = btn.x + btn.width / 2, y = btn.y + btn.height / 2;
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
await m.waitForTimeout(700);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await m.waitForTimeout(300);
const sheet = await m.locator(".popover.status-sheet").boundingBox();
check("B2: long press opens status sheet", !!sheet);
check("B2: sheet inside viewport", sheet && sheet.y >= 0 && sheet.y + sheet.height <= 844, JSON.stringify(sheet));
check("B2: long press did not complete", (await statusOf(t.id)) === "todo");
await m.screenshot({ path: `${SP}/b2-sheet.png` });
await m.locator(".popover.status-sheet .status-grid-item", { hasText: "Doing" }).tap();
await m.waitForTimeout(800);
check("B2: sheet choice applied", (await statusOf(t.id)) === "doing");

// --- B3: SW + offline
await m.goto(`${B}/todo`);
await m.evaluate(async () => { await navigator.serviceWorker.ready; });
await m.reload(); // SW controls now; caches page + statics
await m.waitForTimeout(1500);
check("B3: SW controls page", await m.evaluate(() => !!navigator.serviceWorker.controller));
t = await rowId(0);
await ctx.setOffline(true);
await m.waitForTimeout(300);
await m.locator(".row .status-btn").first().tap();
await m.waitForTimeout(600);
check("B3: offline toast", (await m.locator(".app-toast").textContent()).includes("送信待ち"));
check("B3: banner shows pending", (await m.locator(".offline-banner").textContent()).includes("送信待ち 1件"), await m.locator(".offline-banner").textContent());
check("B3: row hidden optimistically", !(await m.locator(".row .task-id", { hasText: `#${t.seq}` }).count()));
await m.screenshot({ path: `${SP}/b3-offline.png` });
await m.reload();
await m.waitForTimeout(1500);
check("B3: offline reload shows app (not browser error)", (await m.locator(".page-header").count()) > 0);
check("B3: offline reload shows cached list", (await m.locator(".row").count()) > 0, String(await m.locator(".row").count()));
check("B3: still pending after reload", (await m.locator(".offline-banner").textContent()).includes("送信待ち 1件"));
await m.screenshot({ path: `${SP}/b3-offline-reload.png` });
check("B3: server not yet updated", (await statusOf(t.id)) === "todo");
await ctx.setOffline(false);
// #908: Chromium の通信を切るまね(setOffline)は、切ったまま読み込み直した画面で navigator.onLine を true と答え、
// 戻した時に online の知らせを出さない(本物の端末は、切れている間は false で、つながると知らせる)。
// アプリは知らせで送り直すので、本物と同じ知らせをここで出す(出さないと、15秒ごとの送り直しまで待つ)
const onLineInPage = await m.evaluate(() => navigator.onLine);
await m.evaluate(() => window.dispatchEvent(new Event("online")));
await m.waitForTimeout(2500);
check("B3: queue flushed on reconnect", (await statusOf(t.id)) === "done", `onLine in the reloaded page: ${onLineInPage}`);
check("B3: banner gone", (await m.locator(".offline-banner").count()) === 0);
// --- desktop unchanged
const d = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await d.context().request.post(`${B}/api/login`, { data: { password: __E2E.password } });
await d.goto(`${B}/todo`);
await d.waitForTimeout(1000);
t = await (async () => { const seq = Number((await d.locator(".row .task-id").first().textContent()).slice(1)); return (await api("/api/tasks?view=all")).tasks.find((x) => x.seq === seq); })();
await d.locator(".row .status-btn").first().click();
await d.waitForTimeout(300);
check("desktop: click opens popover (no quick done)", (await d.locator(".popover").count()) === 1 && (await statusOf(t.id)) === "todo");
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
