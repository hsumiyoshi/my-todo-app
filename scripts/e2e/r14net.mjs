import { chromium } from "playwright-core";
// 14回目: 遅い回線での取り消しの重ね。scripts/e2e/run.sh から起動する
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
  (await (await fetch(B + "/api/tasks", { method: "POST", headers: { ...H, "X-Actor-Id": "claude-code:r14net" }, body: JSON.stringify({ title, status: "todo" }) })).json()).task;
const statusOf = async (id) => (await api(`/api/tasks/${id}`)).task.status;

const browser = await chromium.launch({ executablePath: __E2E.chromium });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await ctx.newPage();

// --- 1. 完了 → 取り消す → 完了 → 取り消す を続けて押しても、最後は未完了に戻る
// (2回目の取り消しが、取り消しの印の付いた1件目に当たり、2回目の完了が台帳に残っていた)
const a = await create("R14net 二度の取り消し");
// 要求が5秒遅れて台帳に届く回線
await m.route(`**/api/tasks/${a.id}`, async (route) => {
  if (route.request().method() !== "PATCH") return route.continue();
  await new Promise((r) => setTimeout(r, 5000));
  await route.continue().catch(() => {});
});
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
const row = () => m.locator(".row", { hasText: "R14net 二度の取り消し" });
for (let i = 0; i < 2; i++) {
  await row().locator(".status-btn").tap();
  await m.waitForTimeout(500);
  await m.locator(".app-toast .ghost-btn").first().tap();
  await m.waitForTimeout(700);
}
await m.waitForTimeout(25_000);
check("double undo: 台帳は未完了に戻る", (await statusOf(a.id)) === "todo", await statusOf(a.id));
check("double undo: 送信待ちは空になる", (await m.evaluate(() => localStorage.getItem("todo:queue"))) === null);
await m.unroute(`**/api/tasks/${a.id}`);

// --- 2. 送り終えた完了を圏外で取り消すと、行は一覧に戻って見える(戻しの更新を送るまで、どこにも出なかった)
const b = await create("R14net 圏外の取り消し");
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
await m.locator(".row", { hasText: "R14net 圏外の取り消し" }).locator(".status-btn").tap();
await m.waitForTimeout(1500);
check("offline undo: 完了は届いている", (await statusOf(b.id)) === "done");
await ctx.setOffline(true);
await m.locator(".app-toast .ghost-btn").first().tap();
await m.waitForTimeout(1500);
check("offline undo: 行が一覧に戻る", (await m.locator(".row", { hasText: "R14net 圏外の取り消し" }).count()) === 1);
await ctx.setOffline(false);
await m.evaluate(() => window.dispatchEvent(new Event("online")));
await m.waitForTimeout(3000);
check("offline undo: つながったら台帳も戻る", (await statusOf(b.id)) === "todo", await statusOf(b.id));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
