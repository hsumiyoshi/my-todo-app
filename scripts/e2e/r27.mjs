import { chromium } from "playwright-core";
// 27回目のレビューの高の指摘(画面)を固定する。scripts/e2e/run.sh から起動する
// - 「すべての端末からログアウト」が届かなかった時は、知らせて止め、端末の送信待ちを消さない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

await p.goto(`${B}/security`);
await p.waitForTimeout(800);
// 端末に送信待ちが1件ある
await p.evaluate(() => localStorage.setItem("todo:queue", JSON.stringify([{ id: "x", patch: { title: "送信待ち" } }])));
let asked = "";
p.on("dialog", (d) => {
  asked = d.message();
  void d.accept();
});
// 圏外で押す
await p.route("**/api/login", (r) => (r.request().method() === "DELETE" ? r.abort() : r.continue()));
await p.getByRole("button", { name: "すべての端末からログアウト" }).click();
await p.waitForTimeout(800);
check("logout-all: the confirm tells how many queued changes will be lost", asked.includes("送信待ちの操作 1件"), asked);
check("logout-all: stays on the page when the request fails", new URL(p.url()).pathname === "/security", p.url());
check("logout-all: says it failed", ((await p.locator(".security-error").textContent().catch(() => "")) ?? "").includes("ログアウトできませんでした"));
check("logout-all: keeps the queued changes", (await p.evaluate(() => localStorage.getItem("todo:queue"))) !== null);
const home = await ctx.request.get(`${B}/api/tasks?view=today`);
check("logout-all: the session is still valid", home.status() === 200, String(home.status()));

// つながってから押すと、ログアウトしてログイン画面へ移る
await p.unroute("**/api/login");
await p.getByRole("button", { name: "すべての端末からログアウト" }).click();
await p.waitForURL("**/login", { timeout: 5000 }).catch(() => {});
check("logout-all: logs out once the request goes through", new URL(p.url()).pathname === "/login", p.url());
check("logout-all: clears the device copy after logging out", (await p.evaluate(() => localStorage.getItem("todo:queue"))) === null);
const after = await ctx.request.get(`${B}/api/tasks?view=today`);
check("logout-all: the old session no longer works", after.status() === 401, String(after.status()));
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
