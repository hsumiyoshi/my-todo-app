import { chromium } from "playwright-core";
// 画面の測り値をサーバーにも送るか(#333)。scripts/e2e/run.sh から起動する。
// iOS のホーム画面アプリを、navigator.standalone と画面の大きさで真似る(vv322 と同じ)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

const open = async (standalone) => {
  const ctx = await browser.newContext({ viewport: { width: 440, height: 956 }, screen: { width: 440, height: 956 }, isMobile: true, hasTouch: true });
  if (standalone) {
    await ctx.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "standalone", { get: () => true });
      Object.defineProperty(Screen.prototype, "width", { get: () => 440 });
      Object.defineProperty(Screen.prototype, "height", { get: () => 956 });
    });
  }
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const page = await ctx.newPage();
  const posts = [];
  page.on("request", (r) => { if (r.url().endsWith("/api/viewport-log") && r.method() === "POST") posts.push(r); });
  return { ctx, page, posts };
};

// ホーム画面アプリ: 開いた時の値を、10秒ほどでサーバーへ送る
{
  const { ctx, page, posts } = await open(true);
  await page.goto(`${B}/`);
  const res = await page.waitForResponse((r) => r.url().endsWith("/api/viewport-log"), { timeout: 20_000 }).catch(() => null);
  check("standalone app posts measurements", res?.status() === 200, String(res?.status()));
  const saved = res ? (await res.json()).saved : 0;
  check("server saved the entries", saved >= 1, String(saved));
  const body = posts[0] ? JSON.parse(posts[0].postData() ?? "{}") : {};
  const e = body.entries?.find((x) => x.why === "load") ?? {};
  check("entry has the layout and probe heights", e.ih === 956 && e.doc === 956 && e.dvh === 956 && e.lvh === 956, JSON.stringify(e));
  check("entry has the + button position", typeof e.fab === "number" && e.fab > 800 && e.fab <= 956, String(e.fab));
  check("entry has no task text", !JSON.stringify(body).includes("title"), "");

  // 値が変わらなければ、見張りの記録は増やさない
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem("vv-log") ?? "[]").length);
  await page.evaluate(() => window.dispatchEvent(new Event("scroll")));
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem("vv-log") ?? "[]").length);
  check("unchanged values are not logged again", after === before, `${before} -> ${after}`);

  // 低いまま読み込み直すと、その値が残る(ずれた時に読む値)
  await page.setViewportSize({ width: 440, height: 620 });
  await page.reload();
  const res2 = await page.waitForResponse((r) => r.url().endsWith("/api/viewport-log"), { timeout: 20_000 }).catch(() => null);
  const body2 = res2 ? JSON.parse(res2.request().postData() ?? "{}") : {};
  const stuck = body2.entries?.find((x) => x.why === "load") ?? {};
  check("stuck reload is logged with the shift", stuck.ih === 620 && stuck.max === 956 && stuck.shift === 336, JSON.stringify(stuck));
  // 開発のAIが MCP で、その時刻の前後を読める(#342)
  const mcp = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.E2E_TOKEN ?? "testtoken"}`, "X-Actor-Id": "claude-code:app-dev", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_viewport_log", arguments: { around: stuck.at, minutes: 5 } } }),
  }).then((r) => r.text());
  const line = mcp.split("\n").find((l) => l.startsWith("data:"));
  const read = JSON.parse(JSON.parse(line ? line.slice(5) : mcp).result.content[0].text);
  check("AI reads the stuck entry over MCP", read.entries.some((e) => e.why === "load" && e.ih === 620 && e.shift === 336), JSON.stringify(read).slice(0, 300));
  // ?vvlog の画面にも、増やした値が出る
  await page.goto(`${B}/?vvlog=1`);
  await page.waitForTimeout(1500);
  const logText = (await page.locator(".vv-log").textContent()) ?? "";
  check("vvlog shows the new fields", /doc=620 dvh=620 lvh=620 fab=\d+/.test(logText), logText.slice(0, 300));
  await ctx.close();
}

// Safari で開いた時(ホーム画面アプリでない)は送らない
{
  const { ctx, page, posts } = await open(false);
  await page.goto(`${B}/`);
  await page.waitForTimeout(12_000);
  check("browser tab does not post", posts.length === 0, String(posts.length));
  await ctx.close();
}

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
