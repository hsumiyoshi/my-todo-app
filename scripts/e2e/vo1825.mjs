import { writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
// #1825 の1つ目: 秘書の窓で、マイクのボタンを1回押して話し、話し終わると文にして自動で送る。
// マイクには、作った音(声のように大きさが揺れる音と、間の静けさ)を流す。OpenAI と Claude は偽の物で受ける。
// 確かめる事: 鍵の欄・話し終わりで送る事・考えている間に送らない事・「まだ話す」・声の印が秘書に渡る事・
// 聞き取りの失敗から録った音でやり直せる事・やめるとマイクが切れる事・声が無ければ止まる事・画面の収まり
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const CLAUDE_KEY = "sk-ant-api03-e2e-good-key-000000000000";
const SPEECH_KEY = "sk-e2e-good-speech-key-0000000000";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const json = (res, status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

// ---- 偽の OpenAI ----
const heard = [];
let next = { status: 200, body: { text: "明日の10時に、電池を買う。" } };
const speech = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (req.headers.authorization !== `Bearer ${SPEECH_KEY}`) return json(res, 401, { error: { code: "invalid_api_key", type: "invalid_request_error" } });
  const raw = Buffer.concat(chunks).toString("latin1");
  const fields = [...raw.matchAll(/name="([^"]+)"(?:; filename="([^"]+)")?\r\n(?:Content-Type: ([^\r\n]+)\r\n)?\r\n([\s\S]*?)\r\n--/g)].map((m) => ({ name: m[1], file: m[2], type: m[3], bytes: m[4].length, text: Buffer.from(m[4], "latin1").toString("utf8") }));
  heard.push(fields);
  if (fields.find((f) => f.name === "file")?.file === "voice.wav") return json(res, 200, { text: "" });
  // 画面を見に行くのは0.5秒おきなので、「文にしています」を見逃さない長さにする
  setTimeout(() => json(res, next.status, next.body), 1500);
});
await new Promise((ok) => speech.listen(Number(process.env.SPEECH_MOCK_PORT ?? 4028), "127.0.0.1", ok));

// ---- 偽の Claude ----
const asked = [];
const claude = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const path = new URL(req.url, "http://x").pathname;
  if (path.startsWith("/v1/models/")) return json(res, 200, { type: "model", id: "claude-opus-5-6", display_name: "x", created_at: "2026-11-01T00:00:00Z" });
  if (path.endsWith("count_tokens")) return json(res, 200, { input_tokens: 12 });
  asked.push(JSON.parse(raw));
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, output_tokens: 1 } } });
  ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "明日の10時ですね。" } });
  ev("content_block_stop", { index: 0 });
  ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  ev("message_stop", {});
  res.end();
});
await new Promise((ok) => claude.listen(Number(process.env.CLAUDE_MOCK_PORT ?? 4027), "127.0.0.1", ok));
const lastAsked = () => asked.at(-1).messages.at(-1).content.filter((b) => b.type === "text").map((b) => b.text).join("\n");

