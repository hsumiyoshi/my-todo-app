import fs from "node:fs";
import http from "node:http";
import { chromium } from "playwright-core";
import Database from "better-sqlite3";
// #1177: 受付のチャットに写真を添える。人間は「受付チャットに画像を添付できるようにする」と頼んだ。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受ける。
// 確かめる事: スマホで写真を選ぶ・縮めて文と一緒に送る・受付に画像で届く・写真から読んだ札に写真の数が出る・
// 札を押すとタスクに写真が付く・写真だけでも送れる・写真の口は人間だけ・PC は貼り付けでも添えられる
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const MOCK_PORT = Number(process.env.CLAUDE_MOCK_PORT ?? 4027);
const GOOD_KEY = "sk-ant-api03-e2e-good-key-000000000000";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

// ---- 偽の Claude API ----
const requests = [];
const lastUser = (body) => body.messages.filter((m) => m.role === "user").at(-1);
const hasToolResult = (body) => lastUser(body).content.some((b) => b.type === "tool_result");
async function sse(res, { blocks, stop }) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", {
    message: {
      id: `msg_${requests.length}`,
      type: "message",
      role: "assistant",
      model: "claude-opus-5-6",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1800, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  });
  for (const [i, b] of blocks.entries()) {
    if (b.type === "text") {
      ev("content_block_start", { index: i, content_block: { type: "text", text: "" } });
      ev("content_block_delta", { index: i, delta: { type: "text_delta", text: b.text } });
    } else {
      ev("content_block_start", { index: i, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      ev("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    ev("content_block_stop", { index: i });
  }
  ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 30 } });
  ev("message_stop", {});
  res.end();
}
const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  let raw = "";
  for await (const c of req) raw += c;
  const key = req.headers["x-api-key"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key !== GOOD_KEY) return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid" } }));
  if (req.method === "GET" && u.pathname === "/v1/models/claude-opus-5-6")
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-11-01T00:00:00Z" }));
  if (req.method === "POST" && u.pathname === "/v1/messages/count_tokens") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
  if (req.method === "POST" && u.pathname === "/v1/messages") {
    const body = JSON.parse(raw);
    requests.push(body);
    if (hasToolResult(body)) return sse(res, { blocks: [{ type: "text", text: "札を出しました。押すとタスクになります。" }], stop: "end_turn" });
    const said = lastUser(body)
      .content.filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    if (said.includes("CH1177 このチラシ"))
      return sse(res, {
        blocks: [
          { type: "text", text: "チラシの説明会ですね。" },
          { type: "tool_use", id: "toolu_flyer", name: "propose_task", input: { title: "CH1177 説明会に申し込む", description: "チラシの説明会。締切までに申し込む", assignee: "human", with_attachments: true } },
        ],
        stop: "tool_use",
      });
    return sse(res, { blocks: [{ type: "text", text: "写真を読みました。" }], stop: "end_turn" });
  }
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const pageJson = (page, url, init) =>
  page.evaluate(
    async ([u, i]) => {
      const r = await fetch(u, i ?? undefined);
      return { status: r.status, ...(await r.json().catch(() => ({}))) };
    },
    [url, init ?? null]
  );
