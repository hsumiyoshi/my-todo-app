import { chromium } from "playwright-core";
// #518: ブックマーク。ホームの見出しから開き、AIが MCP で足したリンクを見る。人間は足す・直す・消す。scripts/e2e/run.sh から起動する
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
p.on("dialog", (d) => void d.accept());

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

// ホーム(ホライズン)の見出しから、1回で開ける
await p.goto(`${B}/`);
const homeLink = p.locator(".page-header .header-link", { hasText: "ブックマーク" });
await homeLink.waitFor({ timeout: 10_000 });
const box = await homeLink.boundingBox();
check("the home header shows a bookmarks link big enough to tap", !!box && box.height >= 32 && box.x + box.width <= 390, JSON.stringify(box));
await p.screenshot({ path: `${SP}/bm518-home.png` });
await homeLink.click();
await p.waitForURL(/\/bookmarks$/, { timeout: 10_000 });
await p.locator(".empty", { hasText: "まだリンクがありません" }).waitFor({ timeout: 10_000 });
check("the page opens empty with a hint to ask an AI", ((await p.locator(".empty").textContent()) ?? "").includes("AIに「ブックマークに足して」"));

// 事業AIが MCP で図鑑を1件足す
const ZUKAN = "https://claude.ai/artifact/BM518-zukan";
const added = await mcp(SHARED, "claude-code:haruki", "bookmark_add", { title: "BM518 構成の図鑑", url: ZUKAN, note: "提案の前に見返す" });
check("the business AI adds the zukan link", added.bookmark?.createdBy === "ai:claude-code:haruki" && added.bookmark.url === ZUKAN, JSON.stringify(added));
await p.reload();
const item = p.locator(".bm-tile", { hasText: "BM518 構成の図鑑" });
await item.waitFor({ timeout: 10_000 });
const link = item.locator("a.bm-title");
check("the link opens the zukan in a new tab", (await link.getAttribute("href")) === ZUKAN && (await link.getAttribute("target")) === "_blank");
const text = (await item.textContent()) ?? "";
check("the row shows the note, the place and who added it", text.includes("提案の前に見返す") && text.includes("claude.ai") && /AI/.test(text) && text.includes("に足した"), text);

// 人間が貼る: 題名が空なら URL の場所になる
await p.getByRole("button", { name: "リンクを足す" }).click();
const form = p.locator(".bm-card .bm-form");
await form.getByPlaceholder("https://").fill("https://www.example.com/bm518");
await form.getByRole("button", { name: "足す" }).click();
await p.locator(".bm-tile", { hasText: "example.com" }).waitFor({ timeout: 10_000 });
check("a link without a title is named after its place", ((await p.locator(".bm-notice").textContent()) ?? "").includes("「example.com」を足しました"));
check("the newest link comes first", ((await p.locator(".bm-tile").first().textContent()) ?? "").includes("example.com"));

// 同じリンクは2行にしない。javascript: は断る
await p.getByRole("button", { name: "リンクを足す" }).click();
await form.getByPlaceholder("https://").fill(ZUKAN);
await form.getByRole("button", { name: "足す" }).click();
await p.locator(".bm-error").waitFor({ timeout: 10_000 });
check("a duplicate link is refused with the existing title", ((await p.locator(".bm-error").textContent()) ?? "").includes("既にあります(「BM518 構成の図鑑」)"));
// 画面の欄は type=url で弾くので、口に直接送って確かめる
const js = await p.evaluate(async () => (await fetch("/api/bookmarks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: "javascript:alert(1)" }) })).status);
check("a javascript: link is refused", js === 400, String(js));
await form.getByRole("button", { name: "やめる" }).click();

// 直す: AIが足した物の説明を、人間が直せる
await item.getByRole("button", { name: "直す" }).click();
const edit = p.locator(".bm-tile.editing .bm-form");
await edit.getByPlaceholder("例: 事業の型と、その事例の一覧").fill("BM518 お客様に会う前に見る");
await edit.getByRole("button", { name: "直す" }).click();
await p.locator(".bm-tile", { hasText: "BM518 お客様に会う前に見る" }).waitFor({ timeout: 10_000 }).catch(() => {});
check("the human edits a link the AI added", (await p.locator(".bm-tile", { hasText: "BM518 お客様に会う前に見る" }).count()) === 1);
await p.screenshot({ path: `${SP}/bm518-list.png`, fullPage: true });

// AIは自分が足した物だけを読む。ほかのAIには、あることしか見せない
const list = await mcp(SHARED, "claude-code:haruki", "bookmark_list", {});
check("the business AI lists only its own links", list.bookmarks?.length === 1 && list.bookmarks[0].note === "BM518 お客様に会う前に見る", JSON.stringify(list).slice(0, 300));
const other = await mcp(SHARED, "claude-code:private", "bookmark_add", { title: "x", url: ZUKAN });
check("another AI learns only that the link exists", other.existing === true && !JSON.stringify(other).includes("BM518"), JSON.stringify(other));
check("another AI cannot change the business AI's link", (await mcp(SHARED, "claude-code:private", "bookmark_update", { id: added.bookmark.id, title: "x" })).error?.includes("見つかりません"));

// 消す(確かめの窓は受ける)。リンク先は消えない
await p.locator(".bm-tile", { hasText: "example.com" }).getByRole("button", { name: "消す" }).click();
await p.locator(".bm-notice", { hasText: "を消しました" }).waitFor({ timeout: 10_000 });
// 知らせが出た後に、一覧を描き直す。描き直しを待ってから数える(重い時に、知らせの直後はまだ2件のまま見えた)
await p.waitForFunction(() => document.querySelectorAll(".bm-tile").length === 1, null, { timeout: 5_000 }).catch(() => {});
check("the human deletes a link", (await p.locator(".bm-tile").count()) === 1);

await p.goto(`${B}/`);
await p.locator(".page-header .header-link", { hasText: "ブックマーク" }).waitFor({ timeout: 10_000 });
check("no horizontal overflow on home", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
await p.goto(`${B}/bookmarks`);
await p.locator(".bm-tile").first().waitFor({ timeout: 10_000 });
check("no horizontal overflow on the page", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);

const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await desk.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const d = await desk.newPage();
d.on("pageerror", (e) => errors.push(String(e)));
await d.goto(`${B}/`);
const side = d.locator(".sidebar a.nav-item", { hasText: "ブックマーク" });
await side.waitFor({ timeout: 10_000 });
check("the desktop sidebar has the bookmarks page", (await side.getAttribute("href")) === "/bookmarks");

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
