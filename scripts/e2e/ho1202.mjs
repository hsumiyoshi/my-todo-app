import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import path from "node:path";
// #1202 その2: 聞き取りAIが書く「事業AIへ」「開発AIへ」の短い引き継ぎ。宛先の AI だけが自分宛てを読み、
// 人間は聞き取りの画面で、1日のまとめと一緒に宛先と「読んだ」かを見る。見張り(queue-check)は、まだ読んでいない物で起こす。
// scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
const ROOT = path.resolve(new URL(".", import.meta.url).pathname, "../..");
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
let rpcId = 1;
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const result = JSON.parse(line ? line.slice(5) : text).result;
  return { isError: !!result?.isError, text: result?.content?.[0]?.text ?? "" };
};
/** 見張りを1回だけ回し、引き継ぎの欄があるかを返す */
const watch = (actor) => {
  let out = "";
  try {
    out = execFileSync("node", [path.join(ROOT, "scripts/queue-check.mjs")], {
      env: { PATH: process.env.PATH, TODO_URL: B, TODO_API_TOKEN: TOKEN, TODO_ACTOR: actor, TODO_PROJECT: "none" },
      encoding: "utf8",
    });
  } catch (e) {
    out = e.stdout ?? "";
  }
  return (JSON.parse(out).items ?? []).find((i) => i.bucket === "handoff") ?? null;
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo", deviceScaleFactor: 1 });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const key = (await (await fetch(`${B}/api/voice/settings`, { headers: { Cookie: cookie } })).json()).key;

  // 昨日(日本時間)の会話を1つ
  const now = Date.now();
  const yesterday = new Date(now - 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const started = new Date(Date.parse(`${yesterday}T15:00:00+09:00`)).toISOString();
  const posted = await fetch(`${B}/api/voice/omi?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "ho-1202",
      started_at: started,
      finished_at: new Date(Date.parse(started) + 20 * 60_000).toISOString(),
      transcript_segments: [{ text: "HO1202 展示会の話と、アプリの話", speaker: "SPEAKER_00", is_user: true, start: 0, end: 2 }],
      structured: { title: "HO1202 打ち合わせ", overview: "HO1202", category: "work", action_items: [], events: [] },
      apps_response: [],
      discarded: false,
    }),
  });
  check("setup: yesterday's conversation arrived", posted.ok);

  // 聞き取りAIが、1日のまとめと引き継ぎを書く
  check("setup: the day digest", !(await mcp("claude-code:voice", "voice_add_digest", { kind: "day", period_start: yesterday, text: "HO1202 打ち合わせが1件\n(タスク無し)の行は無し" })).isError);
  const money = await mcp("claude-code:voice", "voice_add_handoff", { day: yesterday, area: "business", text: "部品代は5,000円と会話で出た" });
  check("an amount in a handoff is refused", money.isError && money.text.includes("金額"), money.text.slice(0, 120));
  const biz = await mcp("claude-code:voice", "voice_add_handoff", { day: yesterday, area: "business", text: "展示会で聞いた現場の困りごとが会話で出た" });
  check("the voice AI writes the business handoff", !biz.isError, biz.text.slice(0, 120));
  const dev = await mcp("claude-code:voice", "voice_add_handoff", { day: yesterday, area: "dev", text: "週の集計の表がスマホで見づらいと会話で出た" });
  check("the voice AI writes the dev handoff", !dev.isError, dev.text.slice(0, 120));
  check("other AIs cannot write a handoff", (await mcp("claude-code:app-dev", "voice_add_handoff", { day: yesterday, area: "dev", text: "x" })).isError);
  const ctxDay = JSON.parse((await mcp("claude-code:voice", "voice_digest_context", { kind: "day", period_start: yesterday })).text);
  check("the day's material shows what was handed off", ctxDay.handoffs?.dev === "週の集計の表がスマホで見づらいと会話で出た", JSON.stringify(ctxDay.handoffs));

  // 見張り: 事業AI の子は、まだ読んでいない引き継ぎで起きる
  const woke = watch("claude-code:haruki-lifelog");
  check("the watcher wakes the business AI's child on an unread handoff", !!woke && woke.title.includes(yesterday), JSON.stringify(woke));

  // 人間の画面: 1日のまとめの中に、宛先と「まだ読んでいない」
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/voice`);
  const day = p.locator(".voice-day", { has: p.locator(".voice-item", { hasText: "HO1202" }) });
  check("yesterday's day group shows", await day.waitFor({ timeout: 10_000 }).then(() => true, () => false));
  const details = day.locator("details.voice-digest.day");
  await details.locator("summary").click();
  const list = details.locator("dl.voice-handoffs");
  const text = (await list.textContent()) ?? "";
  check("both handoffs show with their recipient", text.includes("事業AIへ") && text.includes("開発AIへ") && text.includes("展示会で聞いた現場") && text.includes("スマホで見づらい"), text);
  check("neither is read yet", (text.match(/まだ読んでいない/g) ?? []).length === 2, text);

  // 開発AI が読む: 自分宛てだけ。読んだ印が付く
  const devRead = JSON.parse((await mcp("claude-code:app-dev", "voice_handoff", {})).text);
  check("the dev AI reads only its own handoff", devRead.handoffs.length === 1 && devRead.handoffs[0].area === "dev" && devRead.handoffs[0].unread === true, JSON.stringify(devRead).slice(0, 200));
  const bizAsks = JSON.parse((await mcp("claude-code:haruki", "voice_handoff", { area: "dev" })).text);
  check("the business AI cannot read the dev handoff", bizAsks.area === "business" && bizAsks.handoffs.every((h) => h.area === "business"), JSON.stringify(bizAsks).slice(0, 200));
  check("an AI without a recipient is refused", (await mcp("claude-code:suggest", "voice_handoff", {})).isError);
  check("after reading, the business AI's watcher stays quiet", watch("claude-code:haruki-lifelog") === null);

  await p.reload();
  await day.waitFor({ timeout: 10_000 });
  await details.locator("summary").click();
  const after = (await details.locator("dl.voice-handoffs").textContent()) ?? "";
  check("the screen shows both as read", (after.match(/読んだ/g) ?? []).length === 2 && !after.includes("まだ読んでいない"), after);
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("the page does not scroll sideways on a phone", wide <= 0, String(wide));
  await p.screenshot({ path: `${SP}/ho1202-voice.png`, fullPage: false });
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
