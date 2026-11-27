import { chromium } from "playwright-core";
// #900: iPhone のホーム画面アプリで、Claude のページ(claude.ai)は Safari に切り替えず、アプリの上の簡易ブラウザで開く。
// ほかの外のリンクは今までどおり Safari で開く。Claude のページには「Safari」で開き直す逃げ道を添える。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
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
const ART = "https://claude.ai/artifact/IA900-page";
const GH = "https://github.com/example/ia900";
await mcp("claude-code:haruki", "bookmark_add", { title: "IA900 本線の今", url: ART, note: "IA900 事業の今" });
await mcp("claude-code:haruki", "bookmark_add", { title: "IA900 研究ノート", url: GH });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const open = async (standalone) => {
  const ctx = await browser.newContext(standalone ? { viewport: { width: 390, height: 844 }, userAgent: IPHONE, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
  if (standalone) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, "standalone", { get: () => true }));
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  // ホーム画面アプリで新しく開くと、ホーム(ホライズン)へ戻す(lib/launch.ts)。先にホームを開き、続きとしてブックマークへ行く
  if (standalone) {
    await p.goto(B + "/");
    await p.waitForTimeout(1500);
  }
  await p.goto(B + "/bookmarks");
  await p.locator(".bm-tile", { hasText: "IA900 本線の今" }).waitFor({ timeout: 15_000 });
  await p.waitForTimeout(300);
  return { ctx, p };
};

try {
  // 1. ホーム画面アプリ: Claude のページはそのまま開く(簡易ブラウザ)。ほかは Safari
  const { ctx, p } = await open(true);
  const art = p.locator(".bm-tile", { hasText: "IA900 本線の今" });
  const gh = p.locator(".bm-tile", { hasText: "IA900 研究ノート" });
  check("1 Claude のページは Safari に切り替えない", (await art.locator("a.bm-title").getAttribute("href")) === ART);
  check("1 ほかのページは Safari で開く", (await gh.locator("a.bm-title").getAttribute("href")) === `x-safari-${GH}`);
  check("1 Claude のページには「Safari」の逃げ道", (await art.locator("a.ext-safari").getAttribute("href")) === `x-safari-${ART}`);
  check("1 ほかのページには逃げ道を出さない", (await gh.locator("a.ext-safari").count()) === 0);
  // 逃げ道はカードの線に隠れず押せる。説明の上を押すと、カードの線(簡易ブラウザで開く)に当たる
  const hits = await art.evaluate((tile) => {
    const at = (el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    };
    const safari = tile.querySelector("a.ext-safari");
    return { safari: at(safari) === safari, note: at(tile.querySelector(".bm-note"))?.closest("a")?.getAttribute("href") };
  });
  check("1 逃げ道は押せる・説明の上はカードの線", hits.safari && hits.note === ART, JSON.stringify(hits));
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("1 横にはみ出さない", wide <= 0, String(wide));
  await ctx.close();

  // 2. PC(ホーム画面アプリでない): どちらもそのまま。逃げ道は出さない
  const d = await open(false);
  check("2 PC はそのまま開く", (await d.p.locator(".bm-tile", { hasText: "IA900 研究ノート" }).locator("a.bm-title").getAttribute("href")) === GH);
  check("2 PC には逃げ道を出さない", (await d.p.locator("a.ext-safari").count()) === 0);
  await d.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
