import http from "node:http";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1336: 受付を秘書長に格上げする、作る順の1と2(質問617)。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受け、本物の SDK の流れ(SSE)で返す。
// 確かめる事: クローンの画面の「質問を作る」で秘書長からの質問が出来る・受付を開くボタンに答えていない数が出る・
// 受付の窓の上の「秘書長からの質問」で選択肢を押す・書いて答える・今は答えない(答えは決まりになる)・
// 覚える札を押すと決まりになる・秘書長の判断の札(印・選ぶ物・訳)の「違う」と「そのとおり」・get_mind に覚えた事が届く・
// 本人だけの質問は3つの画面に印が出る・クローンの答えの「違う」で、任せるのをやめ、タスクに人間のコメントが付く・
// スマホの幅で横に動かない・ページのエラーが無い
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
/** 秘書の画面の畳んだ欄(#1486)を開く。開いていれば何もしない */
const openFold = async (pg, id) => {
  const d = pg.locator(`section[data-fold='${id}'] > details`);
  await d.waitFor({ state: "attached", timeout: 15_000 });
  if (!(await d.evaluate((el) => el.open))) await d.locator(":scope > summary").click();
  await pg.waitForFunction((x) => document.querySelector(`section[data-fold='${x}'] > details`)?.open, id, { timeout: 5000 });
};

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => {
  const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const AI = "claude-code:haruki"; // 事業AI(呼び名の既定がある)
const newTask = async (title) => (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;

// ---- 偽の Claude API ----
const requests = [];
const toolNames = (body) => (body.tools ?? []).map((t) => t.name);
const firstText = (body) => body.messages[0]?.content?.[0]?.text ?? "";
const lastUser = (body) => body.messages.filter((m) => m.role === "user").at(-1);
const resultOf = (body, id) => lastUser(body).content.find?.((b) => b.type === "tool_result" && b.tool_use_id === id);
const userTexts = (body) =>
  lastUser(body)
    .content.filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
async function sse(res, { model, blocks, stop }) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", {
    message: {
      id: `msg_${requests.length}`,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 2000, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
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
  ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 300 } });
  ev("message_stop", {});
  res.end();
}
const tool = (id, name, input) => ({ type: "tool_use", id, name, input });
const ASK1 = "CS1336 仕事と家の用事が重なった時、どちらを先にしますか";
const ASK2 = "CS1336 週末の朝は、何から始めますか";
const ASK3 = "CS1336 平日の夜に、新しい用事を入れてよいですか";
const NOTE = "CS1336 平日の夜は家の用事を先にする";
const mock = http.createServer(async (rq, res) => {
  const u = new URL(rq.url, "http://x");
  let raw = "";
  for await (const c of rq) raw += c;
  const key = rq.headers["x-api-key"] ?? String(rq.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key !== GOOD_KEY) return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid" } }));
  const modelPath = /^\/v1\/models\/([\w.-]+)$/.exec(u.pathname);
  if (rq.method === "GET" && modelPath)
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: modelPath[1], display_name: modelPath[1], created_at: "2026-11-01T00:00:00Z" }));
  if (rq.method === "POST" && u.pathname === "/v1/messages/count_tokens") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
  if (rq.method === "POST" && u.pathname === "/v1/messages") {
    const body = JSON.parse(raw);
    requests.push(body);
    const names = toolNames(body);
    const model = body.model;
    // クローンの回
    if (names.includes("propose_asks"))
      return sse(res, {
        model,
        blocks: [
          tool("toolu_asks", "propose_asks", {
            items: [
              { text: ASK1, options: ["仕事", "家の用事"], why: "やりたい事「家族と出かける日を増やす」で迷った" },
              { text: ASK2, options: [], why: "週末の決め方が、決まりに無い" },
            ],
          }),
        ],
        stop: "tool_use",
      });
    if (names.includes("propose_notes")) return sse(res, { model, blocks: [tool("toolu_n", "propose_notes", { summary: "まとめ", notes: [] })], stop: "tool_use" });
    if (names.includes("propose_wants")) return sse(res, { model, blocks: [tool("toolu_w", "propose_wants", { items: [{ text: "週の案", reason: "#1", weight: "low" }] })], stop: "tool_use" });
    if (names.includes("propose_drafts")) return sse(res, { model, blocks: [tool("toolu_d", "propose_drafts", { items: [] })], stop: "tool_use" });
    // 受付
    if (resultOf(body, "toolu_mind"))
      return sse(res, {
        model,
        blocks: [tool("toolu_judge", "propose_judgment", { what: "CS1336 土曜の午前に何をするか", pick: "家の用事を先にする", why: `覚えている事「${NOTE}」` })],
        stop: "tool_use",
      });
    if (resultOf(body, "toolu_judge2")) return sse(res, { model, blocks: [{ type: "text", text: "判断の札を出しました。" }], stop: "end_turn" });
    if (lastUser(body).content.some((b) => b.type === "tool_result")) return sse(res, { model, blocks: [{ type: "text", text: "札を出しました。" }], stop: "end_turn" });
    const said = userTexts(body);
    if (said.includes("CS1336 覚えて")) return sse(res, { model, blocks: [tool("toolu_note", "propose_note", { text: NOTE, why: "受付の話で、人間が言った" })], stop: "tool_use" });
    if (said.includes("CS1336 土曜は")) return sse(res, { model, blocks: [tool("toolu_mind", "get_mind", {})], stop: "tool_use" });
    if (said.includes("CS1336 日曜は"))
      return sse(res, { model, blocks: [tool("toolu_judge2", "propose_judgment", { what: "CS1336 日曜の夜に何をするか", pick: "早く寝る", why: "やりたい事「体を休める」" })], stop: "tool_use" });
    return sse(res, { model, blocks: [{ type: "text", text: "はい。" }], stop: "end_turn" });
  }
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const db = new Database(process.env.E2E_DB ?? "");
const waitFor = async (fn, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v || Date.now() > end) return v;
    await new Promise((ok) => setTimeout(ok, 200));
  }
};
const notesBy = (source) => db.prepare("SELECT * FROM clone_notes WHERE source = ? AND status = 'adopted' ORDER BY id").all(source);
const askRow = (text) => db.prepare("SELECT * FROM clone_asks WHERE text = ?").get(text);
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// 種まき: 決めたやりたい事を1つ(質問の材料)
const now = new Date().toISOString();
db.prepare(
  "INSERT INTO clone_wants (text, reason, weight, status, original_text, original_weight, edited, run_id, created_by, created_at, updated_at, decided_at) VALUES (?, ?, 'high', 'decided', ?, 'high', 0, NULL, 'clone', ?, ?, ?)"
).run("家族と出かける日を増やす", "#12 のコメント", "家族と出かける日を増やす", now, now, now);