const api = async (path) => (await fetch(`${B}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // ---- スマホ ----
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.goto(`${B}/`);
  const key = await pageJson(m, "/api/chat/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: GOOD_KEY }) });
  check("0. 鍵を入れる", key.status === 200, JSON.stringify(key));
  // 写真を作る(紙のチラシ)
  const mk = async (page, w, h, name, type) => {
    const b64 = await page.evaluate(
      ([w, h, type]) => {
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const x = c.getContext("2d");
        x.fillStyle = "#fff";
        x.fillRect(0, 0, w, h);
        x.fillStyle = "#222";
        x.font = "48px sans-serif";
        for (let y = 80; y < h; y += 90) x.fillText(`説明会 12月20日まで申し込み(${y})`, 40, y);
        return c.toDataURL(type).split(",")[1];
      },
      [w, h, type]
    );
    const f = `${SP}/ch1177-${name}`;
    fs.writeFileSync(f, Buffer.from(b64, "base64"));
    return f;
  };
  const flyer = await mk(m, 1600, 1200, "flyer.jpg", "image/jpeg");

  await m.locator(".chat-fab").tap();
  const chat = m.locator("section.ai-chat");
  await chat.waitFor({ timeout: 8000 });
  const photoBtn = chat.locator("button[aria-label='秘書への発言に写真を添える']");
  check("1. スマホ: 書く欄の下に「写真」のボタン", await photoBtn.isVisible());
  await chat.locator(".ai-chat-compose input[type=file][accept^='image/*']").setInputFiles([flyer]);
  await chat.locator(".ai-chat-compose .capture-thumb").first().waitFor({ timeout: 10000 });
  check("1. 選んだ写真を、書く欄の上に小さく並べる", (await chat.locator(".ai-chat-compose .capture-thumb").count()) === 1);
  const send = chat.locator(".ai-chat-send .btn.primary");
  check("1. 写真だけでも「送る」を押せる", await send.isEnabled());
  const wide = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("1. 写真のボタンを足しても、横に動かない", wide <= 0, String(wide));
  const sendBox = await send.boundingBox();
  check("1. 送るボタンは、画面の中に見える", !!sendBox && sendBox.x + sendBox.width <= 390 && sendBox.y + sendBox.height <= 844, JSON.stringify(sendBox));
  await chat.locator(".ai-chat-compose textarea").fill("CH1177 このチラシ、申し込んでおきたい");
  await send.tap();
  const card = chat.locator(".ai-chat-card", { hasText: "CH1177 説明会に申し込む" });
  await card.waitFor({ timeout: 15000 });

  // 受付に、画像で届いた
  const first = requests[0];
  const u = first && lastUser(first);
  const kinds = u ? u.content.map((b) => b.type) : [];
  const img = u?.content.find((b) => b.type === "image");
  check("2. 受付には、写真を文の前に画像で送る", JSON.stringify(kinds) === JSON.stringify(["text", "image", "text"]), JSON.stringify(kinds));
  check("2. 画像は JPEG の base64。縮めた大きさ", img?.source?.type === "base64" && img.source.media_type === "image/jpeg" && img.source.data.length > 1000, img ? `${img.source.media_type} ${img.source.data.length}` : "none");
  check("2. 【アプリ】の文で、写真の枚数を伝える", (u?.content[0].text ?? "").includes("人間は写真を1枚添えました。"));
  check("2. 送った後は、書く欄の写真を外す", (await chat.locator(".ai-chat-compose .capture-thumb").count()) === 0);

  // 自分の発言に写真が出る。写真の口は人間だけ
  const shown = chat.locator(".ai-chat-msg.me .ai-chat-photos img").first();
  await shown.waitFor({ timeout: 8000 });
  const loaded = await shown.evaluate((el) => el.complete && el.naturalWidth > 0);
  check("3. 自分の発言に、添えた写真が出る(読める)", loaded);
  const natural = await shown.evaluate((el) => el.naturalWidth);
  check("3. 写真は縮めて送る(幅 1280px まで)", natural === 1280, String(natural));
  const src = await shown.getAttribute("src");
  const asAi = await fetch(`${B}${src}`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e" } });
  check("3. 写真の口は、AI の鍵では読めない", asAi.status === 403, String(asAi.status));

  // 札: 写真の数を出し、押すとタスクに写真が付く
  check("4. 写真から読んだ札は、押す前に写真の数を出す", (await card.locator(".ai-chat-card-photos").textContent())?.includes("押すと、写真 1枚も付けます"));
  await card.locator("button", { hasText: "タスクにする" }).tap();
  await card.locator(".ai-link").waitFor({ timeout: 8000 });
  check("4. 押した後は「写真 1枚を付けました」", (await card.locator(".ai-chat-card-photos").textContent())?.includes("写真 1枚を付けました"));
  const made = ((await api(`/api/tasks?q=${encodeURIComponent("CH1177 説明会に申し込む")}`)).tasks ?? [])[0];
  check("4. タスクができる", !!made);
  // タスクの写真は、画面の口が無いので台帳を読んで確かめる(読むだけ)
  const db = new Database(process.env.E2E_DB, { readonly: true });
  const atts = made ? db.prepare("SELECT mime, width FROM attachments WHERE task_id = ?").all(made.id) : [];
  db.close();
  check("4. タスクに写真が付く(縮めた JPEG)", atts.length === 1 && atts[0].mime === "image/jpeg" && atts[0].width === 1280, JSON.stringify(atts));
  check("4. タスクの説明に、写真の1行が入る", (made?.description ?? "").includes("📎 写真 1枚を添えました"), made?.description);

  // 写真だけの発言: 文が無いので「タスクにする」は出さない
  await chat.locator(".ai-chat-compose input[type=file][accept^='image/*']").setInputFiles([flyer]);
  await chat.locator(".ai-chat-compose .capture-thumb").first().waitFor({ timeout: 10000 });
  await send.tap();
  await chat.locator(".ai-chat-msg.ai", { hasText: "写真を読みました。" }).waitFor({ timeout: 15000 });
  const lastMe = chat.locator(".ai-chat-msg.me").last();
  // 返事の文が出た時に、自分の発言の写真はまだ読み込み中の事がある
  await lastMe.locator(".ai-chat-photos img").waitFor({ timeout: 8000 }).catch(() => {});
  check("5. 写真だけでも送れる", (await lastMe.locator(".ai-chat-photos img").count()) === 1);
  check("5. 写真だけの発言には「タスクにする」を出さない", (await lastMe.locator("button", { hasText: "タスクにする" }).count()) === 0);
  const photoOnly = lastUser(requests.at(-1)).content.map((b) => b.type);
  check("5. 写真だけの時は、空の文を送らない", JSON.stringify(photoOnly) === JSON.stringify(["text", "image"]), JSON.stringify(photoOnly));
  await m.screenshot({ path: `${SP}/ch1177-phone.png` });
  await ctx.close();

  // ---- PC: 貼り付けでも添えられる ----
  const pctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, timezoneId: "Asia/Tokyo" });
  await pctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  await p.locator(".sidebar .nav-button", { hasText: "秘書と話す" }).click();
  const pchat = p.locator("section.ai-chat");
  await pchat.waitFor({ timeout: 8000 });
  await pchat.locator(".ai-chat-compose textarea").evaluate(async (el) => {
    const c = document.createElement("canvas");
    c.width = 600;
    c.height = 400;
    const x = c.getContext("2d");
    x.fillStyle = "#fff";
    x.fillRect(0, 0, 600, 400);
    x.fillStyle = "#c00";
    x.font = "40px sans-serif";
    x.fillText("エラーの画面", 40, 200);
    const blob = await new Promise((ok) => c.toBlob(ok, "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "shot.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await pchat.locator(".ai-chat-compose .capture-thumb").first().waitFor({ timeout: 10000 }).catch(() => {});
  check("6. PC: 書く欄にスクショを貼ると、写真として添える", (await pchat.locator(".ai-chat-compose .capture-thumb").count()) === 1);
  check("6. 貼った画像は、文の欄に入らない", (await pchat.locator(".ai-chat-compose textarea").inputValue()) === "");
  await pctx.close();
} finally {
  await browser.close();
  mock.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
