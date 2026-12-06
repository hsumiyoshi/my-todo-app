import { chromium } from "playwright-core";
// #1131 の続き(12/6)。人間は Omi の本体で1日録音し、「声が識別できてない感じ」「見出しが英語になる」と書いた。
// Omi の題名・要約・分類が英語で届いた会話は、聞き取りAIの日本語の題名と要約を先に出す。分類は日本語の札にする。
// 本人の印が1つも無い会話は、全員を「話し手(番号)」と呼び、自分の声の登録を案内する。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const human = (path, init = {}) => fetch(`${B}${path}`, { ...init, headers: { Cookie: cookie, "content-type": "application/json", ...(init.headers ?? {}) } });
  const key = (await (await human("/api/voice/settings")).json()).key;
  const omiPost = (body) => fetch(`${B}/api/voice/omi?key=${encodeURIComponent(key)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const mcp = async (name, args) => {
    const text = await fetch(`${B}/api/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:voice", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }).then((r) => r.text());
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    const res = JSON.parse(line.slice(5)).result;
    return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
  };

  // 1. 英語で届いた Omi の会話(本人の印が無い)。聞き取りAIが日本語の題名と要約を付ける
  const now = Date.now();
  const sent = await omiPost({
    id: "vh-omi-en",
    started_at: new Date(now - 120_000).toISOString(),
    finished_at: new Date(now - 60_000).toISOString(),
    transcript_segments: [
      { text: "VH1131 明日の段取りを決めよう", speaker: "SPEAKER_00", speakerId: 0, is_user: false, start: 0, end: 2 },
      { text: "VH1131 朝は資料を作る", speaker: "SPEAKER_01", speakerId: 1, is_user: false, start: 3, end: 5 },
    ],
    structured: { title: "VH1131 Planning Tomorrow", emoji: "🗓️", overview: "VH1131 They discussed tomorrow's plan.", category: "business", action_items: [], events: [] },
    apps_response: [],
    discarded: false,
  });
  check("setup: the Omi conversation arrived", sent.ok);
  const id = (await (await human("/api/voice?q=VH1131")).json()).conversations?.[0]?.id;
  check("setup: found the conversation", Number.isInteger(id), String(id));
  const done = await mcp("voice_done", { id, title: "VH1131 明日の段取りの相談", summary: "VH1131 明日の朝に資料を作ると決めた" });
  check("setup: the voice AI wrote a Japanese title", !done.error, JSON.stringify(done).slice(0, 120));

  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/voice`);
  const row = p.locator("li.voice-item", { hasText: "VH1131" }).first();
  await row.waitFor({ timeout: 10_000 });
  const title = (await row.locator(".voice-title").textContent()) ?? "";
  check("the headline is the voice AI's Japanese title, with Omi's emoji", title.includes("🗓️ VH1131 明日の段取りの相談"), title);
  check("the English Omi title is not the headline", !title.includes("Planning Tomorrow"), title);

  // 2. 開くと、日本語の要約が先。Omi の英語の要約はたたむ。分類は日本語の札
  await row.locator("button.voice-row").click();
  const summary = (await row.locator(".voice-body > .voice-summary").first().textContent()) ?? "";
  check("opening shows the Japanese summary first", summary.includes("VH1131 明日の朝に資料を作ると決めた"), summary);
  const omiFold = row.locator("details.voice-ai-summary", { hasText: "Omi の要約(英語)" });
  check("Omi's English summary is folded", (await omiFold.count()) === 1 && !(await omiFold.evaluate((d) => d.open)));
  await omiFold.locator("summary").click();
  check("the Omi category shows in Japanese", ((await row.locator(".voice-omi-head").textContent()) ?? "") === "仕事");

  // 3. 全文: 本人の印が無いので、全員を「話し手(番号)」と呼び、自分の声の登録を案内する
  await row.getByRole("button", { name: /全文を見る/ }).click();
  const segs = row.locator(".voice-segments li");
  await segs.first().waitFor({ timeout: 5000 });
  check("no-user-voice hint is shown", ((await row.locator(".voice-no-user").textContent()) ?? "").includes("Omi アプリで自分の声を登録"));
  const labels = await row.locator(".voice-speaker").allTextContents();
  check("speakers are 話し手(番号), not 相手", JSON.stringify(labels) === JSON.stringify(["話し手(0)", "話し手(1)"]), JSON.stringify(labels));

  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("no sideways scroll at phone width", overflow <= 0, String(overflow));
  await p.screenshot({ path: new URL("./out/vh1131-phone.png", import.meta.url).pathname, fullPage: true });
  check("no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
} finally {
  await browser.close();
}
console.log(fail === 0 ? "ALL PASS" : `FAILED ${fail}`);
process.exit(fail === 0 ? 0 : 1);
