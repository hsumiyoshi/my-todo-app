import { chromium } from "playwright-core";
// 15回目: 送信中の完了の取り消し。scripts/e2e/run.sh から起動する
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
  (await (await fetch(B + "/api/tasks", { method: "POST", headers: { ...H, "X-Actor-Id": "claude-code:r15net" }, body: JSON.stringify({ title, status: "todo" }) })).json()).task;
const statusOf = async (id) => (await api(`/api/tasks/${id}`)).task.status;

const browser = await chromium.launch({ executablePath: __E2E.chromium });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await ctx.newPage();

// --- 送信中(台帳には届くが応答が返らない)に完了を取り消す。行は消えず、打ち切りの後も「送信待ち」と言わない
const a = await create("R15net 送信中の取り消し");
let patches = 0;
await m.route(`**/api/tasks/${a.id}`, async (route) => {
  if (route.request().method() !== "PATCH") return route.continue();
  patches++;
  const res = await route.fetch();
  if (patches === 1) await new Promise((r) => setTimeout(r, 10_000));
  await route.fulfill({ response: res }).catch(() => {});
});
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
const row = () => m.locator(".row", { hasText: "R15net 送信中の取り消し" });
await row().locator(".status-btn").tap();
await m.waitForTimeout(500);
await m.locator(".app-toast .ghost-btn").first().tap();
await m.waitForTimeout(1500);
check("sending undo: 取り消した直後も行が見える", (await row().count()) === 1);
await m.waitForTimeout(9000);
const toast = (await m.locator(".app-toast").allTextContents()).join(" | ");
check("sending undo: 打ち切りの後に「送信待ち」の完了トーストを出さない", !toast.includes("完了は送信待ち"), toast);
await m.waitForTimeout(8000);
check("sending undo: 台帳は未完了に戻る", (await statusOf(a.id)) === "todo", await statusOf(a.id));
check("sending undo: 行は1つだけ", (await row().count()) === 1, String(await row().count()));
check("sending undo: 送信待ちは空", (await m.evaluate(() => localStorage.getItem("todo:queue"))) === null);

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
