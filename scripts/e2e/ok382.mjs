import { chromium } from "playwright-core";
// #382: お返し帳。スマホで足し、お返しが要る物と人ごとに見る。AIは自分に結び付けた鍵で、自分の冊だけを使う。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SHARED = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

const mcp = async (token, actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  const body = res.content[0].text;
  return res.isError ? { error: body } : JSON.parse(body);
};

await p.goto(`${B}/okaeshi`);
await p.locator(".okaeshi-form").first().waitFor({ timeout: 10_000 });
await p.locator(".empty", { hasText: "まだ記録がありません" }).waitFor({ timeout: 10_000 }).catch(() => {});
check("the page opens with an empty book", ((await p.locator(".empty").textContent()) ?? "").includes("まだ記録がありません"));

// スマホで足す: 誰・何をだけで残せる。日付は今日、お返しは「要る」
const form = p.locator(".okaeshi-card .okaeshi-form");
await form.getByPlaceholder("例: 田中さん").fill("OK382 田中さん");
await form.getByPlaceholder("例: 引っ越しを手伝ってもらった").fill("引っ越しを手伝ってもらった");
await form.getByRole("button", { name: "手伝い" }).click();
await form.getByRole("button", { name: "残す" }).click();
await p.locator(".okaeshi-item").first().waitFor({ timeout: 10_000 });
const first = (await p.locator(".okaeshi-item").first().textContent()) ?? "";
check("the record is kept with return needed", first.includes("OK382 田中さん") && first.includes("お返し 要る") && first.includes("手伝い") && first.includes("私用"), first);
check("the form is cleared for the next one", (await form.getByPlaceholder("例: 引っ越しを手伝ってもらった").inputValue()) === "");

// 金額は断る
await form.getByPlaceholder("例: 田中さん").fill("OK382 佐藤さん");
await form.getByPlaceholder("例: 引っ越しを手伝ってもらった").fill("3000円のお菓子");
await form.getByRole("button", { name: "残す" }).click();
await p.waitForTimeout(800);
check("an amount is refused", ((await p.locator(".okaeshi-error").textContent()) ?? "").includes("金額は書けません"));

// 事業の札で、もう1件(お返しは要らない)
await form.getByPlaceholder("例: 引っ越しを手伝ってもらった").fill("取引先を紹介してもらった");
await form.getByRole("button", { name: "事業" }).click();
await form.getByRole("button", { name: "要らない" }).click();
await form.getByRole("button", { name: "残す" }).click();
await p.waitForTimeout(1000);
check("two records are listed", (await p.locator(".okaeshi-item").count()) === 2);
check("the chosen book is kept for the next add", (await form.getByRole("button", { name: "事業" }).getAttribute("aria-pressed")) === "true");

// お返しが要る物だけ
await p.getByRole("button", { name: "お返しが要る物だけ" }).click();
await p.waitForTimeout(800);
check("only records needing a return", (await p.locator(".okaeshi-item").count()) === 1 && ((await p.locator(".okaeshi-item").textContent()) ?? "").includes("OK382 田中さん"));
check("the filter is kept in the address", p.url().includes("needs=1"));

// 返した → 済み
await p.locator(".okaeshi-item").first().getByRole("button", { name: "返した" }).click();
await p.getByPlaceholder("返した物").fill("お礼のお菓子");
await p.getByRole("button", { name: "済みにする" }).click();
await p.waitForTimeout(1000);
check("after returning, nothing needs a return", ((await p.locator(".empty").textContent()) ?? "").includes("お返しが要る物はありません"));
await p.getByRole("button", { name: "お返しが要る物だけ" }).click();
await p.waitForTimeout(800);

// こちらからした物も足し、人ごとに見る
await form.getByRole("button", { name: "私用" }).click();
await form.getByRole("button", { name: "こちらから" }).click();
await form.getByPlaceholder("例: 田中さん").fill("OK382 田中さん");
await form.getByPlaceholder("例: お菓子を贈った").fill("旅行のお土産を渡した");
await form.getByRole("button", { name: "残す" }).click();
await p.waitForTimeout(1000);
await p.locator(".okaeshi-who", { hasText: "OK382 田中さん" }).first().click();
await p.waitForTimeout(1000);
const person = (await p.locator(".okaeshi-person").textContent()) ?? "";
check("the person view counts received and given", person.includes("もらった 1") && person.includes("こちらから 1") && person.includes("お返しが要る 0"), person);
const items = await p.locator(".okaeshi-item").allTextContents();
check("the person view lists what was received, returned and given", items.length === 2 && items.some((t) => t.includes("返した: お礼のお菓子")) && items.some((t) => t.includes("旅行のお土産")), JSON.stringify(items));
check("the person's name is filled in for the next add", (await form.getByPlaceholder("例: 田中さん").inputValue()) === "OK382 田中さん");
await p.screenshot({ path: `${SP}/ok382-person.png`, fullPage: true });

// AI: 全員で使う鍵では読めない。結び付けた鍵なら、自分の冊だけ
const denied = await mcp(SHARED, "claude-code:private", "okaeshi_list", {});
check("the shared key cannot read the book", denied.error?.includes("結び付けた鍵でだけ"), JSON.stringify(denied));
const issue = async (name, actor) => p.evaluate(async (b) => (await fetch("/api/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) })).json(), { name, actor, scope: "full" });
const priv = (await issue("プライベートAI(OK382)", "claude-code:private")).token;
const biz = (await issue("事業AI(OK382)", "claude-code:haruki")).token;
const other = (await issue("開発AI(OK382)", "claude-code:app-dev")).token;
const pl = await mcp(priv, "claude-code:private", "okaeshi_list", {});
check("the private AI reads only the private book", pl.book === "私用" && pl.records.length === 2 && pl.records.every((r) => r.book === "private"), JSON.stringify(pl).slice(0, 300));
const bl = await mcp(biz, "claude-code:haruki", "okaeshi_list", {});
check("the business AI reads only the business book", bl.book === "事業" && bl.records.length === 1 && bl.records[0].what === "取引先を紹介してもらった");
check("another AI's own key cannot read the book", (await mcp(other, "claude-code:app-dev", "okaeshi_list", {})).error?.includes("結び付けた鍵でだけ"));
const added = await mcp(priv, "claude-code:private", "okaeshi_add", { person: "OK382 鈴木さん", what: "お祝いの花", kind: "celebration", occasion: "誕生日" });
check("the private AI adds to the private book", added.record?.book === "private" && added.record.returnState === "needed" && added.record.createdBy === "ai:claude-code:private", JSON.stringify(added));
check("the AI is refused an amount", (await mcp(priv, "claude-code:private", "okaeshi_add", { person: "a", what: "5,000円の花" })).error?.includes("金額は書けません"));
const bizId = bl.records[0].id;
check("the private AI cannot change a business record", (await mcp(priv, "claude-code:private", "okaeshi_update", { id: bizId, memo: "x" })).error?.includes("見つかりません"));
const upd = await mcp(priv, "claude-code:private", "okaeshi_update", { id: added.record.id, return_what: "カード", returned_on: "2026-11-01" });
check("the private AI marks its record returned", upd.record?.returnState === "done" && upd.record.what === "お祝いの花");
check("needs_return lists what is still owed", (await mcp(biz, "claude-code:haruki", "okaeshi_list", { needs_return: true })).records.length === 0);

check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
