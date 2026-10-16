// E2E テスト。ビルド済みのアプリを空のデータベースで起動し、偽のマイク(Chromium)で1日の流れを通す。
//   npm run build && bash scripts/e2e.sh
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN
import fs from "node:fs";
import { chromium } from "playwright-core";

const B = process.env.E2E_BASE ?? "http://127.0.0.1:4040";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const OUT = new URL("./out", import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });
let fail = 0;
const check = (name, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", name, info);
};

/** セッションの役: MCP の道具を呼ぶ */
async function mcp(name, args = {}) {
  const r = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const t = await r.text();
  const line = t.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line ? line.slice(5) : t).result;
  if (res.isError) throw new Error(res.content[0].text);
  return JSON.parse(res.content[0].text);
}

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.grantPermissions(["microphone"], { origin: B });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

// ログインしないと開けない。セッションの取り出し口はトークンが要る
const anon = await fetch(`${B}/`, { redirect: "manual" });
check("home needs login", anon.status === 307 || anon.status === 302, String(anon.status));
check("pending needs token", (await fetch(`${B}/api/agent/pending`)).status === 401);
await page.goto(`${B}/login`);
await page.fill("input[type=password]", PASSWORD);
await page.click("button[type=submit]");
await page.waitForURL(`${B}/`);

// 1日目: 問いがまだ無い → セッションが用意する
const status0 = await mcp("renshu_status");
const today = status0.today;
check("session is asked to prepare today's question", status0.pending.some((p) => p.kind === "question" && p.date === today), JSON.stringify(status0.pending));
check("waiting text before the question", (await page.locator(".waiting").textContent()).includes("まだ届いていません"));
await mcp("prepare_question", { date: today, question: "この構成で、1つ壊れたら全部止まる所はどこ?", material: "work", source: "AWS Well-Architected 信頼性の柱" });
await page.reload();
check("question shows with material", (await page.locator(".q-text").first().textContent()).includes("1つ壊れたら") && (await page.locator(".chip.material-work").count()) === 1);
check("send is off before recording", await page.locator("button.send").isDisabled());

// 調子 → 録音(偽のマイク) → 送る
await page.locator(".chip-btn", { hasText: "ふつう" }).tap();
await page.waitForSelector(".chip-btn.on");
const record = async (kind, ms = 2500) => {
  const box = page.locator(`.recorder[data-kind=${kind}]`);
  await box.locator(".rec-btn").tap();
  await page.waitForTimeout(ms);
  await box.locator(".rec-btn.recording").tap();
  await box.locator(".recorder-done").waitFor({ timeout: 10000 });
};
await record("answer");
check("recording saved and playable", (await page.locator(".recorder[data-kind=answer] audio").count()) === 1);
await page.screenshot({ path: `${OUT}/today-recorded.png`, fullPage: true });
await page.locator("button.send").tap();
await page.locator(".waiting", { hasText: "「なぜ」が届く" }).waitFor();

// セッション: 仕事を見て、録音を取り出し、「なぜ」を返す
const pend = await (await fetch(`${B}/api/agent/pending`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
check("watcher sees the why work", pend.items.some((i) => i.kind === "why" && i.date === today), JSON.stringify(pend));
const day1 = await mcp("get_day", { date: today });
const rec = day1.recordings.find((r) => r.kind === "answer");
check("recording has a download url", !!rec && rec.url.endsWith(`/api/agent/recordings/${rec.id}`) && rec.durationMs > 1500, JSON.stringify(rec));
const audio = await fetch(`${B}/api/agent/recordings/${rec.id}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
const bytes = (await audio.arrayBuffer()).byteLength;
check("session downloads the audio", audio.status === 200 && audio.headers.get("content-type").startsWith("audio/") && bytes === rec.bytes, `${audio.status} ${bytes}`);
check("audio download needs the token", (await fetch(`${B}/api/agent/recordings/${rec.id}`)).status === 401);
await mcp("ask_why", { date: today, why: "なぜ、そこが一番先に止まると考えた?" });

// 「なぜ」に答えて送る
await page.reload();
check("why shows", (await page.locator(".why .q-text").textContent()).includes("なぜ、そこが"));
await record("why");
await page.locator("button.send").tap();
await page.locator(".waiting", { hasText: "返りが届く" }).waitFor();

// セッション: 返りを書き、要点を残す
await mcp("give_feedback", {
  date: today,
  summary: "結論から言えた。理由の2段目が弱い",
  notes: ["「〜的な」を減らす", "主語を先に言う"],
  techniques: ["結論を先に言う"],
  metrics: { seconds: 58, charsPerMin: 290, pauses: 3, fillers: 6 },
  transcripts: { answer: "ロードバランサーが1台だけで…", why: "全部の通信がそこを通るので…" },
  new_point: { text: "単一障害点は前もって二重にする", cue: "1つ壊れたら全部止まる所", due: today },
});
await page.reload();
check("feedback shows", (await page.locator(".fb-summary").textContent()).includes("結論から言えた") && (await page.locator(".fb-metrics").textContent()).includes("「えー」など 6回"));
await page.screenshot({ path: `${OUT}/today-feedback.png`, fullPage: true });

// 2日目(明日の分): 前の要点を言い直す。要点そのものは出さない
const tomorrow = new Date(`${today}T00:00:00Z`);
tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
const d2 = tomorrow.toISOString().slice(0, 10);
const st = await mcp("renshu_status");
const point = st.duePoints[0];
check("due point offered to the session", point?.cue === "1つ壊れたら全部止まる所", JSON.stringify(st.duePoints));
await mcp("prepare_question", { date: d2, question: "このニュースを1分で説明し、意見を言い切って", material: "news", recall_point_id: point.id });
await page.goto(`${B}/day/${d2}`);
check("recall cue shows without the point itself", (await page.locator(".hint", { hasText: "見ずに言い直して" }).textContent()).includes("1つ壊れたら全部止まる所") && !(await page.content()).includes("前もって二重にする"));
await page.locator(".chip-btn", { hasText: "寝不足" }).tap();
await page.locator(".hint", { hasText: "寝不足の日は" }).waitFor();
check("tired day asks only for the recall", (await page.locator(".recorder").count()) === 1 && (await page.locator(".recorder[data-kind=recall]").count()) === 1);
await page.screenshot({ path: `${OUT}/day2-tired.png`, fullPage: true });

// これまで
await page.goto(`${B}/history`);
check("history lists both days", (await page.locator(".history li").count()) === 2 && (await page.locator(".history", { hasText: "結論から言えた" }).count()) === 1);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
