import { chromium } from "playwright-core";
// 19回目: モーダルでサブタスクを開き直した時、前のタスクの編集を開いた先に書き込まない。scripts/e2e/run.sh から起動する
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
const create = async (title, parentId) =>
  (await (await fetch(B + "/api/tasks", { method: "POST", headers: { ...H, "X-Actor-Id": "claude-code:r19net" }, body: JSON.stringify({ title, status: "todo", ...(parentId ? { parentId } : {}) }) })).json()).task;

const browser = await chromium.launch({ executablePath: __E2E.chromium });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await ctx.newPage();

const child = await create("R19net 子");
const grand = await create("R19net 孫", child.id);
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
// 孫の読み込みを遅らせる(開いた先の読み込みが自動保存より遅い時に起きていた)
await m.route(`**/api/tasks/${grand.id}`, async (route) => {
  if (route.request().method() === "GET") await new Promise((r) => setTimeout(r, 3000));
  await route.continue().catch(() => {});
});
await m.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), child.id);
await m.waitForTimeout(1500);
await m.locator(".title-input").last().fill("R19net 子(直した)");
await m.locator(".subtask-open", { hasText: "R19net 孫" }).last().tap();
await m.waitForTimeout(5000);
const g = (await api(`/api/tasks/${grand.id}`)).task;
const c = (await api(`/api/tasks/${child.id}`)).task;
check("modal swap: 開いた先(孫)の題名は変わらない", g.title === "R19net 孫", g.title);
check("modal swap: 直した題名は元のタスク(子)に保存する", c.title === "R19net 子(直した)", c.title);
const shown = await m.locator(".title-input").last().inputValue();
check("modal swap: 画面は孫の題名を出す", shown === "R19net 孫", shown);

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
