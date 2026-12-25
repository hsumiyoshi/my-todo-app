import { chromium } from "playwright-core";
// #1215 きのうの会話を、毎日ホームで読めるようにする。一言書けば、自分だけの日記に残る。
// 確かめる事: 会話の無い日は出ない・初めて開いた時はまとめがそのまま出る・2度目は1行・開け閉め・一言を残す・
// 書きかけは閉じる時に残る・閉じたらもう出ない・聞き取りの画面で読み返せて直せる・AI の鍵では読めない・スマホで崩れない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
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
  if (result?.isError) throw new Error(result.content?.[0]?.text);
  return JSON.parse(result.content[0].text);
};
const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const DIGEST = `午前に、仕事の相手と来週の段取りを話した。決めた事は2つ。\n夕方に、家族と週末の行き先を話した。\n(タスク無し)会話で出た: 冬の間に本棚を作り替えたい。\n${"長い1行でも、枠からはみ出さずに折り返す。".repeat(6)}`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, extra) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, p };
};
const home = async (p) => {
  await p.goto(`${B}/`);
  await p.locator(".view-title").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(900);
};
try {
  const { ctx, p } = await open({ width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  const card = p.locator("section.recall");
  await home(p);
  check("まとめの無い日は、札を出さない", (await card.count()) === 0);

  // きのうの会話を1件と、そのまとめ
  const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const key = (await (await fetch(`${B}/api/voice/settings`, { headers: { Cookie: cookie } })).json()).key;
  const started = new Date(Date.parse(`${yesterday}T15:00:00+09:00`)).toISOString();
  await fetch(`${B}/api/voice/omi?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "rc-1215", started_at: started, finished_at: new Date(Date.parse(started) + 20 * 60_000).toISOString(), structured: { title: "段取りの話", overview: "来週の段取りを話した" }, transcript_segments: [{ text: "来週の段取りを決めましょう", is_user: true, start: 0, end: 5 }] }),
  });
  await mcp("claude-code:voice", "voice_add_digest", { kind: "day", period_start: yesterday, text: DIGEST });

  // 0. 印も「行は無し」の1行も無いまとめは断る(#1716)。「行は無し」は人間の画面に出さない
  const refused = await mcp("claude-code:voice", "voice_add_digest", { kind: "day", period_start: yesterday, text: "印の無いまとめ" }).then(() => "", (e) => e.message);
  check("0. 印の無いまとめは断り、書き直し方を返す", refused.includes("行の頭に「(タスク無し)」"), refused.slice(0, 80));
  await mcp("claude-code:voice", "voice_add_digest", { kind: "day", period_start: yesterday, text: "午前に段取りを話した\n(タスク無し)の行は無し" });
  const shown = await (await fetch(`${B}/api/recall`, { headers: { Cookie: cookie } })).json();
  check("0. 「行は無し」の1行は、きのうの会話に出さない", JSON.stringify(shown).includes("午前に段取りを話した") && !JSON.stringify(shown).includes("行は無し"), JSON.stringify(shown).slice(0, 120));
  await mcp("claude-code:voice", "voice_add_digest", { kind: "day", period_start: yesterday, text: DIGEST });

  // 1. 初めて開いた時は、まとめがそのまま出る
  await home(p);
  await card.waitFor({ timeout: 10_000 });
  check("1. 押さなくても、まとめが全部読める", (await card.locator(".recall-text").innerText()).includes("冬の間に本棚を作り替えたい") && (await card.locator(".recall-text").innerText()).split("\n").length >= 4);
  const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("1. 横に動かない", over <= 0, String(over));
  const small = await card.evaluate((el) => [...el.querySelectorAll("button, a")].filter((b) => b.getBoundingClientRect().height < 43.5).map((b) => b.textContent));
  check("1. 押す所は高さ44px 以上", small.length === 0, small.join("/"));
  await p.screenshot({ path: `${SP}/rc1215-open.png` });

  // 2. 一言を残す
  const field = card.getByLabel("自分だけの日記");
  const keep = card.getByRole("button", { name: "残す" });
  check("2. 書くまでは「残す」を押せない", await keep.isDisabled());
  await field.fill("本棚の寸法を、頭の中で考えていた");
  await keep.tap();
  await card.getByText("日記に残しました").waitFor({ timeout: 5_000 });
  check("2. 残すと、そう出る", await keep.isDisabled());

  // 3. 2度目は1行。押すと開く
  await home(p);
  await card.waitFor({ timeout: 10_000 });
  const h = (await card.boundingBox()).height;
  check("3. 2度目に開くと、1行にたたんである", (await card.locator(".recall-text").count()) === 0 && h <= 60, String(h));
  await p.screenshot({ path: `${SP}/rc1215-folded.png` });
  await card.getByRole("button", { name: /きのうの会話/ }).tap();
  check("3. 押すと開き、前に書いた一言も出る", (await card.locator(".recall-text").count()) === 1 && (await field.inputValue()) === "本棚の寸法を、頭の中で考えていた");

  // PC でも同じ札が出る。スマホで見た後なので、1行から始まる
  const pc = await open({ width: 1280, height: 900 }, {});
  await home(pc.p);
  const wide = pc.p.locator("section.recall");
  check("PC: スマホで見た後は、PC でも1行から始まる", (await wide.locator(".recall-text").count()) === 0 && (await wide.boundingBox()).height <= 60, String((await wide.boundingBox())?.height));
  await wide.getByRole("button", { name: /きのうの会話/ }).click();
  check("PC: 開くと、まとめと一言が出る", (await wide.locator(".recall-text").innerText()).includes("本棚を作り替えたい") && (await wide.getByLabel("自分だけの日記").inputValue()).includes("本棚の寸法"));
  const box = await wide.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [...el.querySelectorAll("button, a, textarea, p")].every((x) => x.getBoundingClientRect().right <= r.right + 0.5);
  });
  check("PC: 中身が枠からはみ出さない", box);
  await pc.p.screenshot({ path: `${SP}/rc1215-pc.png` });
  await pc.ctx.close();

  // 4. 書きかけのまま閉じても、残る。閉じたら、もう出ない
  await field.fill("本棚の寸法を、頭の中で考えていた。板は杉がいい");
  await card.getByRole("button", { name: "閉じる" }).tap();
  await card.waitFor({ state: "detached", timeout: 5_000 });
  await p.waitForTimeout(400);
  await home(p);
  check("4. 閉じたら、開き直しても出ない", (await card.count()) === 0);

  // 5. 聞き取りの画面で読み返し、直せる
  await p.goto(`${B}/voice`);
  const day = p.locator("section.voice-day").first();
  await day.locator(".voice-day-note p").waitFor({ timeout: 10_000 });
  check("5. その日の欄に、書いた一言が出る(書きかけも残っていた)", (await day.locator(".voice-day-note p").innerText()) === "本棚の寸法を、頭の中で考えていた。板は杉がいい");
  await p.locator("details.voice-digest.diary summary").tap();
  check("5. 日記をまとめて読める", (await p.locator("details.voice-digest.diary summary").innerText()).includes("日記(1日分)") && (await p.locator(".diary-list dd").innerText()).includes("板は杉がいい"));
  await day.getByRole("button", { name: "日記を直す" }).tap();
  await day.getByLabel("自分だけの日記").fill("板は杉にした");
  await day.getByRole("button", { name: "残す" }).tap();
  await day.locator(".voice-day-note p").waitFor({ timeout: 5_000 });
  check("5. 直した文に替わる", (await day.locator(".voice-day-note p").innerText()) === "板は杉にした" && (await p.locator(".diary-list dd").innerText()) === "板は杉にした");
  await p.screenshot({ path: `${SP}/rc1215-voice.png` });

  // 6. AI の鍵では読めない
  const ai = { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:private" };
  const denied = [(await fetch(`${B}/api/recall`, { headers: ai })).status, (await fetch(`${B}/api/voice/digests`, { headers: ai })).status];
  check("6. AI の鍵では、日記の口を断る", denied.every((s) => s === 403), denied.join("/"));
  const context = JSON.stringify(await mcp("claude-code:voice", "voice_digest_context", { kind: "day", period_start: yesterday }));
  check("6. 聞き取りAI がまとめを書く材料にも、日記は入らない", !context.includes("杉"));
  await ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 300));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
