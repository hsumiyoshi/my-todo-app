import { chromium } from "playwright-core";
// #566: スマホの画面下のタブ(ホライズン・AI・記録庫・タイムライン・メニュー)と、おすすめ・聞き取りの新着。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  const body = res.content[0].text;
  return res.isError ? { error: body } : JSON.parse(body);
};

const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await ctx.newPage();
const errors = [];
m.on("pageerror", (e) => errors.push(String(e)));
const box = (sel) => m.locator(sel).first().boundingBox();
const settle = () => m.waitForTimeout(700);
// 人間の口は画面の中から呼ぶ(素の http では、ログインの印が画面の外の呼び出しに付かない)
const human = (method, path, data) =>
  m.evaluate(async ([method, path, data]) => {
    const r = await fetch(path, { method, headers: data ? { "content-type": "application/json" } : {}, body: data ? JSON.stringify(data) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [method, path, data]);
const asAi = (method, path, data) =>
  fetch(`${B}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:app-dev", "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });

// --- タブ ---
await m.goto(`${B}/`);
await m.locator(".tabbar").waitFor();
await settle();
const labels = await m.locator(".tabbar .tabbar-label").allTextContents();
check("the tab bar has the four screens and the menu", JSON.stringify(labels) === JSON.stringify(["ホライズン", "AI", "記録庫", "タイムライン", "メニュー"]), JSON.stringify(labels));
check("the horizon tab is lit on the horizon", (await m.locator(".tabbar-item.active .tabbar-label").textContent()) === "ホライズン");
const bar = await box(".tabbar");
check("the tab bar sits at the bottom edge", Math.abs(bar.y + bar.height - 844) <= 1 && bar.width === 390, JSON.stringify(bar));
const items = await m.locator(".tabbar .tabbar-item").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
check("every tab is at least 44px tall", items.every((h) => h >= 44), JSON.stringify(items));
const add = await box(".add-fab");
const cam = await box(".capture-fab");
check("the add button floats above the tab bar", add.y + add.height <= bar.y, JSON.stringify({ add, bar }));
check("the camera stays above the add button", cam.y + cam.height <= add.y, JSON.stringify({ cam, add }));
await m.screenshot({ path: `${SP}/tb566-home.png` });

for (const [label, path] of [["AI", "/ai"], ["記録庫", "/lifelog"], ["タイムライン", "/timeline"], ["ホライズン", "/"]]) {
  await m.locator(".tabbar-item", { hasText: label }).first().tap();
  await m.waitForURL((u) => u.pathname === path, { timeout: 10_000 }).catch(() => {});
  check(`one tap opens ${path}`, new URL(m.url()).pathname === path, m.url());
  check(`the ${label} tab is lit`, (await m.locator(".tabbar-item.active .tabbar-label").textContent()) === label);
}

// タイムラインの日・週・月は、タブより上に浮かべる
await m.goto(`${B}/timeline`);
await m.locator(".timeline-modes").first().waitFor();
await settle();
const modes = await box(".page-header .seg-control.timeline-modes");
check("the day/week/month switch floats above the tab bar", modes.y + modes.height <= bar.y, JSON.stringify(modes));
await m.screenshot({ path: `${SP}/tb566-timeline.png` });

// メニューのシートには、タブに出した4画面を重ねて出さない
await m.goto(`${B}/stats`);
await settle();
check("on another screen the menu tab is lit", (await m.locator(".tabbar-item.active .tabbar-label").textContent()) === "メニュー");
await m.locator(".tabbar .status-fab").tap();
await m.locator(".sheet").waitFor();
const sheet = await m.locator(".sheet .sheet-label").allTextContents();
check("the sheet keeps the other screens", ["今日の始め", "統計", "AIのおすすめ", "聞き取り", "質問と履歴"].every((l) => sheet.includes(l)), JSON.stringify(sheet));
check("the sheet does not repeat the tabs", ["ホライズン", "AI", "記録庫", "タイムライン"].every((l) => !sheet.includes(l)), JSON.stringify(sheet));
await m.screenshot({ path: `${SP}/tb566-sheet.png` });
await m.locator(".sheet-overlay").tap({ position: { x: 195, y: 40 } });

// 書いている間はタブを隠す(キーボードの上に残ると、送るボタンに重なる)
await m.goto(`${B}/ai`);
await m.locator(".ai-page textarea").first().waitFor();
await m.locator(".ai-page textarea").first().focus();
await settle();
check("the tab bar hides while writing", !(await m.locator(".tabbar").isVisible()));
await m.locator(".ai-page textarea").first().blur();
await settle();
check("the tab bar comes back after writing", await m.locator(".tabbar").isVisible());

// --- 新着 ---
// 前に開いた印を付けてから、おすすめを2件出し、会話を1つ送る
check("marking the suggestions seen works", (await human("POST", "/api/seen", { screen: "suggest" })).status === 200);
check("marking the voice screen seen works", (await human("POST", "/api/seen", { screen: "voice" })).status === 200);
await m.waitForTimeout(20);
const added = await mcp("claude-code:private", "add_suggestions", {
  items: [
    { kind: "new", title: "TB566 窓の掃除", reason: "年末の前に済ませていました" },
    { kind: "new", title: "TB566 傘の修理", reason: "先週から壊れたままです" },
  ],
});
check("the AI adds two suggestions", added.suggestions?.length === 2, JSON.stringify(added).slice(0, 200));
const { key } = (await human("GET", "/api/voice/settings")).body ?? {};
const sent = await fetch(`${B}/api/voice/omi?key=${key}&uid=omi-user`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ segments: [{ id: `tb566-${Date.now()}`, text: "TB566 来週の予定を見直す", speaker: "SPEAKER_00", is_user: true, start: 0, end: 2 }], session_id: "omi-user" }),
});
check("the webhook takes a conversation", sent.status === 200, String(sent.status));

const counts = (await human("GET", "/api/counts?stale=0")).body;
check("the counts carry the new items", counts?.news?.suggest === 2 && counts?.news?.voice === 1, JSON.stringify(counts?.news));
const aiCounts = await (await asAi("GET", "/api/counts")).json();
check("an AI key does not get the new items", aiCounts.news === undefined, JSON.stringify(aiCounts).slice(0, 120));
check("an AI key cannot mark a screen seen", (await asAi("POST", "/api/seen", { screen: "voice" })).status === 403);
check("an unknown screen is refused", (await human("POST", "/api/seen", { screen: "lifelog" })).status === 400);

await m.goto(`${B}/stats`);
await settle();
await m.locator(".tabbar .status-fab").tap();
await m.locator(".sheet").waitFor();
const badge = (label) => m.locator(".sheet-item", { hasText: label }).locator(".nav-count.news");
check("the menu shows new suggestions", (await badge("AIのおすすめ").textContent())?.trim() === "新着 2");
check("the menu shows the new conversation", (await badge("聞き取り").textContent())?.trim() === "新着 1");
await m.screenshot({ path: `${SP}/tb566-news.png` });
await m.locator(".sheet-item", { hasText: "AIのおすすめ" }).tap();
await m.waitForURL((u) => u.pathname === "/suggest");
await m.waitForTimeout(1500);
const afterSuggest = (await human("GET", "/api/counts?stale=0")).body;
check("opening the suggestions clears their count only", afterSuggest.news?.suggest === 0 && afterSuggest.news?.voice === 1, JSON.stringify(afterSuggest.news));
await m.locator(".tabbar .status-fab").tap();
await m.locator(".sheet").waitFor();
check("the menu drops the suggestions badge at once", (await badge("AIのおすすめ").count()) === 0);
check("the voice badge stays", (await badge("聞き取り").count()) === 1);
await m.locator(".sheet-item", { hasText: "聞き取り" }).tap();
await m.waitForURL((u) => u.pathname === "/voice");
await m.waitForTimeout(1500);
const afterVoice = (await human("GET", "/api/counts?stale=0")).body;
check("opening the voice screen clears its count", afterVoice.news?.voice === 0, JSON.stringify(afterVoice.news));
check("no page errors on the phone", errors.length === 0, errors.join(" | "));
await ctx.close();

// --- PC: タブは出さず、サイドバーに新着を出す ---
const dctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await dctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
await mcp("claude-code:private", "add_suggestions", { items: [{ kind: "new", title: "TB566 PCの新着", reason: "サイドバーで数を見る" }] });
const d = await dctx.newPage();
await d.goto(`${B}/`);
await d.locator(".sidebar").waitFor();
await d.waitForTimeout(1200);
check("the PC has no tab bar", !(await d.locator(".tabbar").isVisible()));
check("the sidebar shows the new suggestion", (await d.locator(".sidebar .nav-item", { hasText: "AIのおすすめ" }).locator(".nav-count.news").textContent())?.trim() === "新着 1");
await d.screenshot({ path: `${SP}/tb566-desktop.png` });
await dctx.close();

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
