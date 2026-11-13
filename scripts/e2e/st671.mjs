import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// #671: 手順の行の中の、リンクとコピー。人間は「登録手順はプレーンテキストだと使いづらい。コピーやリンクができるようにしてほしい」と言った。
// AI は、開く先を [名前](URL)、打つ物を ` で囲んで書く。画面は、押して開ける・押してコピーできる形で出す。
// 字数は、画面に出る字で数える(URL と囲みの記号は数えない)。手順の全部も、見出しの横でコピーできる。
// scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
// 通った時は、添えた中身を出さない(断りの文が、run.sh の落ちた行の抜き出しに混ざる)
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, ok ? "" : info); };
const AI = "claude-code:st671";
const tr = new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI } } });
const mcp = new Client({ name: "t", version: "1" });
await mcp.connect(tr);
const call = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); return { err: !!r.isError, text: r.content[0].text }; };
const made = (r) => JSON.parse(r.text).task;

// --- 決まりを読める場所 ---
const tools = (await mcp.listTools()).tools;
const tool = (name) => tools.find((t) => t.name === name);
const createDesc = tool("create_task")?.description ?? "";
check("create_task: the description tells how to write a link", createDesc.includes("開く先の URL が分かる時は、リンクで書く。形は [開く先の名前](URL)"));
check("create_task: the description tells how to mark text to copy", createDesc.includes("人間が打つ物・貼る物は、` で囲む") && createDesc.includes("押すとコピーできる"));
check("create_task: the description says the URL is not counted", createDesc.includes("1行は60字まで(リンクの URL と、囲みの記号は数えない)"));
check("create_task: the steps field mentions links and copy", JSON.stringify(tool("create_task")?.inputSchema?.properties?.steps ?? {}).includes("開く先は [名前](URL) と書くとリンクになり"));
check("update_task: the steps field mentions links and copy", JSON.stringify(tool("update_task")?.inputSchema?.properties?.steps ?? {}).includes("#671"));

// --- 受け付ける形・受け付けない形 ---
const LONG_URL = `https://example.com/${"a".repeat(150)}`;
const WIDE = "w".repeat(60);
const STEPS = [
  "[A社の申し込みのページ](https://example.com/apply?from=todo)を開く",
  "お名前の欄に `山田 太郎` と打つ",
  "https://example.com/helpを読み、分からない所を書く",
  "Webhook の欄に `https://example.com/tv/abc` を貼る",
  `[長い URL の先](${LONG_URL})も見る`,
  `\`${WIDE}\``,
];
let r = await call("create_task", { title: "ST671 申し込む", status: "todo", project: "st671", description: "送料は先方の負担", steps: STEPS });
const t = r.err ? null : made(r);
check("steps with links and copy marks are accepted, stored as written", !!t?.id && JSON.stringify(t.steps) === JSON.stringify(STEPS), r.text.slice(0, 300));
check("a long URL does not count toward the sixty characters", !!t && [...STEPS[4]].length > 60);
r = await call("create_task", { title: "ST671 長い名前", status: "todo", project: "st671", steps: [`[${"あ".repeat(59)}](https://example.com/a)へ行く`] });
check("a link whose shown text is over sixty characters is refused", r.err && r.text.includes("1行目が長すぎます(62字)") && r.text.includes("リンクの URL と、囲みの記号は数えない"), r.text.slice(0, 200));
r = await call("create_task", { title: "ST671 長すぎる URL", status: "todo", project: "st671", steps: [`[見本](https://example.com/${"a".repeat(400)})`] });
check("a line over four hundred raw characters is refused", r.err && r.text.includes("1行目の URL が長すぎます") && r.text.includes("関連資料(links)"), r.text.slice(0, 200));
check("the refusal shows the link and copy rules", r.err && r.text.includes("[開く先の名前](URL)") && r.text.includes("` で囲む"), r.text.slice(-400));
const briefing = JSON.parse((await call("get_briefing", { task_id: t.id })).text).markdown;
check("get_briefing: the AI reads the steps as written", briefing.includes(`1. ${STEPS[0]}\n2. ${STEPS[1]}\n3. ${STEPS[2]}`), briefing.slice(0, 500));

