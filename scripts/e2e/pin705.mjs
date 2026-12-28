import { chromium } from "playwright-core";
// #705: ピン留め。詳細の「ピン」で一時の作業台に置き、ホライズンの「今日やる」の下・スマホのメニュー・PCのサイドバーから開く。
// 状態・担当・やる日は変えない。外すと列から消え、完了すると列から消える。AIは付け外しできない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};

const mine = (await req("POST", "/api/tasks", { title: "PIN705 見積りの返事を書く", status: "todo", scheduledDate: "2026-12-01" })).json.task;
const ais = (await req("POST", "/api/tasks", { title: "PIN705 AIに頼んだ下調べ", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" })).json.task;
const before = (await req("GET", `/api/tasks/${mine.id}`)).json.task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
p.on("dialog", (d) => void d.accept());

// ピンが無い間は、ホライズンに列を出さない
await p.goto(`${B}/`);
await p.locator(".page-header").waitFor({ timeout: 10_000 });
// 12/1 の物は畳んだ「それ以降」に入るので、欄の見出しが出るまで待つ
await p.locator(".horizon-head").first().waitFor({ timeout: 10_000 });
check("no pin strip while nothing is pinned", (await p.locator(".pin-strip").count()) === 0);

// 詳細の上の段の「ピン」で置く
await p.goto(`${B}/tasks/${mine.id}`);
const toggle = p.locator(".modal-head .pin-toggle");
await toggle.waitFor({ timeout: 10_000 });
check("the detail header has a pin button that starts off", ((await toggle.textContent()) ?? "").trim() === "ピン" && (await toggle.getAttribute("aria-pressed")) === "false");
const tb = await toggle.boundingBox();
check("the pin button is big enough to tap", !!tb && tb.height >= 30, JSON.stringify(tb));
// 遅い回線でも、押した時にすぐ切り替わる(返事を待たない)。PATCH を1.5秒止めて確かめる
const slow = async (route) => {
  if (route.request().method() !== "PATCH") return route.continue();
  await new Promise((r) => setTimeout(r, 1500));
  return route.continue();
};
await p.route("**/api/tasks/*", slow);
await toggle.click();
await p.waitForTimeout(300);
check("the button turns on before the server answers", (await toggle.getAttribute("aria-pressed")) === "true");
await p.locator(".app-toast", { hasText: "ピン留めしました" }).waitFor({ timeout: 10_000 }).catch(() => {});
await p.unroute("**/api/tasks/*", slow);
check("a toast says where the pin shows", (await p.locator(".app-toast", { hasText: "ホライズンの一番上とメニューに出ます" }).count()) === 1);
check("the button turns on", ((await toggle.textContent()) ?? "").includes("ピン留め中") && (await toggle.getAttribute("aria-pressed")) === "true");
await p.screenshot({ path: `${SP}/pin705-detail.png` });
const pinned = (await req("GET", `/api/tasks/${mine.id}`)).json.task;
check("the pin is saved", !!pinned.pinnedAt, JSON.stringify(pinned.pinnedAt));
check("pinning keeps the status, the day and the update time", pinned.status === "todo" && pinned.scheduledDate === "2026-12-01" && pinned.updatedAt === before.updatedAt,
  `${pinned.status} ${pinned.scheduledDate} ${pinned.updatedAt} / ${before.updatedAt}`);
await p.reload();
await toggle.waitFor({ timeout: 10_000 });
check("the button stays on after a reload", (await toggle.getAttribute("aria-pressed")) === "true");

// AIに頼んだタスクにも付く。AIは付けられない(REST も MCP も)
const aiTry = await req("PATCH", `/api/tasks/${ais.id}`, { pinned: true }, "claude-code:haruki");
check("an AI cannot pin over REST", aiTry.status === 403, JSON.stringify(aiTry));
await mcp("claude-code:haruki", "update_task", { id: ais.id, pinnedAt: "2026-01-01T00:00:00.000Z", pinned: true });
check("an AI cannot pin through update_task", !(await req("GET", `/api/tasks/${ais.id}`)).json.task.pinnedAt);
await new Promise((r) => setTimeout(r, 20));
const humanPin = await req("PATCH", `/api/tasks/${ais.id}`, { pinned: true });
check("the human pins an AI task without taking it over", humanPin.status === 200 && humanPin.json.task.assigneeType === "ai" && humanPin.json.task.status === "todo" && !humanPin.json.task.claimedBy,
  JSON.stringify(humanPin.json?.task?.status));

// ホライズンの「今日やる」のすぐ下に、付けた順で並ぶ(#1781 で「今日やる」を一番上にした)
await p.goto(`${B}/`);
const strip = p.locator(".pin-strip");
await strip.locator(".pin-strip-item").nth(1).waitFor({ timeout: 10_000 });
await p.locator(".today-group").waitFor({ timeout: 10_000 });
const above = await p.evaluate(() => [".page-header", ".today-group", ".pin-strip", ".task-group"].map((s) => document.querySelector(s)?.getBoundingClientRect().top ?? null));
check("the pin strip sits under 今日やる, above the task list", above.slice(0, 3).every((t, i) => t !== null && (i === 0 || t > above[i - 1])) && (above[3] === null || above[3] > above[2]), JSON.stringify(above));
const titles = await strip.locator(".pin-title").allTextContents();
check("pins show in the order they were pinned", titles.join("|") === "PIN705 見積りの返事を書く|PIN705 AIに頼んだ下調べ", titles.join("|"));
check("the strip counts the pins", ((await strip.locator(".pin-strip-head .nav-count").textContent()) ?? "") === "2");
check("the AI task carries the AI mark", (await strip.locator(".pin-strip-item", { hasText: "AIに頼んだ下調べ" }).locator(".chip-ai").count()) === 1);
check("no horizontal overflow on home", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
await p.screenshot({ path: `${SP}/pin705-home.png` });
await strip.locator(".pin-open", { hasText: "AIに頼んだ下調べ" }).click();
await p.locator(".modal-head .task-id", { hasText: `#${ais.seq}` }).waitFor({ timeout: 10_000 });
check("tapping a pin opens the task", (await p.locator(".modal-head .pin-toggle").getAttribute("aria-pressed")) === "true");
await p.locator(".modal-close").first().click();

// スマホのメニューの一番上にも出る。押すとシートを閉じてタスクを開く
await p.getByRole("button", { name: /^メニュー/ }).click();
const sheetPins = p.locator(".sheet .sheet-pins .nav-pin");
await sheetPins.first().waitFor({ timeout: 10_000 });
check("the menu sheet lists the pins first", (await sheetPins.count()) === 2 &&
  (await p.evaluate(() => document.querySelector(".sheet .sheet-heading")?.textContent ?? "")) === "ピン留め");
await p.screenshot({ path: `${SP}/pin705-menu.png` });
await sheetPins.first().click();
await p.locator(".modal-head .task-id", { hasText: `#${mine.seq}` }).waitFor({ timeout: 10_000 });
check("the sheet closes when a pin opens", (await p.locator(".sheet").count()) === 0);
await p.locator(".modal-close").first().click();

// 列の「外す」で外す。押した時にすぐ消え、取り直しても戻らない
await strip.locator(".pin-strip-item", { hasText: "見積りの返事を書く" }).locator(".pin-off").click();
await p.locator(".app-toast", { hasText: "ピンを外しました" }).waitFor({ timeout: 10_000 }).catch(() => {});
check("unpinning drops the row at once", (await strip.locator(".pin-strip-item").count()) === 1);
await p.reload();
await strip.locator(".pin-strip-item").first().waitFor({ timeout: 10_000 });
check("the unpinned task stays off the strip", (await strip.locator(".pin-strip-item").count()) === 1 && !(await req("GET", `/api/tasks/${mine.id}`)).json.task.pinnedAt);

// PC のサイドバーにも出る
const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await desk.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const d = await desk.newPage();
d.on("pageerror", (e) => errors.push(String(e)));
await d.goto(`${B}/timeline`);
const side = d.locator(".sidebar .nav-pin", { hasText: "AIに頼んだ下調べ" });
await side.waitFor({ timeout: 10_000 });
check("the desktop sidebar lists the pin under its own label", (await d.locator(".sidebar .nav-section-label", { hasText: "ピン留め" }).count()) === 1);
await side.click();
await d.locator(".modal-head .task-id", { hasText: `#${ais.seq}` }).waitFor({ timeout: 10_000 });
check("the sidebar pin opens the task from another page", (await d.locator(".modal-head .pin-toggle.on").count()) === 1);
await d.screenshot({ path: `${SP}/pin705-desktop.png` });

// 完了にすると列から消え、詳細のピンのボタンも消える
await req("PATCH", `/api/tasks/${ais.id}`, { status: "done" });
await p.goto(`${B}/`);
await p.locator(".page-header").waitFor({ timeout: 10_000 });
await p.waitForTimeout(800);
check("a finished task leaves the strip", (await p.locator(".pin-strip").count()) === 0);
await p.goto(`${B}/tasks/${ais.id}`);
await p.locator(".modal-head .task-id").waitFor({ timeout: 10_000 });
check("a finished task has no pin button", (await p.locator(".modal-head .pin-toggle").count()) === 0);
const again = await req("PATCH", `/api/tasks/${ais.id}`, { pinned: true });
check("a finished task cannot be pinned", again.status === 400, JSON.stringify(again.json));

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
