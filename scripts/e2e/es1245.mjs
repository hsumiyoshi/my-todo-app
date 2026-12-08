import http from "node:http";
import { chromium } from "playwright-core";
// #1245: 受付の見積もりの札。1か月の下書き(#1228)は、見積もりの無い物を60分で置く。人間の Todo の多くに見積もりが無かった。
// 人間は「受付が札で出し、押した物だけに付く」を選んだ。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受け、本物の SDK の流れ(SSE)で返す。
// 確かめる事: 受付が scope=no_estimate で読む・札に行ごとの選ぶ欄が出る(はじめは全部選んである)・
// 押すまで付かない・全部外すと押せない・1行外して押すと、選んだ行だけに付く(人間の操作)・
// 次の発言で受付に伝わる・スマホの幅で横に動かない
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
const seeded = { a: null, b: null };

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
      model: "claude-opus-5-5",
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
  if (req.method === "GET" && u.pathname === "/v1/models/claude-opus-5-5")
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-11-01T00:00:00Z" }));
  if (req.method === "POST" && u.pathname === "/v1/messages/count_tokens") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
  if (req.method === "POST" && u.pathname === "/v1/messages") {
    const body = JSON.parse(raw);
    requests.push(body);
    // 見積もりの無い物を読んだ後に、2件の見積もりの札を出す
    if (toolResultOf(body, "toolu_search")) {
      const items = [
        { seq: seeded.a.seq, minutes: 30 },
        { seq: seeded.b.seq, minutes: 45 },
      ];
      return sse(res, { blocks: [{ type: "tool_use", id: "toolu_est", name: "propose_estimates", input: { items } }], stop: "tool_use" });
    }
    if (toolResultOf(body, "toolu_est")) return sse(res, { blocks: [{ type: "text", text: "札を出しました。選んで押すと付きます。" }], stop: "end_turn" });
    const said = userTexts(body).join("\n");
    if (said.includes("ES1245 見積もりを付けて"))
      return sse(res, { blocks: [{ type: "tool_use", id: "toolu_search", name: "search_tasks", input: { scope: "no_estimate", query: "ES1245" } }], stop: "tool_use" });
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
  // 0. 種: 人間の分の Todo を2つ(見積もりなし)と、見積もりのある物を1つ
  seeded.a = (await api("/api/tasks", { method: "POST", body: JSON.stringify({ title: "ES1245 請求書を書く", status: "todo", assigneeType: "human" }) })).task;
  seeded.b = (await api("/api/tasks", { method: "POST", body: JSON.stringify({ title: "ES1245 本棚を片付ける", status: "todo", assigneeType: "human" }) })).task;
  const has = (await api("/api/tasks", { method: "POST", body: JSON.stringify({ title: "ES1245 もう見積もりがある", status: "todo", assigneeType: "human", estimateMin: 20 }) })).task;
  check("0. 種を3つ作る", !!seeded.a?.seq && !!seeded.b?.seq && !!has?.seq, JSON.stringify([seeded.a?.seq, seeded.b?.seq, has?.seq]));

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

  // 1. 見積もりを頼むと、受付が見積もりの無い物を読み、見積もりの札を出す
  await textarea.fill("ES1245 見積もりを付けて");
  await chat.locator(".ai-chat-send .btn.primary").tap();
  const card = chat.locator(".ai-chat-card.estimates");
  await card.waitFor({ timeout: 15000 });
  await chat.locator(".ai-chat-msg.ai", { hasText: "札を出しました。選んで押すと付きます。" }).waitFor({ timeout: 15000 });
  const searched = requests.map((r) => toolResultOf(r, "toolu_search")).find(Boolean);
  const searchText = String(searched?.content ?? "");
  check(
    "1. scope=no_estimate は、見積もりの無い2件だけを返す",
    searchText.startsWith("見積もりの無い物(人間本人が担当の Todo と作業中。2件)") && searchText.includes(`#${seeded.a.seq} `) && searchText.includes(`#${seeded.b.seq} `) && !searchText.includes(`#${has.seq} `),
    searchText.slice(0, 160)
  );
  const estResult = String(requests.map((r) => toolResultOf(r, "toolu_est")).find(Boolean)?.content ?? "");
  check("1. 道具の結果は「まだ付けていません」", estResult === "見積もりの札を出しました(2件)。人間が行を選んで押した物だけに付きます。まだ付けていません。", estResult);
  check("1. 札の題は「見積もりをまとめて付けますか」", (await card.locator(".ai-chat-card-title").textContent()) === "見積もりをまとめて付けますか");
  const rowTexts = (await card.locator(".ai-chat-est-text").allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());
  check(
    "1. 行は「#番号 題名: N分」",
    JSON.stringify(rowTexts) === JSON.stringify([`#${seeded.a.seq} ES1245 請求書を書く: 30分`, `#${seeded.b.seq} ES1245 本棚を片付ける: 45分`]),
    JSON.stringify(rowTexts)
  );
  const boxes = card.locator('input[type="checkbox"]');
  check("1. 行ごとに選ぶ欄があり、はじめは全部選んである", (await boxes.count()) === 2 && (await boxes.nth(0).isChecked()) && (await boxes.nth(1).isChecked()));
  check("1. 札を出しただけでは付かない", (await taskOf(seeded.a.id)).estimateMin == null && (await taskOf(seeded.b.id)).estimateMin == null);

  // 2. 全部外すと押せない。1行だけ選び直して押すと、選んだ行だけに付く
  const applyBtn = card.locator("button", { hasText: "選んだ物に付ける" });
  await boxes.nth(0).tap();
  await boxes.nth(1).tap();
  check("2. 全部外すと「選んだ物に付ける」を押せない", await applyBtn.isDisabled());
  await boxes.nth(0).tap();
  check("2. 1行選ぶと押せる", (await boxes.nth(0).isChecked()) && !(await boxes.nth(1).isChecked()) && (await applyBtn.isEnabled()));
  const rowBox = await card.locator(".ai-chat-est-row label").first().boundingBox();
  check("2. 行は指で押しやすい高さ(36px 以上)", !!rowBox && rowBox.height >= 36, JSON.stringify(rowBox));
  await m.screenshot({ path: `${SP}/es1245-phone-card.png` });
  await applyBtn.tap();
  await card.locator(".ai-hint", { hasText: "1件に付けました" }).waitFor({ timeout: 8000 });
  await m.locator(".app-toast", { hasText: "見積もりを1件に付けました" }).waitFor({ timeout: 8000 });
  const a = await taskOf(seeded.a.id);
  const b = await taskOf(seeded.b.id);
  check("2. 選んだ行だけに付く", a.estimateMin === 30 && b.estimateMin == null, JSON.stringify([a.estimateMin, b.estimateMin]));
  check("2. 人間の操作として付く", a.updatedBy === "human" && b.updatedBy !== "human", JSON.stringify([a.updatedBy, b.updatedBy]));
  const notes = await card.locator(".ai-chat-est-note").allTextContents();
  check("2. 押した後は、行ごとにどうなったかを出す", JSON.stringify(notes) === JSON.stringify(["付けました", "選ばなかったので、付けていません"]), JSON.stringify(notes));
  check("2. 押した後は、選ぶ欄とボタンを出さない", (await card.locator('input[type="checkbox"]').count()) === 0 && (await applyBtn.count()) === 0);

  // 3. 次の発言で、受付に伝わる
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).waitFor({ timeout: 10000 });
  const before = requests.length;
  await textarea.fill("ES1245 ありがとう");
  await chat.locator(".ai-chat-send .btn.primary").tap();
  await chat.locator(".ai-chat-msg.ai", { hasText: "はい。" }).waitFor({ timeout: 15000 });
  const told = requests[before] ? userTexts(requests[before])[0] : "";
  check(
    "3. 【アプリ】の文で、付けた行と外した行を受付に伝える",
    told.includes(`見積もりの札は、人間が押して1件に付けました(#${seeded.a.seq} 30分)。`) && told.includes(`人間が外した行: #${seeded.b.seq}(付けていません)。`),
    told
  );

  // 4. スマホの幅: 横に動かない。札は画面の幅に収まる
  const wide = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("4. 横に動かない", wide <= 0, String(wide));
  const cardBox = await card.boundingBox();
  check("4. 札は画面の幅に収まる", !!cardBox && cardBox.x >= 0 && cardBox.x + cardBox.width <= W, JSON.stringify(cardBox));
  await card.scrollIntoViewIfNeeded();
  await m.screenshot({ path: `${SP}/es1245-phone-done.png` });

  // 5. AI の鍵では、札の口を使えない
  const props = (await pageJson(m, "/api/chat")).conversation?.items?.filter((i) => i.kind === "estimates") ?? [];
  const asAi = await fetch(`${B}/api/chat/proposals/${props[0]?.id}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e", "Content-Type": "application/json" },
    body: JSON.stringify({ action: "estimates", seqs: [seeded.b.seq] }),
  });
  check("5. AI の鍵では、見積もりの札を押せない", props.length === 1 && asAi.status === 403, `${props.length} ${asAi.status}`);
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
