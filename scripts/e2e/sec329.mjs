import { chromium } from "playwright-core";
// 守り(#329)の E2E。scripts/e2e/run.sh から起動する(この組だけで1つのサーバーを使う。ログインの失敗を数えるため)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ai = { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e" };
// ログインのクッキーは Secure なので、Playwright の API 呼び出しでは送られない。ページの中から fetch する
async function session(ctx) {
  const page = await ctx.newPage();
  await page.goto(`${B}/login`);
  const call = (path, init = {}) =>
    page.evaluate(async ([p, i]) => {
      const r = await fetch(p, i);
      return { status: r.status, text: await r.text() };
    }, [path, init]);
  const login = () => call("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
  const json = async (path, body, method = "POST") => {
    const r = await call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: JSON.parse(r.text || "{}") };
  };
  return { page, call, login, json };
}

// ヘッダーと閉じた入口
const head = await fetch(`${B}/login`);
check("frame-ancestors none", (head.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'"));
check("nosniff", head.headers.get("x-content-type-options") === "nosniff");
check("no x-powered-by", !head.headers.get("x-powered-by"));
check("image optimizer closed", (await fetch(`${B}/_next/image?url=%2Ficons%2Ficon-192.png&w=64&q=75`)).status === 404);

// ほかのサイトのページからのログインは断る
check("foreign origin login refused", (await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ password: PASSWORD }) })).status === 403);

// 端末 A・B でログイン
const a = await browser.newContext({ viewport: { width: 390, height: 844 } });
const b = await browser.newContext();
const A = await session(a);
const Bs = await session(b);
for (const x of [A, Bs]) check("login ok", (await x.login()).status === 200);
const ar = await A.call("/api/tasks");
check("A can read", ar.status === 200, String(ar.status));

// 守りの画面に記録が出る
const pa = A.page;
await pa.goto(`${B}/security`);
check("security page shows login", (await pa.locator(".security-table td", { hasText: "ログイン" }).count()) >= 2);
await pa.screenshot({ path: `${SP}/sec329-security.png`, fullPage: true });

// 用途ごとの鍵: 人間が発行し、cron の鍵は cron しか呼べない。AIは発行できない
check("AI cannot issue tokens", (await fetch(`${B}/api/tokens`, { method: "POST", headers: { ...ai, "content-type": "application/json" }, body: JSON.stringify({ name: "x", scope: "full" }) })).status === 403);
const issued = (await A.json("/api/tokens", { name: "e2e cron", scope: "cron" })).body;
check("human issues token", typeof issued.token === "string" && issued.token.startsWith("mt_"));
const cronH = { Authorization: `Bearer ${issued.token}` };
check("cron token calls cron", (await fetch(`${B}/api/cron`, { headers: cronH })).ok);
check("cron token cannot read tasks", (await fetch(`${B}/api/tasks`, { headers: cronH })).status === 401);
const bound = (await A.json("/api/tokens", { name: "e2e bound", scope: "full", actor: "claude-code:bound" })).body;
const made = await (await fetch(`${B}/api/tasks`, { method: "POST", headers: { Authorization: `Bearer ${bound.token}`, "X-Actor-Id": "claude-code:someone-else", "content-type": "application/json" }, body: JSON.stringify({ title: "名乗りの確かめ", status: "inbox" }) })).json();
check("bound token ignores X-Actor-Id", made.task?.createdBy === "ai:claude-code:bound", JSON.stringify(made.task?.createdBy));

// 人間だけの操作
check("AI cannot add push endpoint", (await fetch(`${B}/api/push/subscribe`, { method: "POST", headers: { ...ai, "content-type": "application/json" }, body: JSON.stringify({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "a", auth: "b" } }) })).status === 403);
check("push endpoint must be a push service", (await A.json("/api/push/subscribe", { endpoint: "https://evil.example/p", keys: { p256dh: "a", auth: "b" } })).status === 400);
check("AI cannot rename AIs", (await fetch(`${B}/api/ai-sessions`, { method: "PUT", headers: { ...ai, "content-type": "application/json" }, body: JSON.stringify({ id: "claude-code:haruki", alias: "事業AI" }) })).status === 403);

// 知らせの受け口(用途「知らせ」の鍵)
const alertTok = (await A.json("/api/tokens", { name: "e2e alert", scope: "alert" })).body;
check("alert token posts alert", (await fetch(`${B}/api/alerts`, { method: "POST", headers: { Authorization: `Bearer ${alertTok.token}`, "content-type": "application/json" }, body: JSON.stringify({ app: "家計", title: "ログインの失敗が続いています", body: "10分に5回" }) })).ok);

// 書き出しは記録に残る
await fetch(`${B}/api/export`, { headers: ai });
await pa.reload();
check("export is recorded", (await pa.locator(".security-table td", { hasText: "書き出し" }).count()) >= 1);
check("app alert is recorded", (await pa.locator(".security-table td", { hasText: "家計: ログインの失敗" }).count()) >= 1);

// すべての端末からログアウト: B も入れなくなる
pa.on("dialog", (d) => d.accept());
await pa.click("button:has-text('すべての端末からログアウト')");
await pa.waitForURL(/\/login/);
check("B is logged out too", (await Bs.call("/api/tasks")).status === 401);

// 総当たり: 5回までは 401、その後は 429 で待たせる
const codes = [];
for (let i = 0; i < 7; i++) codes.push((await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: `wrong-${i}` }) })).status);
check("brute force is slowed", codes.slice(0, 5).every((s) => s === 401) && codes.slice(6).every((s) => s === 429), codes.join(","));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
