import { chromium } from "playwright-core";
// #355: Inbox の整理で、やる日を選んだ後にボタンで移せる(スマホの日付の選択には Enter が無い)。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = (m, path, body) => fetch(`${B}${path}`, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");

// 整理の先頭に来るよう、Inbox の残りを片付けてから1件だけ入れる
const inbox = (await (await req("GET", "/api/tasks?status=inbox")).json()).tasks ?? [];
for (const t of inbox) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
const created = (await (await req("POST", "/api/tasks", { title: "IP355 予定で登録", status: "inbox" })).json()).task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/process`);
await p.waitForTimeout(1200);
await p.getByRole("button", { name: /日付…/ }).click();
const ok = p.locator(".process-date-ok");
check("the button is shown with the date field", (await ok.count()) === 1);
check("the button waits until a date is chosen", await ok.isDisabled());
const target = day(5);
await p.locator(".process-dates input[type=date]").first().fill(target);
const label = (await ok.textContent()) ?? "";
check("the button names the chosen date", label.includes(`${Number(target.slice(5, 7))}/${Number(target.slice(8, 10))} の予定で登録`), label);
await ok.click();
await p.waitForTimeout(1500);
const after = (await (await req("GET", `/api/tasks/${created.id}`)).json()).task;
check("the task moves to Todo on the chosen day", after.status === "todo" && after.scheduledDate === target, `${after.status} ${after.scheduledDate}`);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