// ---- マイクに流す音。[長さ(秒), 声か] ----
function wav(name, parts) {
  const rate = 48_000;
  const total = parts.reduce((n, [s]) => n + s * rate, 0);
  const b = Buffer.alloc(44 + total * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + total * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(total * 2, 40);
  let i = 0;
  let phase = 0;
  for (const [sec, voice] of parts)
    for (let k = 0; k < sec * rate; k++, i++) {
      const t = k / rate;
      phase += (2 * Math.PI * (140 + 30 * Math.sin(2 * Math.PI * 0.7 * t))) / rate;
      let v = (Math.random() - 0.5) * 0.0006;
      if (voice) for (let h = 1; h <= 12; h++) v += (Math.sin(phase * h) / h) * 0.22 * Math.max(0, Math.sin(2 * Math.PI * 2 * t)) ** 0.5;
      b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2);
    }
  const file = join(tmpdir(), `vo1825-${process.pid}-${name}.wav`);
  writeFileSync(file, b);
  return file;
}
const launch = (file) =>
  chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${file}%noloop`, "--autoplay-policy=no-user-gesture-required"],
  });
async function open(browser, opts) {
  const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...opts });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  // 開いたマイクを数える(切った後に、開いたままの物が無いか)
  await p.addInitScript(() => {
    window.__tracks = [];
    const md = navigator.mediaDevices;
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => {
      const s = await orig(c);
      window.__tracks.push(...s.getTracks());
      return s;
    };
  });
  await p.goto(`${B}/`);
  await p.waitForSelector(".view-title");
  return p;
}
const phoneOpts = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
const openMics = (p) => p.evaluate(() => window.__tracks.filter((t) => t.readyState === "live").length);
const post = (p, url, body) => p.evaluate(async ([u, b]) => ((r) => r.json().then((d) => ({ status: r.status, ...d })))(await fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) })), [url, body]);
const mic = ".mic-btn";
const fits = async (p, label) => {
  const r = await p.evaluate(() => {
    const el = document.querySelector(".voice-panel") ?? document.querySelector(".ai-chat-compose");
    const box = el.getBoundingClientRect();
    const small = [...document.querySelectorAll(".voice-panel button, .mic-btn")].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 36).map((b) => b.textContent);
    return { over: document.documentElement.scrollWidth - window.innerWidth, right: Math.round(box.right), bottom: Math.round(box.bottom), w: window.innerWidth, h: window.innerHeight, small };
  });
  check(`${label}: 画面に収まり、押す所が小さすぎない`, r.over <= 0 && r.right <= r.w && r.bottom <= r.h && !r.small.length, JSON.stringify(r));
};

// 静か1秒 → 声3秒 → 考える1.5秒 → 声1.5秒 → 静か
const talk = wav("talk", [[1, 0], [3, 1], [1.5, 0], [1.5, 1], [40, 0]]);
const quiet = wav("quiet", [[60, 0]]);
let browser = await launch(talk);
try {
  let p = await open(browser, phoneOpts);
  await post(p, "/api/tasks", { title: "【ベランダ】プランターの土を替える", status: "todo" });
  await post(p, "/api/tasks", { title: "モンステラの植え替え", status: "todo", project: "private" });
  await post(p, "/api/chat/key", { key: CLAUDE_KEY });

  // ---- 1. 鍵 ----
  await p.click(".chat-fab");
  await p.locator(mic).waitFor();
  const size = await p.locator(mic).boundingBox();
  check("1. スマホのマイクのボタンは、大きい", size.width >= 56 && size.height >= 56, `${size.width}×${size.height}`);
  await fits(p, "1. 書く欄");
  const tall = (pg) => pg.evaluate(() => [...document.querySelectorAll(".ai-chat-send > *")].filter((e) => e.offsetParent && e.getBoundingClientRect().height > 64).map((e) => e.className));
  check("1. マイクのボタンの行で、文が縦に潰れない", (await tall(p)).length === 0, (await tall(p)).join());
  await p.click(mic);
  await p.locator(".speech-key").waitFor();
  check("1. 鍵が無い時は、鍵の欄が開く(マイクは開かない)", (await openMics(p)) === 0);
  const give = async (k) => {
    await p.fill(".speech-key input", k);
    await p.locator(".speech-key").getByRole("button", { name: "入れる" }).click();
  };
  await give(CLAUDE_KEY);
  await p.locator(".app-toast", { hasText: "これは秘書(Claude)の鍵です" }).waitFor();
  check("1. 秘書の鍵と取り違えたら、そう伝える", true);
  await give("sk-wrong-speech-key-00000000000000");
  await p.locator(".app-toast", { hasText: "鍵が使えませんでした" }).waitFor();
  check("1. 使えない鍵は入れない", (await p.evaluate(async () => (await (await fetch("/api/chat")).json()).speech.key.set)) === false);
  await give(SPEECH_KEY);
  await p.locator(".app-toast", { hasText: "声の鍵を入れました" }).waitFor();
  await p.locator(".speech-key").waitFor({ state: "detached" });
  check("1. 使える鍵を入れると、欄が閉じる", true);
  check("1. 鍵の文字は、どこにも返さない", !(await p.evaluate(async () => (await fetch("/api/chat")).text())).includes(SPEECH_KEY));

  // ---- 2. 話し終わると送る ----
  const n = heard.length;
  await p.click(mic);
  await p.locator(".voice-panel.on").waitFor();
  const t0 = Date.now();
  check("2. マイクが入っている印が出る", (await p.locator(".voice-rec").innerText()).includes("マイク オン"));
  await p.locator(".voice-panel.heard").waitFor({ timeout: 6000 });
  await fits(p, "2. 聞いている間");
  await p.screenshot({ path: `${SP}/vo1825-listen.png` });
  await p.locator(".voice-panel.hearing").waitFor({ timeout: 20000 });
  const took = Date.now() - t0;
  check("2. 考えて黙った1.5秒では送らず、話し終わってから送る", took > 8000 && took < 13_000, `${took}ms`);
  check("2. 話し終わったら、マイクを切る", (await openMics(p)) === 0);
  await p.screenshot({ path: `${SP}/vo1825-hearing.png` });
  await p.locator(".ai-chat-log", { hasText: "明日の10時ですね。" }).waitFor({ timeout: 15000 });
  check("2. 文になった声が、自分の発言として残る", (await p.locator(".ai-msg.me .ai-msg-body").last().innerText()).includes("明日の10時に、電池を買う。"));
  check("2. 送った後、書く欄は空に戻る", (await p.locator(".ai-chat-compose textarea").inputValue()) === "" && (await p.locator(".voice-panel").count()) === 0);
  check("2. 声で話した発言だと、秘書に伝わる", lastAsked().includes("人間が声で話した物を文にしました") && lastAsked().includes("明日の10時に、電池を買う。"));
  const f = heard.at(-1);
  const words = f.filter((x) => x.name === "keywords[]").map((x) => x.text);
  const file = f.find((x) => x.name === "file");
  check("2. 聞き取りに送るのは1回", heard.length === n + 1);
  check("2. 音と、モデルと、日本語の印を送る", /^voice\.(webm|mp4)$/.test(file.file) && file.bytes > 5000 && f.some((x) => x.name === "model" && x.text === "gpt-transcribe") && f.some((x) => x.name === "languages[]" && x.text === "ja"), JSON.stringify({ file: file.file, type: file.type, bytes: file.bytes }));
  check("2. 計画の名前と、題名の中の名前を先に渡す。私生活のタスクは渡さない", words.includes("ベランダ") && words.includes("プランター") && !words.includes("モンステラ"), words.join(" ").slice(0, 200));
  const spend = await p.evaluate(async () => (await (await fetch("/api/chat")).json()).speech.spend);
  check("2. 使った費用を数える", spend.usd > 0.0005 && spend.usd < 0.002 && spend.cap === 20, JSON.stringify(spend));

  // ---- 3. 自分で送る・まだ話す・書きかけ ----
  next = { status: 200, body: { text: "2つ目の話" } };
  await p.fill(".ai-chat-compose textarea", "書きかけ");
  await p.click(mic);
  await p.locator(".voice-panel.heard").waitFor({ timeout: 6000 });
  await p.getByRole("button", { name: "まだ話す" }).click();
  await p.waitForTimeout(11_000);
  check("3. 「まだ話す」を押すと、黙っても送らない", (await p.locator(".voice-panel.on").count()) === 1);
  await p.screenshot({ path: `${SP}/vo1825-hold.png` });
  await p.locator(".voice-panel").getByRole("button", { name: "送る" }).click();
  await p.waitForFunction(() => [...document.querySelectorAll(".ai-msg.me .ai-msg-body")].at(-1)?.textContent.includes("2つ目の話"), null, { timeout: 15000 });
  check("3. 書きかけの文の後ろに足して送る", (await p.locator(".ai-msg.me .ai-msg-body").last().innerText()).replace(/\s+/g, " ").includes("書きかけ 2つ目の話"));
  await p.waitForFunction(() => !document.querySelector(".mic-btn")?.disabled, null, { timeout: 15000 });

  // ---- 4. 聞き取りの失敗・やめる ----
  next = { status: 429, body: { error: { code: "project_spend_limit_exceeded", type: "x" } } };
  const talks = asked.length;
  await p.click(mic);
  await p.locator(".voice-panel.heard").waitFor({ timeout: 6000 });
  await p.locator(".voice-panel").getByRole("button", { name: "送る" }).click();
  await p.locator(".voice-panel.held").waitFor({ timeout: 10000 });
  check("4. 聞き取れない時は、訳を出す", (await p.locator(".voice-say").innerText()).includes("月の上限に届いています"));
  await fits(p, "4. 止まった時");
  await p.screenshot({ path: `${SP}/vo1825-held.png` });
  next = { status: 200, body: { text: "録った分から" } };
  await p.getByRole("button", { name: "録った分を聞き取る" }).click();
  await p.locator(".ai-msg.me", { hasText: "録った分から" }).waitFor({ timeout: 15000 });
  check("4. 話し直さなくても、録った分から送れる", true);
  await p.waitForFunction(() => !document.querySelector(".mic-btn")?.disabled, null, { timeout: 15000 });
  check("4. 失敗した回は、秘書に送らない", asked.length === talks + 1, `${asked.length - talks}`);
  const h = heard.length;
  await p.click(mic);
  await p.locator(".voice-panel.on").waitFor();
  await p.waitForTimeout(500);
  await p.locator(".voice-panel").getByRole("button", { name: "やめる" }).click();
  await p.locator(".voice-panel").waitFor({ state: "detached" });
  check("4. やめると、マイクが切れて、何も送らない", (await openMics(p)) === 0 && heard.length === h);
  await p.click(mic);
  await p.locator(".voice-panel.on").waitFor();
  await p.getByRole("button", { name: /の窓を閉じる/ }).click();
  await p.waitForTimeout(500);
  check("4. 窓を閉じても、マイクが切れる", (await openMics(p)) === 0);

  // ---- 5. 口の守り ----
  const ai = await fetch(`${B}/api/speech?ms=1000`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "x-actor-id": "claude-code:app-dev", "content-type": "audio/webm" }, body: "x" });
  const aiKey = await fetch(`${B}/api/speech/key`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "x-actor-id": "claude-code:app-dev", "content-type": "application/json" }, body: JSON.stringify({ key: null }) });
  const anon = await fetch(`${B}/api/speech`, { method: "POST", headers: { "content-type": "audio/webm" }, body: "x" });
  check("5. 声の口は、人間の画面だけが使える", ai.status === 403 && aiKey.status === 403 && anon.status === 401, `${ai.status} ${aiKey.status} ${anon.status}`);

  // ---- 6. PC ----
  const q = await open(browser, { viewport: { width: 1280, height: 900 } });
  await q.waitForTimeout(500);
  await q.evaluate(() => window.dispatchEvent(new CustomEvent("todo:chat-toggle", { detail: { open: true } })));
  await q.locator(mic).waitFor();
  check("6. PC でも、マイクのボタンの行で文が縦に潰れない", (await tall(q)).length === 0, (await tall(q)).join());
  await q.locator(".ai-chat-compose").screenshot({ path: `${SP}/vo1825-pc-rest.png` });
  await q.click(mic);
  await q.locator(".voice-panel.heard").waitFor({ timeout: 6000 });
  await fits(q, "6. PC");
  await q.screenshot({ path: `${SP}/vo1825-pc.png` });
  await q.locator(".voice-panel").getByRole("button", { name: "やめる" }).click();
  await browser.close();

  // ---- 7. 声が無い時 ----
  browser = await launch(quiet);
  p = await open(browser, phoneOpts);
  await p.click(".chat-fab");
  const before = heard.length;
  await p.click(mic);
  await p.locator(".voice-panel.held").waitFor({ timeout: 20000 });
  check("7. 声が無ければ、送らずにマイクを切る", (await p.locator(".voice-say").innerText()).includes("声が聞こえなかった") && heard.length === before && (await openMics(p)) === 0);
  await p.getByRole("button", { name: "閉じる", exact: true }).click();
  check("7. 閉じると、書く欄に戻る", await p.locator(".ai-chat-compose textarea").isVisible());
} catch (e) {
  check("途中で止まった", false, String(e).slice(0, 600));
} finally {
  await browser.close().catch(() => {});
  speech.close();
  claude.close();
}
check("画面のエラーが無い", errors.length === 0, errors.join(" / ").slice(0, 300));
console.log(fail ? `NG ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