// 本人だけの質問(MCP の ask_human の human_only)と、ふつうの質問
const onlyTask = await newTask("CS1336 請求の払い方");
const only = await mcp(AI, "ask_human", { purpose: "画面の流れを試すため", task_id: onlyTask.id, question: "この請求を、どちらで払いますか", options: ["カードで払う", "振込で払う"], human_only: true });
check("0. MCP の ask_human は human_only を受ける", only.question?.humanOnly === true, JSON.stringify(only).slice(0, 200));
const plainTask = await newTask("CS1336 並びを決める");
const plain = await mcp(AI, "ask_human", { purpose: "画面の流れを試すため", task_id: plainTask.id, question: "一覧の並びはどちらにしますか", options: ["新しい順", "古い順"] });
check("0. 付けなければ humanOnly は false", plain.question?.humanOnly === false, JSON.stringify(plain).slice(0, 200));
const badOnly = await req("POST", "/api/questions", { taskId: plainTask.id, text: "質問", options: ["A", "B"], human_only: "yes" }, AI);
check("0. REST の human_only は真偽の値だけ", badOnly.status === 400, JSON.stringify(badOnly.json));

// クローンが答えた質問(「違う」を押す物)。種まきは表に直に書く
const wrongTask = await newTask("CS1336 色を決める");
const wrongQ = (await req("POST", "/api/questions", { taskId: wrongTask.id, text: "ボタンの色はどちらにしますか", options: ["青にする", "赤にする"] }, AI)).json.question;
db.prepare("UPDATE questions SET answer = '青にする', answered_by = 'clone', answered_at = ? WHERE id = ?").run(now, wrongQ.id);
db.prepare("UPDATE tasks SET status = 'todo', waiting_for = NULL WHERE id = ?").run(wrongTask.id);
db.prepare("INSERT INTO clone_kinds (kind, enabled, enabled_at) VALUES (?, 1, ?)").run(`ai:${AI}|question`, now);
db.prepare("INSERT INTO clone_answers (question_id, task_id, kind, option, reason, at) VALUES (?, ?, ?, '青にする', '前に同じ形で決めた(#12 の答え)', ?)").run(
  wrongQ.id,
  wrongTask.id,
  `ai:${AI}|question`,
  now
);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`PC: ${String(e)}`));

  // 1. 鍵が無い間にクローンの画面を開く(週の回は止めた記録になる)。鍵を入れて「質問を作る」
  await p.goto(`${B}/clone`);
  const run = p.locator("button.clone-asks-run");
  await run.waitFor({ timeout: 15_000 });
  check("1. 質問がまだ無い時の文", ((await p.locator("section[aria-label='秘書からの質問'] .clone-empty").textContent()) ?? "").includes("「質問を作る」を押すと"));
  const key = await req("POST", "/api/chat/key", { key: GOOD_KEY });
  check("1. 鍵を入れる", key.status === 200, JSON.stringify(key));
  await p.reload();
  await run.waitFor({ timeout: 15_000 });
  // 動いた記録は「任せる種類と費用」、作った質問は「秘書が覚えている事」に畳んだ(#1486)
  await openFold(p, "kinds");
  await openFold(p, "memory");
  await run.click();
  await p.locator(".clone-run-row", { hasText: "質問を2件作りました" }).waitFor({ timeout: 20_000 });
  const asksReq = requests.find((r) => toolNames(r).includes("propose_asks"));
  check("1. 質問の回には、読む道具と propose_asks を渡す", !!asksReq && toolNames(asksReq).includes("get_task") && !toolNames(asksReq).includes("propose_task"), JSON.stringify(asksReq && toolNames(asksReq)));
  check("1. 今回作ってよい数(3件)と、決めたやりたい事を渡す", firstText(asksReq).includes("今回作ってよい数: 3件") && firstText(asksReq).includes("高: 家族と出かける日を増やす"), firstText(asksReq).slice(0, 300));
  check("1. クローンの画面に、答えていない数と作った数", ((await p.locator(".clone-asks-count").textContent()) ?? "").includes("答えていない 2件・この24時間に作った 2件"), await p.locator(".clone-asks-count").textContent());
  check("1. クローンの画面に、作った質問が並ぶ", (await p.locator(".clone-ask", { hasText: ASK1 }).count()) === 1 && (await p.locator(".clone-ask", { hasText: ASK2 }).count()) === 1);
  check("1. 「動いた記録」に「質問」(#1371 で秘書にまとめた)", ((await p.locator(".clone-run-row").first().textContent()) ?? "").includes("質問"));
  await p.screenshot({ path: `${SP}/cs1336-clone-asks-PC.png`, fullPage: true });

  // 2. 受付を開くボタンに、答えていない数
  await p.goto(`${B}/ai`);
  const navCount = p.locator("button.nav-item.nav-button .nav-count.chief");
  await navCount.waitFor({ timeout: 15_000 });
  check("2. サイドバーの「秘書と話す」に数(2)", (await navCount.textContent()) === "2", await navCount.textContent());
  const aiChatBtn = p.locator(".header-tools button", { hasText: "秘書と話す" });
  check("2. AI の画面の「秘書と話す」に数(2)", ((await aiChatBtn.locator(".chat-ask-count").textContent()) ?? "") === "2");

  // 3. 受付の窓の上の「秘書長からの質問」: 選択肢を押す・今は答えない
  await aiChatBtn.click();
  const chat = p.locator("section.ai-chat");
  await chat.waitFor({ timeout: 8000 });
  const asks = chat.locator("section.ai-chat-asks");
  await asks.waitFor({ timeout: 8000 });
  check("3. 窓の上に「秘書からの質問(2)」", ((await asks.locator(".ai-chat-asks-title").textContent()) ?? "") === "秘書からの質問(2)", await asks.locator(".ai-chat-asks-title").textContent());
  // #1342: はじめは1行にたたむ。開くと1つずつ出す(全部を並べると、スマホで欄が画面の半分を取った)
  check("3. はじめは1行にたたむ(質問の中身は出さない)", (await asks.locator(".ai-chat-ask").count()) === 0);
  await asks.locator(".ai-chat-asks-bar").click();
  await asks.locator(".ai-chat-ask").first().waitFor({ timeout: 8000 });
  check("3. 開くと1つずつ出す(1/2)", (await asks.locator(".ai-chat-ask").count()) === 1 && ((await asks.locator(".ai-chat-asks-pos").textContent()) ?? "") === "1/2", await asks.locator(".ai-chat-asks-pos").textContent());
  const ask1 = asks.locator(".ai-chat-ask", { hasText: ASK1 });
  check("3. 聞く訳を出す", ((await ask1.locator(".ai-chat-ask-why").textContent()) ?? "").includes("家族と出かける日を増やす"));
  await p.screenshot({ path: `${SP}/cs1336-chat-asks-PC.png` });
  await ask1.getByRole("button", { name: "家の用事" }).click();
  const a1 = await waitFor(() => askRow(ASK1)?.status === "answered" && askRow(ASK1));
  check("3. 選択肢を押すと、答えた質問になる", a1 && a1.answer === "家の用事", JSON.stringify(a1));
  const n1 = notesBy("answer")[0];
  check("3. 答えは「問い → 答え」の決まり(あなたの言葉)になる", n1 && n1.text === `${ASK1} → 家の用事` && n1.created_by === "human", JSON.stringify(n1));
  await p.waitForFunction(() => document.querySelector("button.nav-item.nav-button .nav-count.chief")?.textContent === "1", null, { timeout: 8000 }).catch(() => {});
  check("3. 答えると、ボタンの数が減る", (await navCount.textContent()) === "1", await navCount.textContent());
  await asks.locator(".ai-chat-ask", { hasText: ASK2 }).getByRole("button", { name: "今は答えない" }).click();
  await waitFor(() => askRow(ASK2)?.status === "dismissed");
  await asks.locator(".ai-chat-ask").waitFor({ state: "detached", timeout: 8000 }).catch(() => {});
  check("3. 今は答えないで閉じ、決まりは作らない", askRow(ASK2).status === "dismissed" && notesBy("answer").length === 1);
  // #1371: 答えた後に秘書が「今はこれで十分」なら、欄はその1行だけになる(質問は出さない)
  check(
    "3. 答えていない質問が無ければ、窓の上に質問も数も出さない",
    (await chat.locator("section.ai-chat-asks .ai-chat-ask").count()) === 0 && (await navCount.count()) === 0 && (await chat.locator("section.ai-chat-asks:not([data-asks='done'])").count()) === 0
  );

  // 4. 覚える札: 押すと決まりになる
  const box = chat.locator(".ai-chat-compose textarea");
  const send = chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" });
  await box.fill("CS1336 覚えて。平日の夜は家の用事を先にして");
  await send.click();
  const noteCard = chat.locator(".ai-chat-card.note", { hasText: NOTE });
  await noteCard.waitFor({ timeout: 10_000 });
  check("4. 覚える札に、文と訳", ((await noteCard.textContent()) ?? "").includes("訳: 受付の話で、人間が言った") && ((await noteCard.locator(".ai-chat-card-tag").textContent()) ?? "") === "覚える札");
  check("4. 押すまでは覚えない", notesBy("chat").length === 0);
  await noteCard.getByRole("button", { name: "覚える" }).click();
  const n2 = await waitFor(() => notesBy("chat")[0]);
  check("4. 「覚える」で、採った決まり(出どころ chat)になる", n2 && n2.text === NOTE && n2.status === "adopted", JSON.stringify(n2));
  await noteCard.locator(".ai-hint", { hasText: "覚えました" }).waitFor({ timeout: 8000 }).catch(() => {});
  check("4. 札は「覚えました」になる", (await noteCard.locator(".ai-hint", { hasText: "覚えました" }).count()) === 1);

  // 5. 秘書長の判断の札: get_mind で物差しを読み、札で示す。「違う」で本当はどうするかを書く
  await box.fill("CS1336 土曜はどうすると思う?");
  await send.click();
  const judge = chat.locator(".ai-chat-card.judgment", { hasText: "CS1336 土曜の午前に何をするか" });
  await judge.waitFor({ timeout: 10_000 });
  const mindReq = requests.find((r) => resultOf(r, "toolu_mind"));
  const mindOut = String(resultOf(mindReq, "toolu_mind")?.content ?? "");
  check("5. get_mind に、決めたやりたい事と覚えた事(あなたの言葉)が届く", mindOut.includes("高: 家族と出かける日を増やす") && mindOut.includes(`【あなたの言葉・窓で覚えた】${NOTE}`), mindOut.slice(0, 400));
  check("5. 判断の札に「秘書の判断」の印・選ぶ物・訳", ((await judge.locator(".ai-chat-card-tag.chief").textContent()) ?? "") === "秘書の判断" && ((await judge.locator(".ai-chat-card-title").textContent()) ?? "") === "家の用事を先にする" && ((await judge.locator(".ai-chat-card-why").textContent()) ?? "").includes(NOTE));
  await p.screenshot({ path: `${SP}/cs1336-chat-judgment-PC.png` });
  await judge.getByRole("button", { name: "違う" }).click();
  const area = judge.locator("textarea");
  await area.waitFor({ timeout: 5000 });
  check("5. 「違う」で「本当はどうしますか」の欄が開く", ((await judge.locator(".ai-chat-skill-field").textContent()) ?? "").includes("本当はどうしますか"));
  await area.fill("土曜の午前は、自分の勉強にあてる");
  await judge.getByRole("button", { name: "「違う」と送る" }).click();
  const n3 = await waitFor(() => notesBy("judgment")[0]);
  check("5. 書いた文は、採った決まり(出どころ judgment)になる", n3 && n3.text === "土曜の午前は、自分の勉強にあてる" && n3.why.startsWith("秘書の判断「CS1336 土曜の午前に何をするか → 家の用事を先にする」"), JSON.stringify(n3));
  await judge.locator(".ai-hint", { hasText: "「違う」と答えました" }).waitFor({ timeout: 8000 }).catch(() => {});
  check("5. 札は「違う」と答えた形になる", ((await judge.locator(".ai-hint").textContent()) ?? "").includes("本当は: 土曜の午前は、自分の勉強にあてる"));
  check("5. 判断の札は、タスクを作らない", db.prepare("SELECT count(*) AS n FROM tasks WHERE title LIKE '%土曜の午前%'").get().n === 0);
  // 2枚目は「そのとおり」
  await box.fill("CS1336 日曜はどうする?");
  await send.click();
  const judge2 = chat.locator(".ai-chat-card.judgment", { hasText: "CS1336 日曜の夜に何をするか" });
  await judge2.waitFor({ timeout: 10_000 });
  await judge2.getByRole("button", { name: "そのとおり" }).click();
  await judge2.locator(".ai-hint", { hasText: "「そのとおり」と答えました" }).waitFor({ timeout: 8000 }).catch(() => {});
  const j2 = db.prepare("SELECT changes FROM chat_proposals WHERE kind = 'judgment' AND title = 'CS1336 日曜の夜に何をするか'").get();
  check("5. 「そのとおり」は答えを残す", JSON.parse(j2.changes).verdict === "agreed", j2.changes);
  check("5. 「そのとおり」は決まりを作らない", notesBy("judgment").length === 1);

  // 6. 本人だけ: タスクの窓・質問箱・AI の画面に印。ふつうの質問には出さない
  await p.goto(`${B}/tasks/${onlyTask.id}`);
  const dq = p.locator(".detail-question").first();
  await dq.locator(".question-humanonly").waitFor({ timeout: 15_000 });
  check("6. タスクの窓に「本人だけ」", ((await dq.locator(".humanonly-badge").textContent()) ?? "") === "本人だけ");
  await p.screenshot({ path: `${SP}/cs1336-humanonly-task-PC.png` });
  await p.goto(`${B}/?q=${only.question.id}`);
  await p.locator(".bell-panel .question-humanonly").waitFor({ timeout: 15_000 });
  check("6. 質問箱に「本人だけ」", (await p.locator(".bell-panel .humanonly-badge").count()) === 1);
  await p.goto(`${B}/ai`);
  await p.locator(`#ai-thread-${onlyTask.id} .question-humanonly`).waitFor({ timeout: 15_000 });
  check("6. AI の画面に「本人だけ」", (await p.locator(`#ai-thread-${onlyTask.id} .humanonly-badge`).count()) === 1);
  check("6. ふつうの質問には出さない", (await p.locator(`#ai-thread-${plainTask.id} .humanonly-badge`).count()) === 0);

  // 7. クローンの答えの「違う」: 任せるのをやめ、タスクに人間のコメント。2回目は押せない
  await p.goto(`${B}/clone`);
  const ans = p.locator(".clone-answer", { hasText: "CS1336 色を決める" });
  await ans.waitFor({ timeout: 15_000 });
  await ans.locator("button.clone-wrong").click();
  await ans.locator(".clone-tag.wrong").waitFor({ timeout: 8000 });
  const wrongRow = db.prepare("SELECT wrong_at FROM clone_answers WHERE question_id = ?").get(wrongQ.id);
  const kindRow = db.prepare("SELECT enabled FROM clone_kinds WHERE kind = ?").get(`ai:${AI}|question`);
  const comment = db.prepare("SELECT actor, detail FROM activity_log WHERE task_id = ? AND action = 'comment' ORDER BY id DESC LIMIT 1").get(wrongTask.id);
  check("7. 「違う」の印が付く", !!wrongRow.wrong_at);
  check("7. その種類を任せるのをやめる", kindRow.enabled === 0);
  check("7. タスクに人間のコメント(もう一度聞いてほしい)", comment?.actor === "human" && comment.detail.includes("違います") && comment.detail.includes("ask_human"), JSON.stringify(comment));
  check("7. 押した後は「違う」のボタンを出さない", (await ans.locator("button.clone-wrong").count()) === 0);
  const again = await req("POST", `/api/clone/answers/${db.prepare("SELECT id FROM clone_answers WHERE question_id = ?").get(wrongQ.id).id}`, { action: "wrong" });
  check("7. 2回目は断る", again.status === 400, JSON.stringify(again.json));
  const aiWrong = await req("POST", "/api/clone/answers/1", { action: "wrong" }, AI);
  check("7. AI の鍵は断る", aiWrong.status === 403);
  const aiAsks = await req("GET", "/api/clone/asks/count", null, AI);
  check("7. 秘書長からの質問の数も、AI の鍵は断る", aiAsks.status === 403);
  check("PC: クローンの画面は横に動かない", (await noOverflow(p)) <= 0);
  await pc.close();

  // 8. スマホの幅: 丸いボタンの数・受付の窓の秘書長からの質問・判断の札・クローンの画面
  db.prepare("INSERT INTO clone_asks (text, options, why, status, created_at) VALUES (?, ?, ?, 'open', ?)").run(ASK3, JSON.stringify(["入れてよい", "入れない", "その日による"]), "平日の夜の決め方を確かめたい", new Date().toISOString());
  const W = 390;
  const phone = await browser.newContext({ viewport: { width: W, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/`);
  const fab = m.locator(".chat-fab");
  await fab.waitFor({ timeout: 15_000 });
  await fab.locator(".chat-ask-count").waitFor({ timeout: 8000 }).catch(() => {});
  check("8. スマホの丸いボタンに数(1)", ((await fab.locator(".chat-ask-count").textContent().catch(() => "")) ?? "") === "1");
  const fb = await fab.boundingBox();
  const cb = await fab.locator(".chat-ask-count").boundingBox();
  check("8. 数は画面の中", !!cb && cb.x >= 0 && cb.x + cb.width <= W + 0.5 && !!fb, JSON.stringify({ fb, cb }));
  await fab.tap();
  const mc = m.locator("section.ai-chat");
  await mc.waitFor({ timeout: 8000 });
  const mAsks = mc.locator("section.ai-chat-asks");
  await mAsks.waitFor({ timeout: 8000 });
  const foldedH = (await mAsks.boundingBox())?.height ?? 999;
  check("8. スマホでも、はじめは1行(高さ 60px まで)", foldedH <= 60, String(foldedH));
  await mAsks.locator(".ai-chat-asks-bar").tap();
  await mAsks.locator(".ai-chat-ask").first().waitFor({ timeout: 8000 });
  const nested = await mAsks.evaluate((el) => el.scrollHeight - el.clientHeight);
  check("8. 開いた欄の中で、さらに動かさない(選択肢が切れない)", nested <= 1, String(nested));
  const inside = await mc.evaluate((el) => {
    const W = window.innerWidth;
    return [...el.querySelectorAll(".ai-chat-asks button, .ai-chat-asks input, .ai-chat-card button")].every((e) => {
      const r = e.getBoundingClientRect();
      return r.left >= -0.5 && r.right <= W + 0.5;
    });
  });
  check("8. 秘書長からの質問と札のボタンは画面の中", inside);
  check("8. スマホの受付の窓は横に動かない", (await noOverflow(m)) <= 0);
  await m.screenshot({ path: `${SP}/cs1336-chat-phone.png` });
  // 書いて答える
  const ask3 = mAsks.locator(".ai-chat-ask", { hasText: ASK3 });
  await ask3.locator("input").fill("その日の疲れで決める");
  await ask3.getByRole("button", { name: "答える" }).tap();
  const a3 = await waitFor(() => askRow(ASK3)?.status === "answered" && askRow(ASK3));
  check("8. 書いて答えると、答えた質問になる", a3 && a3.answer === "その日の疲れで決める", JSON.stringify(a3));
  await mc.locator(".ai-chat-card.judgment").first().scrollIntoViewIfNeeded();
  await m.screenshot({ path: `${SP}/cs1336-chat-judgment-phone.png` });
  await m.goto(`${B}/clone`);
  await openFold(m, "memory");
  await m.locator("section[aria-label='秘書からの質問'] .clone-ask").first().waitFor({ timeout: 15_000 });
  check("8. クローンの画面は横に動かない", (await noOverflow(m)) <= 0);
  const btnInside = await m.locator(".clone-page button").evaluateAll((els) => els.every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
  check("8. クローンの画面のボタンは画面の中", btnInside);
  await m.screenshot({ path: `${SP}/cs1336-clone-phone.png`, fullPage: true });
  await m.goto(`${B}/tasks/${onlyTask.id}`);
  await m.locator(".detail-question .question-humanonly").waitFor({ timeout: 15_000 });
  const hb = await m.locator(".detail-question .question-humanonly").boundingBox();
  check("8. タスクの窓の「本人だけ」は画面の中", !!hb && hb.x >= 0 && hb.x + hb.width <= W + 0.5, JSON.stringify(hb));
  check("8. タスクの窓は横に動かない", (await noOverflow(m)) <= 0);
  await m.screenshot({ path: `${SP}/cs1336-humanonly-phone.png` });
  await phone.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  mock.close();
  // 同じ台帳で続けて流す組(cl1261b など)の数を変えないよう、この組の質問・任せる種類・クローンの答えを片付ける
  db.prepare("UPDATE tasks SET status = 'archived' WHERE title LIKE 'CS1336 %'").run();
  db.prepare("DELETE FROM clone_kinds").run();
  db.prepare("DELETE FROM clone_answers").run();
  db.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
