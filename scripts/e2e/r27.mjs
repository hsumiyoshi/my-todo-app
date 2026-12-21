import { chromium } from "playwright-core";
// 27回目のレビューの高の指摘(画面)を固定する。scripts/e2e/run.sh から起動する
// - 日付の点検で続けて押した2回目は、上がってきた次の行に当てない
// - 「すべての端末からログアウト」が届かなかった時は、知らせて止め、端末の送信待ちを消さない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
// #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
await ctx.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

// 日付の点検: やる日を押すと行が消えて次の行が同じ所へ上がる。続けて押した2回目は捨てる
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = (m, path, body) => fetch(`${B}${path}`, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
for (const n of [1, 2, 3]) await req("POST", "/api/tasks", { title: `R27 点検 ${n}`, status: "todo", dueDate: day(40 + n) });
// 予定日の付いた行を数える(2回目が上がってきた別の行に当たると、2件に増える)
const scheduled = async () => ((await (await req("GET", "/api/tasks?view=horizon")).json()).tasks ?? []).filter((t) => t.scheduledDate).map((t) => t.id);
const before = new Set(await scheduled());
await p.goto(`${B}/`);
await p.waitForTimeout(1500);
await p.locator(".date-check-item.dueOnly").click();
// 絞った直後は並びが替わるので、押下を受け付けるまで待つ(useSettleGuard の 0.7秒)
await p.waitForTimeout(1200);
const first = p.locator(".row-wrap", { hasText: "R27 点検 1" }).locator(".pick-do button", { hasText: "明日" });
await first.scrollIntoViewIfNeeded();
await p.waitForTimeout(300);
const box = await first.boundingBox();
await first.click();
await p.waitForTimeout(250);
// 同じ所をもう一度押す(行が消え、次の行の「明日」がここへ上がっている)
await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
await p.waitForTimeout(1500);
const moved = (await scheduled()).filter((id) => !before.has(id));
check("date check: a quick second tap does not move the next row", moved.length === 1, `${moved.length} rows moved`);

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
// 画面の端末のクッキーで、台帳がまだ受け付けるかを見る
const deviceCookie = async () => (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const home = await fetch(`${B}/api/tasks?view=today`, { headers: { Cookie: await deviceCookie() } });
check("logout-all: the session is still valid", home.status === 200, String(home.status));
const oldCookie = await deviceCookie();

// つながってから押すと、ログアウトしてログイン画面へ移る
await p.unroute("**/api/login");
await p.getByRole("button", { name: "すべての端末からログアウト" }).click();
await p.waitForURL("**/login", { timeout: 5000 }).catch(() => {});
check("logout-all: logs out once the request goes through", new URL(p.url()).pathname === "/login", p.url());
check("logout-all: clears the device copy after logging out", (await p.evaluate(() => localStorage.getItem("todo:queue"))) === null);
const after = await fetch(`${B}/api/tasks?view=today`, { headers: { Cookie: oldCookie } });
check("logout-all: the old session no longer works", after.status === 401, String(after.status));
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
