import http from "node:http";
import { chromium } from "playwright-core";
// #1156: 受付のチャット。AI の画面で受付の AI と話し、札とあなたの発言から1回でタスクを作る。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受け、本物の SDK の流れ(SSE)で返す。
// 確かめる事: 鍵の確かめ・書くそばから出る返事・道具の往復・札からタスク・発言からタスク・
// 前の発言を書き換えずに送る事・同時に2つ受けない事・AI の鍵を断る事・スマホのタブと書く欄の位置
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const MOCK_PORT = Number(process.env.CLAUDE_MOCK_PORT ?? 4027);
const GOOD_KEY = "sk-ant-api03-e2e-good-key-000000000000";
// ワークスペースを選ばずに作った鍵: モデルの情報は読めるが、数える・話しかけるは 400(12/6 の本番で起きた)
const ORG_KEY = "sk-ant-api03-e2e-org-wide-key-0000000000";
const WORKSPACE_400 = {
  type: "error",
  error: {
    type: "invalid_request_error",
    message: "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use.",
  },
};
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

// ---- 偽の Claude API ----
const requests = [];
// 直す札(#1161)で直すタスクの番号。画面のテストの中で作ってから入れる
const target = { seq: 0 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastUserText = (body) => {
  const last = body.messages.at(-1);
  if (last.role !== "user") return "";
  return last.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
};
const hasToolResult = (body) => body.messages.at(-1).content.some((b) => b.type === "tool_result");

async function sse(res, { blocks, stop, delay = 0 }) {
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
      usage: { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
    },
  });
  for (const [i, b] of blocks.entries()) {
    if (b.type === "thinking") {
      ev("content_block_start", { index: i, content_block: { type: "thinking", thinking: "", signature: "" } });
      ev("content_block_delta", { index: i, delta: { type: "signature_delta", signature: `sig-${requests.length}` } });
    } else if (b.type === "text") {
      ev("content_block_start", { index: i, content_block: { type: "text", text: "" } });
      for (const part of b.parts) {
        if (delay) await sleep(delay);
        ev("content_block_delta", { index: i, delta: { type: "text_delta", text: part } });
      }
    } else if (b.type === "tool_use") {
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
  // SDK 1.x は鍵を Authorization: Bearer で送る(前の版は x-api-key)
  const key = req.headers["x-api-key"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key === ORG_KEY) {
    if (req.method === "GET" && u.pathname === "/v1/models/claude-opus-5-6")
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-11-01T00:00:00Z" }));
    return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify(WORKSPACE_400));
  }
  if (key !== GOOD_KEY) {
    return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
  }
  if (req.method === "GET" && u.pathname === "/v1/models/claude-opus-5-6") {
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-11-01T00:00:00Z" }));
  }
  if (req.method === "POST" && u.pathname === "/v1/messages/count_tokens") {
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
  }
  if (req.method === "POST" && u.pathname === "/v1/messages") {
    const body = JSON.parse(raw);
    requests.push({ body, beta: String(req.headers["anthropic-beta"] ?? "") });
    const said = lastUserText(body);
    if (hasToolResult(body)) return sse(res, { blocks: [{ type: "thinking" }, { type: "text", parts: ["札を出しました。", "押すとタスクになります。"] }], stop: "end_turn" });
    if (said.includes("牛乳"))
      return sse(res, {
        blocks: [
          { type: "thinking" },
          { type: "text", parts: ["札を出します。"] },
          { type: "tool_use", id: "toolu_milk", name: "propose_task", input: { title: "CH1156 牛乳を買う", assignee: "human", description: "帰りにスーパーで" } },
        ],
        stop: "tool_use",
      });
    if (said.includes("ずらして"))
      return sse(res, {
        blocks: [{ type: "thinking" }, { type: "tool_use", id: "toolu_change", name: "propose_change", input: { seq: target.seq, scheduled_date: "2031-08-03" } }],
        stop: "tool_use",
      });
    if (said.includes("予定を教えて"))
      return sse(res, { blocks: [{ type: "tool_use", id: "toolu_day", name: "get_day", input: { date: "2031-08-03" } }], stop: "tool_use" });
    if (said.includes("ゆっくり")) return sse(res, { blocks: [{ type: "text", parts: ["ゆっくり", "書いて", "います。"] }], stop: "end_turn", delay: 700 });
    return sse(res, { blocks: [{ type: "thinking" }, { type: "text", parts: ["はい、", "了解です。"] }], stop: "end_turn", delay: 150 });
  }
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

// 人間の画面と同じ道(ログインのクッキー)で読む。テストの要求の道では、http のクッキーが付かない
const pageJson = (page, url, init) =>
  page.evaluate(
    async ([u, i]) => {
      const r = await fetch(u, i ?? undefined);
      return { status: r.status, ...(await r.json().catch(() => ({}))) };
    },
    [url, init ?? null]
  );
const apiTasks = async (q) =>
  (await (await fetch(`${B}/api/tasks?q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json()).tasks ?? [];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // ---- PC ----
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/ai`);
  const bizCol = p.locator('section.ai-col[aria-label="事業AI"]');
  await bizCol.waitFor({ timeout: 15000 });
  const chat = p.locator("section.ai-chat");
  check("1. PC: 受付の窓は、はじめは閉じている", (await chat.count()) === 0);
  const widthBefore = (await bizCol.boundingBox()).width;
  await p.locator(".header-tools button", { hasText: "秘書と話す" }).click();
  await chat.waitFor({ timeout: 8000 });
  // #1178: PC は、今日の予定と同じ右の列に置く(前は右側に重ねていて、開発 AI の列が隠れた)
  check("1. PC: 上の「受付」で、本文の右の列に受付が開く(#1178)", (await chat.getAttribute("class")).includes("pane"));
  const colsBox = await p.locator(".ai-cols").boundingBox();
  const chatBox = await chat.boundingBox();
  const widthAfter = (await bizCol.boundingBox()).width;
  check("1. 受付は、AI の列に重ならない(#1178)", colsBox.x + colsBox.width <= chatBox.x + 1, JSON.stringify({ colsBox, chatBox }));
  check("1. 今日の予定の列は、受付に場所を譲って細くたたむ(#1178)", (await p.locator(".today-rail.closed").count()) === 1);
  // 1366px で AI の列は 1つ 200px 以上残る(前の重ねる窓は、幅を変えずに上に重なっていた)
  check("1. AI の列は、題名が読める幅のまま(#1178)", widthAfter >= 200, `${widthBefore} -> ${widthAfter}`);
  const keyBox = chat.locator(".ai-chat-key");
  await keyBox.waitFor({ timeout: 8000 }).catch(() => {});
  check("1. 鍵が無い時は、鍵の入れ方と欄を出し、書く欄は閉じる", (await keyBox.isVisible()) && (await chat.locator(".ai-chat-compose textarea").isDisabled()));

  // AI の鍵では使えない
  const asAi = await ctx.request.get(`${B}/api/chat`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e" } });
  check("2. AI の鍵では読めない(人間の画面だけ)", asAi.status() === 403, String(asAi.status()));

  // 2. 違う鍵は断る
  await keyBox.locator("input").fill("sk-ant-api03-e2e-wrong-key-99999999999");
  await keyBox.locator("button", { hasText: "入れる" }).click();
  await p.locator(".app-toast", { hasText: "この鍵は使えませんでした" }).waitFor({ timeout: 8000 }).then(
    () => check("2. 使えない鍵は、確かめて断る", true),
    () => check("2. 使えない鍵は、確かめて断る", false)
  );
  // ワークスペースを選ばずに作った鍵は、貼った時に断り、作り直しを案内する
  await keyBox.locator("input").fill(ORG_KEY);
  await keyBox.locator("button", { hasText: "入れる" }).click();
  await p.locator(".app-toast", { hasText: "ワークスペースを選ばずに作った鍵" }).waitFor({ timeout: 8000 }).then(
    () => check("2. ワークスペースを選ばずに作った鍵は、貼った時に断り、作り直しを案内する", true),
    () => check("2. ワークスペースを選ばずに作った鍵は、貼った時に断り、作り直しを案内する", false)
  );
  check("2. 断った鍵は入れない", (await pageJson(p, "/api/chat")).key?.set === false);
  await keyBox.locator("input").fill(GOOD_KEY);
  await keyBox.locator("button", { hasText: "入れる" }).click();
  await keyBox.waitFor({ state: "detached", timeout: 8000 }).catch(() => {});
  const box0 = chat.locator(".ai-chat-compose textarea");
  const state1 = await pageJson(p, "/api/chat");
  check("3. 使える鍵を入れると、書く欄が開く。鍵の文字は返さない", state1.key?.set && state1.key?.source === "screen" && !JSON.stringify(state1).includes(GOOD_KEY) && !(await box0.isDisabled()));

  // 4. 話しかけ: 書くそばから出る
  const box = chat.locator(".ai-chat-compose textarea");
  await box.fill("こんにちは");
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).click();
  await chat.locator(".ai-chat-msg.ai", { hasText: "はい、了解です。" }).waitFor({ timeout: 10000 });
  check("4. 送ると、受付の返事が出る", true);
  check("4. 送った文は欄から消える", (await box.inputValue()) === "");

  // 5. 札: 道具の往復 → 札 → 押すとタスク
  await box.fill("牛乳を買うのをタスクにして");
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).click();
  const card = chat.locator(".ai-chat-card", { hasText: "CH1156 牛乳を買う" });
  await card.waitFor({ timeout: 10000 });
  // 書いている途中の吹き出し(.live)は、保存した返事と一瞬だけ並ぶ。保存した方を待つ
  await chat.locator(".ai-chat-msg.ai:not(.live)", { hasText: "押すとタスクになります。" }).waitFor({ timeout: 10000 });
  check("5. 受付が出した札が、担当と一緒に出る", (await card.locator(".ai-chat-card-who").textContent()) === "あなた");
  await card.locator("button", { hasText: "タスクにする" }).click();
  await card.locator(".ai-link", { hasText: /^#\d+ にしました$/ }).waitFor({ timeout: 8000 });
  const milk = (await apiTasks("CH1156 牛乳"))[0];
  check("5. 札を押すと、人間のタスクが Todo にできる(#1484)", milk?.status === "todo" && milk?.assigneeType === "human" && /帰りにスーパーで/.test(milk?.description ?? ""), JSON.stringify(milk?.status));

  // 6. 自分の発言を1回でタスクに
  await box.fill("CH1156 歯医者に電話 明日10:00");
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).click();
  const mine = chat.locator(".ai-chat-msg.me", { hasText: "CH1156 歯医者に電話" });
  await mine.waitFor({ timeout: 8000 });
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).waitFor({ timeout: 10000 });
  await mine.locator("button", { hasText: "タスクにする" }).click();
  await mine.locator(".ai-link", { hasText: /^#\d+ にしました$/ }).waitFor({ timeout: 8000 });
  const dentist = (await apiTasks("CH1156 歯医者"))[0];
  check("6. 自分の発言を押すと、記法どおりの日時でタスクになる", dentist?.status === "todo" && dentist?.timeBlockStart?.slice(11, 16) === "10:00", JSON.stringify([dentist?.status, dentist?.timeBlockStart]));

  // 6b. 直す札(#1161): 受付が出した札を押すと、人間の操作として直る
  const made = await (
    await fetch(`${B}/api/tasks`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e", "Content-Type": "application/json" },
      body: JSON.stringify({ title: "CH1161 資料を送る", status: "todo", scheduledDate: "2031-08-01" }),
    })
  ).json();
  target.seq = made.task.seq;
  await box.fill("CH1161 資料の予定を3日にずらして");
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).click();
  const change = chat.locator(".ai-chat-card.change", { hasText: "CH1161 資料を送る" });
  await change.waitFor({ timeout: 10000 });
  check("6b. 直す札に、変わる所が「前 → 後」で出る", ((await change.locator(".ai-chat-change li").first().textContent()) ?? "").replace(/\s+/g, " ").trim() === "予定日 8/1 → 8/3");
  check("6b. 札を出しただけでは直らない", (await apiTasks("CH1161 資料"))[0]?.scheduledDate === "2031-08-01");
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).waitFor({ timeout: 10000 });
  await change.locator("button", { hasText: "直す" }).click();
  await change.locator(".ai-link", { hasText: `#${target.seq} を直しました` }).waitFor({ timeout: 8000 });
  const moved = (await apiTasks("CH1161 資料"))[0];
  check("6b. 押すと直り、人間の操作として残る", moved?.scheduledDate === "2031-08-03" && moved?.updatedBy === "human", JSON.stringify([moved?.scheduledDate, moved?.updatedBy]));

  // 6c. その日の予定を読む(#1160): 受付の道具が、サーバーでタスクを読んで返す
  await box.fill("CH1160 8/3の予定を教えて");
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).click();
  await chat.locator(".ai-chat-msg.me", { hasText: "CH1160 8/3の予定を教えて" }).waitFor({ timeout: 8000 });
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).waitFor({ timeout: 10000 });
  const dayResult = requests.map((r) => r.body.messages.at(-1).content.find((c) => c.type === "tool_result" && c.tool_use_id === "toolu_day")).find(Boolean);
  check("6c. その日の予定の道具が、直したタスクを読んで返す", /CH1161 資料を送る/.test(String(dayResult?.content ?? "")), String(dayResult?.content ?? "").slice(0, 120));

  // 7. 送った形: 前の発言を書き換えない(考えた跡とキャッシュのため)
  const bodies = requests.map((r) => r.body);
  let prefixOk = true;
  for (let i = 1; i < bodies.length; i++) {
    const prev = bodies[i - 1].messages;
    const cur = bodies[i].messages;
    for (let j = 0; j < prev.length - 1; j++) if (JSON.stringify(prev[j]) !== JSON.stringify(cur[j])) prefixOk = false;
    if (JSON.stringify(bodies[i].system) !== JSON.stringify(bodies[0].system) || JSON.stringify(bodies[i].tools) !== JSON.stringify(bodies[0].tools)) prefixOk = false;
  }
  check("7. 呼ぶたびに、前の発言・決まり文・道具を同じまま送る", prefixOk && bodies.length >= 4, `呼び出し ${bodies.length}回`);
  const b0 = bodies[0];
  check(
    "7. モデルは今の版。考える量・代わりのモデル・キャッシュを付け、流す形で受ける",
    b0.model === "claude-opus-5-6" && b0.output_config?.effort === "medium" && b0.fallbacks === "default" && b0.cache_control?.type === "ephemeral" && b0.stream === true,
    JSON.stringify({ model: b0.model, effort: b0.output_config, fb: b0.fallbacks })
  );
  check("7. 代わりのモデルと考えた跡の扱いの beta を付ける", /server-side-fallback-2026-07-01/.test(requests[0].beta) && /thinking-binding-controls-2026-08-01/.test(requests[0].beta), requests[0].beta);
  const toolTurn = bodies.find((b) => b.messages.at(-1).content.some((c) => c.type === "tool_result"));
  const thought = toolTurn?.messages.at(-2).content.find((c) => c.type === "thinking");
  check("7. 道具の結果と一緒に、考えた跡をそのまま送り返す", toolTurn?.messages.at(-1).content[0].tool_use_id === "toolu_milk" && !!thought?.signature, JSON.stringify(thought));

  // 8. 同時に2つ受けない
  await box.fill("ゆっくり書いて");
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).click();
  await chat.locator(".ai-chat-msg.live").waitFor({ timeout: 5000 });
  const second = await pageJson(p, "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "割り込み" }) });
  check("8. 返事を書いている間の次の発言は断る(409)", second.status === 409, String(second.status));
  check("8. 書いている間は、送るボタンを止める", await chat.locator(".ai-chat-send .btn.primary").isDisabled());
  await chat.locator(".ai-chat-msg.ai", { hasText: "ゆっくり書いています。" }).waitFor({ timeout: 10000 });

  // 9. 新しい話
  await chat.locator(".ai-chat-head button", { hasText: "新しい話" }).click();
  await chat.locator(".ai-chat-divider", { hasText: "前の話" }).waitFor({ timeout: 8000 });
  await box.fill("こんにちは2");
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).click();
  await chat.locator(".ai-chat-msg.me", { hasText: "こんにちは2" }).waitFor({ timeout: 8000 });
  await chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" }).waitFor({ timeout: 10000 });
  check("9. 新しい話では、前の話を送らない", requests.at(-1).body.messages.length === 1, String(requests.at(-1).body.messages.length));
  await p.screenshot({ path: `${SP}/ch1156-pc.png` });

  // 10. 窓を閉じる・開いたままを覚える
  await p.reload();
  await chat.waitFor({ timeout: 8000 });
  check("10. 開いた窓は、開き直しても開いたまま(端末に覚える)", (await chat.count()) === 1);
  await chat.locator(".ai-chat-head button[aria-label='秘書の窓を閉じる']").click();
  check("10. ×で窓を閉じる", (await p.locator("section.ai-chat").count()) === 0);
  await p.locator(".header-tools button", { hasText: "秘書と話す" }).click();
  await chat.waitFor();
  await chat.locator(".ai-chat-compose textarea").press("Escape");
  check("10. Esc でも閉じる", (await p.locator("section.ai-chat").count()) === 0);

  // 10b. どの画面からでも開く(#1170): ホームのサイドバーの「受付と話す」で、同じ窓が開く。画面を移っても開いたまま
  await p.goto(`${B}/`);
  await p.locator(".sidebar .nav-button", { hasText: "秘書と話す" }).click();
  await chat.waitFor({ timeout: 8000 });
  await chat.locator(".ai-chat-msg").first().waitFor({ timeout: 8000 });
  check("10b. ホームでも、サイドバーの「受付と話す」で受付の窓が開き、前の話が出る", (await chat.getAttribute("class")).includes("pane"));
  check("10b. サイドバーの「受付と話す」は、開いている印になる", (await p.locator(".sidebar .nav-button", { hasText: "秘書と話す" }).getAttribute("aria-pressed")) === "true");
  await p.locator(".sidebar a[href='/ai']").click();
  await p.waitForURL(`${B}/ai`);
  await p.locator(".header-tools button", { hasText: "秘書と話す" }).waitFor({ timeout: 8000 });
  check("10b. 画面を移っても、窓は開いたまま(窓は1つだけ)", (await p.locator("section.ai-chat").count()) === 1);
  // 印は、画面を描いた後に窓の様子を読んで付ける(読み込みの直後は、まだ付いていない事がある)
  const pressed = await p
    .locator(".header-tools button[aria-pressed='true']", { hasText: "秘書と話す" })
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  check("10b. AI 画面の「受付」も、開いている印になる", pressed);
  await p.locator(".header-tools button", { hasText: "秘書と話す" }).click();
  check("10b. AI 画面の「受付」で、同じ窓を閉じる", (await p.locator("section.ai-chat").count()) === 0);
  const railOpen = await p
    .locator(".today-rail:not(.closed)")
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  check("10b. 受付を閉じると、今日の予定の列が元に戻る(#1178)", railOpen);

  // 13. PC の置き場所(#1178): 右の列は今日の予定と場所を分け合う。広い画面は両方並べ、狭い PC は重ねる
  await p.locator(".header-tools button", { hasText: "秘書と話す" }).click();
  await chat.waitFor({ timeout: 8000 });
  const reopen = p.locator(".today-rail.closed .rail-reopen");
  check("13. たたんだ今日の予定は、押すと受付を閉じる印を持つ", (await reopen.getAttribute("aria-label")) === "秘書の窓を閉じて、今日のタイムラインを開く");
  await reopen.click();
  const railBack = await p
    .locator(".today-rail:not(.closed)")
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  check("13. たたんだ「今日の予定」を押すと、受付を閉じて今日の予定を出す", railBack && (await p.locator("section.ai-chat").count()) === 0);
  const scrollX = async () => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await p.setViewportSize({ width: 1700, height: 900 });
  await p.locator(".header-tools button", { hasText: "秘書と話す" }).click();
  await chat.waitFor({ timeout: 8000 });
  const rail = p.locator(".today-rail:not(.closed)");
  const railBox = await rail.boundingBox().catch(() => null);
  const paneBox = await chat.boundingBox();
  check("13. 幅 1700px は、受付と今日の予定を両方並べる(受付が左、今日の予定が右)", !!railBox && paneBox.x + paneBox.width <= railBox.x + 1, JSON.stringify({ paneBox, railBox }));
  check("13. 幅 1700px でも、横に動かない", (await scrollX()) <= 0, String(await scrollX()));
  // 幅 1180px(今日の予定が右の列になる、いちばん狭い幅)。画面の幅を変えた後、今日の予定がたたむのを待ってから測る
  await p.setViewportSize({ width: 1180, height: 800 });
  await p.locator(".today-rail.closed").waitFor({ timeout: 5000 }).catch(() => {});
  const narrowPane = await chat.boundingBox();
  const content = await p.locator("main.content").boundingBox();
  check("13. 幅 1180px も右の列。本文と重ならない", (await chat.getAttribute("class")).includes("pane") && content.x + content.width <= narrowPane.x + 1, JSON.stringify({ content, narrowPane }));
  check("13. 幅 1180px でも、横に動かない", (await scrollX()) <= 0, String(await scrollX()));
  const narrowCol = (await bizCol.boundingBox()).width;
  check("13. 幅 1180px でも、AI の列は1つ 160px 以上", narrowCol >= 160, String(narrowCol));
  await p.setViewportSize({ width: 1100, height: 800 });
  await p.locator("section.ai-chat.drawer").waitFor({ timeout: 5000 }).then(
    () => check("13. 幅 1100px の PC は、これまでどおり右側に重ねる窓", true),
    async () => check("13. 幅 1100px の PC は、これまでどおり右側に重ねる窓", false, await chat.getAttribute("class"))
  );
  // 送る欄が、右の列の下に見える(列の中で話の欄だけを送る)
  await p.setViewportSize({ width: 1366, height: 860 });
  await chat.waitFor();
  const sendBox = await chat.locator(".ai-chat-compose").boundingBox();
  check("13. 右の列の書く欄は、画面の下に見える", !!sendBox && sendBox.y + sendBox.height <= 860 && sendBox.y > 600, JSON.stringify(sendBox));

  // 14. 受付を開くボタンを、右の列の上に置く(#1179。人間は「右の列の上」を選んだ。質問581)
  const sideBtn = p.locator(".today-rail.closed .rail-chat-side");
  // 幅を変えた直後は、たたんだ列を描き直している。押した印が付くのを待ってから確かめる(すぐ読むと、まれに印の前を読む)
  const sidePressed = await p
    .locator('.today-rail.closed .rail-chat-side[aria-pressed="true"]')
    .waitFor({ timeout: 5000 })
    .then(
      () => true,
      () => false
    );
  check("14. 受付を開いている間、たたんだ列の「受付」は押した印", sidePressed, String(await sideBtn.getAttribute("aria-pressed", { timeout: 1000 }).catch(() => "ボタンが無い")));
  await sideBtn.click();
  const topBtn = p.locator(".today-rail:not(.closed) .rail-chat-top");
  await topBtn.waitFor({ timeout: 5000 });
  check("14. たたんだ列の「受付」で受付を閉じ、今日の予定の列に戻る", (await p.locator("section.ai-chat").count()) === 0);
  check("14. 右の列の上に「秘書と話す」(#1371 で受付を秘書にまとめた)", (await topBtn.textContent())?.trim() === "秘書と話す" && (await topBtn.getAttribute("aria-pressed")) === "false");
  const topBox = await topBtn.boundingBox();
  const headBox = await p.locator(".today-rail .rail-head").boundingBox();
  check("14. ボタンは、今日の予定の見出しより上", !!topBox && !!headBox && topBox.y + topBox.height <= headBox.y + 1, JSON.stringify({ topBox, headBox }));
  await p.goto(`${B}/inbox`);
  await topBtn.waitFor({ timeout: 8000 });
  await topBtn.click();
  await chat.waitFor({ timeout: 8000 });
  check("14. AI 画面でなくても、右の列の上のボタンで受付が開く", (await chat.getAttribute("class")).includes("pane"));
  await sideBtn.click();
  check("14. もう一度押すと閉じる", (await p.locator("section.ai-chat").count()) === 0);
  // 狭い PC(右の列が無い幅)は、上の「今日」の1行の右に置く
  await p.setViewportSize({ width: 1100, height: 800 });
  const stripBtn = p.locator(".today-strip-row .rail-chat-strip");
  await stripBtn.waitFor({ timeout: 5000 });
  await stripBtn.click();
  await p.locator("section.ai-chat.drawer").waitFor({ timeout: 5000 }).then(
    () => check("14. 狭い PC は、上の1行の右の「受付」で開く", true),
    () => check("14. 狭い PC は、上の1行の右の「受付」で開く", false)
  );
  // 印は、窓が開いた知らせを受けてから付く(開いた直後は、まだ付いていない事がある)
  const stripPressed = await p
    .locator(".today-strip-row .rail-chat-strip[aria-pressed='true']")
    .waitFor({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  check("14. 開いている間は、押した印", stripPressed);
  const wide3 = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("14. 狭い PC でも、横に動かない", wide3 <= 0, String(wide3));
  await ctx.close();

  // ---- スマホ ----
  const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await pctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await pctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.goto(`${B}/ai`);
  const tabs = m.locator(".ai-tabs [role=tab]");
  await tabs.first().waitFor({ timeout: 15000 });
  check("11. スマホ: タブの先頭に「秘書」(#1371)", (await tabs.first().textContent())?.trim() === "秘書");
  await tabs.first().tap();
  const mchat = m.locator("section.ai-chat.phone");
  await mchat.waitFor({ timeout: 8000 });
  check("11. 「受付」のタブでは、AI の列を出さない", (await m.locator("section.ai-col:not(.ai-chat)").count()) === 0);
  const send = await mchat.locator(".ai-chat-send .btn.primary").boundingBox();
  const tabbar = await m.locator(".tabbar").boundingBox();
  check("11. 送るボタンは画面の中で、下のタブより上", !!send && !!tabbar && send.y + send.height <= tabbar.y && send.y > 0, JSON.stringify({ send, tabbar }));
  check("11. ＋のボタンが送るボタンに重ならない(受付のタブでは隠す)", !(await m.locator(".add-fab").isVisible().catch(() => false)));
  const wide = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("11. 横に動かない", wide <= 0, String(wide));
  check("11. 前の話の続き(札と発言)が出る", (await mchat.locator(".ai-chat-msg").count()) > 0);
  await m.screenshot({ path: `${SP}/ch1156-phone.png` });

  // 12. どの画面からでも開く(#1170): スマホは右下の丸いボタンで、画面いっぱいの窓。AI 画面にはタブがあるので出さない
  check("12. スマホ: AI 画面には、右下の受付のボタンを出さない", (await m.locator(".chat-fab").count()) === 0);
  await m.goto(`${B}/`);
  const fab = m.locator(".chat-fab");
  await fab.waitFor({ timeout: 8000 });
  await m.locator(".today-strip").waitFor({ timeout: 8000 });
  check("14. スマホの上の1行には、受付のボタンを足さない(右下の丸いボタンがある)", (await m.locator(".rail-chat-strip").count()) === 0);
  const fabBox = await fab.boundingBox();
  const tabbar2 = await m.locator(".tabbar").boundingBox();
  const plus = await m.locator(".add-fab").boundingBox();
  check("12. スマホ: ホームの右下に受付のボタン。下のタブより上で、＋と重ならない", !!fabBox && !!tabbar2 && !!plus && fabBox.y + fabBox.height <= tabbar2.y && fabBox.x > plus.x + plus.width, JSON.stringify({ fabBox, tabbar2, plus }));
  await fab.tap();
  const sheet = m.locator("section.ai-chat.sheet");
  await sheet.waitFor({ timeout: 8000 });
  await sheet.locator(".ai-chat-msg").first().waitFor({ timeout: 8000 });
  const sheetBox = await sheet.boundingBox();
  check("12. 画面いっぱいの窓で開き、前の話の続きが出る", !!sheetBox && sheetBox.width >= 370 && sheetBox.height >= 780, JSON.stringify(sheetBox));
  const send2 = await sheet.locator(".ai-chat-send .btn.primary").boundingBox();
  check("12. 送るボタンは、画面の中に見える", !!send2 && send2.y > 0 && send2.y + send2.height <= 844, JSON.stringify(send2));
  const onTop = await m.evaluate(() => {
    const el = document.elementFromPoint(195, 830);
    return !!el?.closest("section.ai-chat.sheet");
  });
  check("12. 窓は、下のタブの上に重なる", onTop);
  const wide2 = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("12. 横に動かない", wide2 <= 0, String(wide2));
  await m.screenshot({ path: `${SP}/ch1170-phone.png` });
  await sheet.locator("button[aria-label='秘書の窓を閉じる']").tap();
  await fab.waitFor({ timeout: 8000 });
  check("12. ×で閉じ、右下のボタンに戻る", (await m.locator("section.ai-chat").count()) === 0);
  await pctx.close();

  check("画面のエラーが無い", errors.length === 0, errors.join(" | "));
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  mock.close();
}
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