// --- 画面 ---
const SHOWN = ["A社の申し込みのページを開く", "お名前の欄に 山田 太郎 と打つ", "example.com/helpを読み、分からない所を書く", "Webhook の欄に https://example.com/tv/abc を貼る", "長い URL の先も見る", WIDE];
const PLAIN = [
  "1. A社の申し込みのページ(https://example.com/apply?from=todo)を開く",
  "2. お名前の欄に 山田 太郎 と打つ",
  "3. https://example.com/helpを読み、分からない所を書く",
  "4. Webhook の欄に https://example.com/tv/abc を貼る",
  `5. 長い URL の先(${LONG_URL})も見る`,
  `6. ${WIDE}`,
].join("\n");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const openById = (page, id) => page.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), id);
const clip = (page) => page.evaluate(() => navigator.clipboard.readText());
const VIEWS = [
  ["pc", { viewport: { width: 1440, height: 900 } }, false],
  ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, false],
  // iPhone のホーム画面アプリ。リンクは Safari で開く形になり、横にコピーが付く
  ["home-app", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" }, true],
];
for (const [tag, options, homeApp] of VIEWS) {
  const ctx = await browser.newContext(options);
  const viewport = options.viewport;
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: B });
  if (homeApp) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, "standalone", { get: () => true }));
  // 外のサイトへは出ない。開いた先の URL だけを見る
  await ctx.route(/^https:\/\/example\.com\//, (route) => route.fulfill({ contentType: "text/html", body: "<title>outside</title>outside" }));
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  await p.waitForTimeout(1200);
  await openById(p, t.id);
  await p.locator(".task-modal .task-steps").waitFor({ timeout: 10_000 }).catch(() => {});
  await p.waitForTimeout(500);
  const steps = p.locator(".task-modal .task-steps");
  const items = await steps.locator("ol > li").evaluateAll((els) => els.map((li) => [...li.childNodes].map((n) => (n.nodeType === 3 ? n.textContent : n.matches?.(".copy-btn") ? "" : n.textContent)).join("")));
  check(`${tag}: each line shows names and text, not URLs or marks`, JSON.stringify(items) === JSON.stringify(SHOWN), JSON.stringify(items));

  // リンク: 名前を押すと、新しい画面で開く
  const links = await steps.locator("a.step-link").evaluateAll((els) => els.map((a) => [a.textContent, a.getAttribute("href"), a.target, a.rel]));
  const href = (u) => (homeApp ? `x-safari-${u}` : u);
  check(
    `${tag}: three links, each with its name and its URL`,
    JSON.stringify(links) === JSON.stringify([
      ["A社の申し込みのページ", href("https://example.com/apply?from=todo"), "_blank", "noreferrer"],
      ["example.com/help", href("https://example.com/help"), "_blank", "noreferrer"],
      ["長い URL の先", href(LONG_URL), "_blank", "noreferrer"],
    ]),
    JSON.stringify(links)
  );
  check(`${tag}: a link looks like a link`, (await steps.locator("a.step-link").first().evaluate((a) => getComputedStyle(a).textDecorationLine)) === "underline");
  check(`${tag}: a URL inside a copy mark is not a link`, (await steps.locator(".step-copy a").count()) === 0 && (await steps.locator("a.step-link", { hasText: "tv/abc" }).count()) === 0);
  if (!homeApp) {
    const [popup] = await Promise.all([ctx.waitForEvent("page", { timeout: 5000 }).catch(() => null), steps.locator("a.step-link").first().click()]);
    await popup?.waitForLoadState().catch(() => {});
    check(`${tag}: pressing the name opens the URL in a new tab`, popup?.url() === "https://example.com/apply?from=todo", String(popup?.url()));
    await popup?.close();
    check(`${tag}: the task stays open behind the new tab`, (await p.locator(".task-modal .title-input").inputValue()) === "ST671 申し込む");
  } else {
    // ホーム画面アプリでは、リンクの横にコピーが付く(Safari で開けない時のため)
    const side = steps.locator("ol .copy-btn");
    check(`${tag}: each link has a copy button beside it`, (await side.count()) === 3 && (await side.first().getAttribute("title")) === "リンクをコピー");
    const box = await side.first().boundingBox();
    check(`${tag}: the copy button beside a link is big enough for a finger`, box.width >= 28 && box.height >= 28, JSON.stringify(box));
    await side.first().click();
    check(`${tag}: the button copies the URL`, (await clip(p)) === "https://example.com/apply?from=todo", await clip(p));
  }

  // コピーする物: 字を押すと、コピーできる
  const chips = steps.locator("button.step-copy");
  check(`${tag}: three things to copy`, JSON.stringify(await chips.locator(".step-copy-text").allTextContents()) === JSON.stringify(["山田 太郎", "https://example.com/tv/abc", WIDE]));
  check(`${tag}: a thing to copy says what pressing does`, (await chips.first().getAttribute("aria-label")) === "「山田 太郎」をコピー" && (await chips.first().getAttribute("title")) === "押すと、コピーする" && (await chips.first().getAttribute("type")) === "button");
  await p.evaluate(() => navigator.clipboard.writeText("before"));
  await chips.first().click();
  await p.waitForTimeout(150);
  check(`${tag}: pressing it copies the text inside`, (await clip(p)) === "山田 太郎", await clip(p));
  check(`${tag}: it shows that the text was copied`, (await chips.first().evaluate((b) => b.classList.contains("copied"))) && (await chips.first().getAttribute("aria-label")) === "「山田 太郎」をコピーしました" && (await chips.nth(1).evaluate((b) => !b.classList.contains("copied"))));
  await chips.nth(1).click();
  await p.waitForTimeout(150);
  check(`${tag}: a URL to paste is copied whole`, (await clip(p)) === "https://example.com/tv/abc", await clip(p));
  await p.waitForTimeout(1700);
  check(`${tag}: the copied mark goes away`, await chips.first().evaluate((b) => !b.classList.contains("copied")) && (await chips.first().getAttribute("aria-label")) === "「山田 太郎」をコピー");
  check(`${tag}: pressing a thing to copy keeps the task as it was`, (await p.locator(".task-modal .title-input").inputValue()) === "ST671 申し込む" && (await steps.count()) === 1);
  const chipBox = await chips.first().boundingBox();
  check(`${tag}: a thing to copy is big enough to press`, chipBox.height >= (viewport.width < 600 ? 28 : 20) && chipBox.width >= 40, JSON.stringify(chipBox));

  // 手順の全部: 見出しの横の印で、番号つきの、ふつうの文をコピーする
  const all = steps.locator(".task-steps-head .copy-btn");
  check(`${tag}: one button copies all the steps`, (await all.count()) === 1 && (await all.getAttribute("title")) === "手順をコピー");
  await all.click();
  await p.waitForTimeout(150);
  check(`${tag}: all the steps are copied as numbered plain text`, (await clip(p)) === PLAIN, await clip(p));
  const allBox = await all.boundingBox();
  const stepsBox = await steps.boundingBox();
  check(`${tag}: the button sits at the right of the heading, inside the block`, allBox.width >= 28 && allBox.height >= 28 && allBox.x + allBox.width <= stepsBox.x + stepsBox.width + 1 && allBox.x > stepsBox.x + stepsBox.width / 2 && allBox.y >= stepsBox.y - 1, JSON.stringify({ allBox, stepsBox }));

  // 切れ目の無い長い物も、枠の中で折り返す
  const spill = await steps.evaluate((el) => [...el.querySelectorAll("ol > li, ol .step-copy")].map((n) => Math.round(n.getBoundingClientRect().right - el.getBoundingClientRect().right)));
  check(`${tag}: long things wrap inside the block`, spill.every((d) => d <= 1) && stepsBox.x >= 0 && stepsBox.x + stepsBox.width <= viewport.width && (await p.evaluate(() => document.documentElement.scrollWidth)) <= viewport.width, JSON.stringify({ spill, stepsBox }));
  await p.screenshot({ path: `${SP}/st671-${tag}.png` });
  check(`${tag}: no page errors`, errors.length === 0, JSON.stringify(errors));
  await ctx.close();
}
await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
