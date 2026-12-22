import http from "node:http";
import { chromium } from "playwright-core";
// #1510: 受付の札で、タスクに時刻(始まりと終わり)を入れる。前は、人間が「10:00-11:00」と言っても、予定日と見積もりしか入らなかった。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受け、本物の SDK の流れ(SSE)で返す。
// 確かめる事: タスクの札に「日 10:00〜11:00 にやる・見積もり 60分」が出る・押すと時間枠つきのタスクになる・
// 直す札に「時刻 なし → 日 14:00〜15:30」と見積もりの行が出る・押すと付く・1日の画面に時刻つきで出る・スマホの幅で横に動かない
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
const seeded = { dentist: null };

// 明後日(日本時間。run.sh が TZ を合わせる)
const d = new Date(Date.now() + 2 * 86400000);
const DAY = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const MD = `${d.getMonth() + 1}/${d.getDate()}`;

// ---- 偽の Claude API ----
const requests = [];
const lastUser = (body) => body.messages.filter((m) => m.role === "user").at(-1);
const toolResultOf = (body, id) => lastUser(body).content.find((b) => b.type === "tool_result" && b.tool_use_id === id);
const userTexts = (body) =>
  lastUser(body)
    .content.filter((b) => b.type === "text")
    .map((b) => b.text);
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
    if (toolResultOf(body, "toolu_task")) return sse(res, { blocks: [{ type: "text", text: "札を出しました。押すとタスクになります。" }], stop: "end_turn" });
    if (toolResultOf(body, "toolu_change")) return sse(res, { blocks: [{ type: "text", text: "直す札を出しました。押すと直ります。" }], stop: "end_turn" });
    const said = userTexts(body).join("\n");
    // 2回目の発言には、1枚目の札を押した事が【アプリ】の文で入る(「TM1510 ピアノ…」を含む)。先に歯医者を見る
    if (said.includes("TM1510 歯医者"))
      return sse(res, { blocks: [{ type: "tool_use", id: "toolu_change", name: "propose_change", input: { seq: seeded.dentist.seq, time: "14:00-15:30" } }], stop: "tool_use" });
    if (said.includes("TM1510 ピアノ"))
      return sse(res, {
        blocks: [
          {
            type: "tool_use",
            id: "toolu_task",
            name: "propose_task",
            input: { title: "TM1510 ピアノの付き添い", description: "子どものピアノに付き添う", assignee: "human", scheduled_date: DAY, time: "10:00-11:00" },
          },
        ],
        stop: "tool_use",
      });
    return sse(res, { blocks: [{ type: "text", text: "はい。" }], stop: "end_turn" });
  }
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const api = (path, init = {}) =>
  fetch(`${B}${path}`, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e", "Content-Type": "application/json", ...(init.headers ?? {}) } }).then((r) => r.json());
const taskOf = async (id) => (await api(`/api/tasks/${id}`)).task;
const pageJson = (page, url, init) =>
  page.evaluate(
    async ([u, i]) => {
      const r = await fetch(u, i ?? undefined);
      return { status: r.status, ...(await r.json().catch(() => ({}))) };
    },
    [url, init ?? null]
  );

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 0. 種: 予定日だけがある人間の分のタスク
  seeded.dentist = (await api("/api/tasks", { method: "POST", body: JSON.stringify({ title: "TM1510 歯医者", status: "todo", assigneeType: "human", scheduledDate: DAY }) })).task;
  check("0. 種を作る", !!seeded.dentist?.seq && seeded.dentist.timeBlockStart == null, JSON.stringify(seeded.dentist?.seq));

  const W = 390;
  const H = 844;
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.goto(`${B}/`);
  const key = await pageJson(m, "/api/chat/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: GOOD_KEY }) });
  check("0. 鍵を入れる", key.status === 200, JSON.stringify(key));

  await m.locator(".chat-fab").tap();
  const chat = m.locator("section.ai-chat");
  await chat.waitFor({ timeout: 8000 });
  const textarea = chat.locator(".ai-chat-compose textarea");

  // 1. 時刻を言うと、タスクの札に時刻と見積もりが出る
  await textarea.fill(`TM1510 ピアノ ${MD} 10:00-11:00`);
  await chat.locator(".ai-chat-send .btn.primary").tap();
  const card = chat.locator(".ai-chat-card", { hasText: "TM1510 ピアノの付き添い" });
  await card.waitFor({ timeout: 15000 });
  await chat.locator(".ai-chat-msg.ai", { hasText: "札を出しました。押すとタスクになります。" }).last().waitFor({ timeout: 15000 });
  const taskResult = String(requests.map((r) => toolResultOf(r, "toolu_task")).find(Boolean)?.content ?? "");
  check("1. 道具の結果に時刻と見積もり", taskResult === `札を出しました(担当: あなた・時刻 ${MD} 10:00〜11:00・見積もり 60分)。人間が押すとタスクになります。まだタスクではありません。`, taskResult);
  const when = (await card.locator(".ai-chat-card-when").textContent())?.trim();
  check("1. 札に「日 10:00〜11:00 にやる・見積もり 60分」", when === `${MD} 10:00〜11:00 にやる・見積もり 60分`, when);
  await m.screenshot({ path: `${SP}/tm1510-phone-card.png` });

  // 2. 押すと、時間枠つきのタスクになる(人間の操作)
  await card.locator("button", { hasText: "タスクにする" }).tap();
  const made = card.locator(".ai-link", { hasText: "にしました" });
  await made.waitFor({ timeout: 8000 });
  const seq = Number(((await made.textContent()) ?? "").replace(/[^0-9]/g, ""));
  const list = (await api(`/api/tasks?q=${encodeURIComponent(`#${seq}`)}`)).tasks ?? [];
  const piano = list.find((t) => t.seq === seq);
  check(
    "2. 押すと時間枠・予定日・見積もりの付いたタスクになる",
    !!piano && piano.timeBlockStart === `${DAY}T10:00:00` && piano.timeBlockEnd === `${DAY}T11:00:00` && piano.scheduledDate === DAY && piano.estimateMin === 60 && piano.createdBy === "human",
    JSON.stringify(piano && [piano.timeBlockStart, piano.timeBlockEnd, piano.scheduledDate, piano.estimateMin, piano.createdBy])
  );

  // 3. 直す札に「時刻」と「見積もり」の行が出る。押すと付く
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).waitFor({ timeout: 10000 });
  await textarea.fill("TM1510 歯医者は14時から15時半");
  await chat.locator(".ai-chat-send .btn.primary").tap();
  await chat.locator(".ai-chat-msg.ai", { hasText: "直す札を出しました。押すと直ります。" }).last().waitFor({ timeout: 15000 });
  const changeResult = String(requests.map((r) => toolResultOf(r, "toolu_change")).find(Boolean)?.content ?? "");
  check("3. 道具の結果に時刻と見積もり", changeResult === `#${seeded.dentist.seq} を直す札を出しました(時刻: なし → ${MD} 14:00〜15:30、見積もり: なし → 90分)。人間が押すと直ります。まだ直していません。`, changeResult);
  const change = chat.locator(".ai-chat-card", { hasText: "TM1510 歯医者" }).filter({ has: m.locator(".ai-chat-change") });
  await change.waitFor({ timeout: 15000 });
  const lines = (await change.locator(".ai-chat-change li").allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());
  check("3. 直す札の行は「時刻 なし → 日 14:00〜15:30」と「見積もり なし → 90分」", JSON.stringify(lines) === JSON.stringify([`時刻 なし → ${MD} 14:00〜15:30`, "見積もり なし → 90分"]), JSON.stringify(lines));
  check("3. 札を出しただけでは付かない", (await taskOf(seeded.dentist.id)).timeBlockStart == null);
  await change.locator("button", { hasText: "直す" }).tap();
  await change.locator(".ai-link, .ai-hint", { hasText: "直しました" }).first().waitFor({ timeout: 8000 });
  const dentist = await taskOf(seeded.dentist.id);
  check(
    "3. 押すと時間枠と見積もりが付く(人間の操作)",
    dentist.timeBlockStart === `${DAY}T14:00:00` && dentist.timeBlockEnd === `${DAY}T15:30:00` && dentist.estimateMin === 90 && dentist.updatedBy === "human",
    JSON.stringify([dentist.timeBlockStart, dentist.timeBlockEnd, dentist.estimateMin, dentist.updatedBy])
  );

  // 4. スマホの幅: 横に動かない。札は画面の幅に収まる
  const wide = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("4. 横に動かない", wide <= 0, String(wide));
  const cardBox = await card.boundingBox();
  check("4. 札は画面の幅に収まる", !!cardBox && cardBox.x >= 0 && cardBox.x + cardBox.width <= W, JSON.stringify(cardBox));
  await m.screenshot({ path: `${SP}/tm1510-phone-change.png` });

  // 5. 1日の画面に、時刻つきで出る
  await m.goto(`${B}/timeline?mode=day&date=${DAY}`);
  const pianoBlock = m.locator(`.time-block[aria-label="10:00–11:00 TM1510 ピアノの付き添い"]`);
  const dentistBlock = m.locator(`.time-block[aria-label="14:00–15:30 TM1510 歯医者"]`);
  await pianoBlock.waitFor({ timeout: 10000 });
  check("5. 1日の画面に、札から作ったタスクが時刻つきで出る", (await pianoBlock.count()) === 1);
  check("5. 1日の画面に、直す札で時刻を付けたタスクが時刻つきで出る", (await dentistBlock.count()) === 1);
  await m.screenshot({ path: `${SP}/tm1510-phone-day.png` });
  await ctx.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  mock.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
