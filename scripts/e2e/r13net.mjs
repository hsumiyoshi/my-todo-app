import { chromium } from "playwright-core";
// 13回目: 送信を1本の列にまとめた後の順序。遅い回線(台帳には届くが応答が返らない)で、
// 先に始めた操作の打ち切りが、後の操作を上書きしないことを確かめる。scripts/e2e/run.sh から起動する
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const H = { Authorization: `Bearer ${__E2E.token}`, "content-type": "application/json" };
const api = async (path) => (await fetch(B + path, { headers: H })).json();
const create = async (title) =>
  (await (await fetch(B + "/api/tasks", { method: "POST", headers: { ...H, "X-Actor-Id": "claude-code:r13net" }, body: JSON.stringify({ title, status: "todo" }) })).json()).task;
const statusOf = async (id) => (await api(`/api/tasks/${id}`)).task.status;
// 最初の PATCH だけ、台帳には届くが応答を10秒返さない
const slowFirst = async (page, id) => {
  let n = 0;
  await page.route(`**/api/tasks/${id}`, async (route) => {
    if (route.request().method() !== "PATCH" || n++ > 0) return route.continue();
    const res = await route.fetch();
    await new Promise((r) => setTimeout(r, 10_000));
    await route.fulfill({ response: res }).catch(() => {});
  });
};

const browser = await chromium.launch({ executablePath: __E2E.chromium });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });

// --- 1. 詳細の保存が打ち切られても、後で一覧から付けた完了を上書きしない
const a = await create("R13net 詳細と一覧");
const detail = await ctx.newPage();
await slowFirst(detail, a.id);
await detail.goto(`${B}/tasks/${a.id}`);
await detail.waitForTimeout(1200);
await detail.locator(".detail-panel .meta-chip, .status-picker .meta-chip").first().click();
await detail.locator(".status-grid-item", { hasText: "Doing" }).first().click();
await detail.waitForTimeout(1500);
const list = await ctx.newPage();
// 詳細で作業中にした物は、台帳には届いている(応答だけ返らない)ので作業中の一覧に出る
await list.goto(`${B}/doing`);
await list.waitForTimeout(1200);
const row = list.locator(".row", { hasText: "R13net 詳細と一覧" });
await row.locator(".status-btn").tap();
await list.waitForTimeout(16_000);
check("detail→list: 最後に付けた完了が残る", (await statusOf(a.id)) === "done", await statusOf(a.id));
check("detail→list: 送信待ちは空になる", (await list.evaluate(() => localStorage.getItem("todo:queue"))) === null);
await detail.close();

// --- 2. 一覧の移動が打ち切られても、その後の完了を上書きしない。移動のトーストは応答を待たずに出る
const b = await create("R13net 移動と完了");
await list.goto(`${B}/todo`);
await list.waitForTimeout(1200);
await slowFirst(list, b.id);
const cdp = await ctx.newCDPSession(list);
// 一覧は「やる順」に並ぶので、足したばかりの行は下の方に出る(#644)。指で押す前に、画面の中まで送る
const moveBtn = list.locator(".row", { hasText: "R13net 移動と完了" }).locator(".status-btn");
await moveBtn.scrollIntoViewIfNeeded();
const btn = await moveBtn.boundingBox();
const x = btn.x + btn.width / 2, y = btn.y + btn.height / 2;
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
await list.waitForTimeout(700);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await list.waitForTimeout(300);
await list.locator(".popover.status-sheet .status-grid-item", { hasText: "Doing" }).tap();
await list.waitForTimeout(1500);
const toast = (await list.locator(".app-toast").first().textContent().catch(() => "")) ?? "";
check("move: 応答を待たずにトーストが出る", toast.includes("移しました"), toast);
// 作業中へ移した行は Todo の一覧から消えるので、作業中の一覧で完了にする
await list.goto(`${B}/doing`);
await list.waitForTimeout(1200);
await list.locator(".row", { hasText: "R13net 移動と完了" }).locator(".status-btn").tap();
await list.waitForTimeout(16_000);
check("move→complete: 最後に付けた完了が残る", (await statusOf(b.id)) === "done", await statusOf(b.id));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
