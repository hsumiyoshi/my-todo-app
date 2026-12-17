import http from "node:http";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1371: 受付・秘書長・クローンを、1人の「秘書」にまとめる。名前は人間が変えられる(既定「秘書」)。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受け、本物の SDK の流れ(SSE)で返す。
// 確かめる事: 名前がどこでも「秘書」(サイドバー・AI の画面・窓・秘書の画面)・秘書の画面で名前を変えると、どこでも変わり、
// 決まり文に入って新しい話になる・質問は答えると続けて来る(考えている間の1行)・「今日はここまで」と「やっぱり続ける」・
// 秘書が満足すると「今はこれで十分」・育ちの記録(合った割合・前の週との差・今週わかった事・表)・窓の育ちの1行・
// スマホの幅で横に動かない・ページのエラーが無い
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const MOCK_PORT = Number(process.env.CLAUDE_MOCK_PORT ?? 4027);
const GOOD_KEY = "sk-ant-api03-e2e-good-key-000000000000";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

// ---- 偽の Claude API ----
const requests = [];
const toolNames = (body) => (body.tools ?? []).map((t) => t.name);
const firstText = (body) => body.messages[0]?.content?.[0]?.text ?? "";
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
  ev("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: 300 } });
  ev("message_stop", {});
  res.end();
}
const tool = (id, name, input) => ({ type: "tool_use", id, name, input });
const ASK_A = "HS1371 仕事と家の用事が重なった時、どちらを先にしますか";
const ASK_B = "HS1371 週末の朝は、何から始めますか";
const ASK_P = "HS1371 平日の夜に、新しい用事を入れてよいですか";
// 質問の回の答え。1回目(ボタン)と2回目(続けて)は「まだ確かめたい」、3回目は「今はこれで十分」
const asksReplies = [
  { items: [{ text: ASK_A, options: ["仕事", "家の用事"], why: "やりたい事「家族と出かける日を増やす」で迷った" }], satisfied: false },
  { items: [{ text: ASK_B, options: [], why: "週末の決め方が、決まりに無い" }], satisfied: false },
  { items: [], satisfied: true },
];
let asksCalls = 0;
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
    if (names.includes("propose_asks")) {
      const i = Math.min(asksCalls++, asksReplies.length - 1);
      // 続けて聞く回は少し待つ(窓に「考えています」が出るのを確かめる)
      if (i >= 1) await new Promise((ok) => setTimeout(ok, 1500));
      return sse(res, { model, blocks: [tool(`toolu_asks${i}`, "propose_asks", asksReplies[i])], stop: "tool_use" });
    }
    if (names.includes("propose_notes")) return sse(res, { model, blocks: [tool("toolu_n", "propose_notes", { summary: "まとめ", notes: [] })], stop: "tool_use" });
    if (names.includes("propose_wants")) return sse(res, { model, blocks: [tool("toolu_w", "propose_wants", { items: [{ text: "週の案", reason: "#1", weight: "low" }], learned: [] })], stop: "tool_use" });
    if (names.includes("propose_drafts")) return sse(res, { model, blocks: [tool("toolu_d", "propose_drafts", { items: [] })], stop: "tool_use" });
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
const askRow = (text) => db.prepare("SELECT * FROM clone_asks WHERE text = ?").get(text);
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const textOf = async (loc) => ((await loc.textContent().catch(() => "")) ?? "").trim();

// ---- 種まき ----
const nowMs = Date.now();
const iso = (ms) => new Date(ms).toISOString();
// 決めたやりたい事(質問の材料)
db.prepare(
  "INSERT INTO clone_wants (text, reason, weight, status, original_text, original_weight, edited, run_id, created_by, created_at, updated_at, decided_at) VALUES (?, ?, 'high', 'decided', ?, 'high', 0, NULL, 'clone', ?, ?, ?)"
).run("家族と出かける日を増やす", "#12 のコメント", "家族と出かける日を増やす", iso(nowMs), iso(nowMs), iso(nowMs));
// 育ちの記録の元: 週ごとの判断の札の答え(日本時間の月曜0時から)。前の前の週 1/3(と振り分けの札 1/1)・先週 3/4・今週 4/5
const JST = 9 * 3_600_000;
const local = new Date(nowMs + JST);
const thisWeek = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - ((local.getUTCDay() + 6) % 7)) - JST;
const DAY = 86_400_000;
// 今週の物は、今より前の時刻にする(週の初めの月曜0時を少し過ぎた時でも、今より先にしない)
const inThisWeek = Math.max(thisWeek + 60_000, Math.min(nowMs - 60_000, thisWeek + DAY));
const conv = db.prepare("INSERT INTO chat_conversations (started_at, last_at, closed_at) VALUES (?, ?, ?) RETURNING id").get(iso(thisWeek - 14 * DAY), iso(thisWeek - 14 * DAY), iso(thisWeek - 14 * DAY)).id;
const judge = db.prepare(
  "INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, changes, created_at, applied_at) VALUES (?, 1, 'HS1371 判断', '選ぶ物', 'human', 'judgment', ?, ?, ?)"
);
const seedWeek = (at, agreed, differed) => {
  for (let i = 0; i < agreed + differed; i++) judge.run(conv, JSON.stringify({ why: "", verdict: i < agreed ? "agreed" : "differed" }), iso(at), iso(at));
};
seedWeek(thisWeek - 10 * DAY, 1, 2);
seedWeek(thisWeek - 4 * DAY, 3, 1);
seedWeek(inThisWeek, 4, 1);
// 今週わかった事(表を見直す回が書いた物)
db.prepare("INSERT INTO clone_runs (kind, trigger, status, started_at, finished_at, usd, summary, learned) VALUES ('wants', 'button', 'ok', ?, ?, 0, '案を1件出しました。', ?)").run(
  iso(inThisWeek),
  iso(inThisWeek),
  JSON.stringify(["平日の夜は、仕事より家の用事を先にしています", "週末の朝は、短い用事から始めています"])
);
// 週の回は済んだ事にする(画面を開いても、週の回を動かさない)
for (const kind of ["review", "wants"]) db.prepare("INSERT INTO clone_runs (kind, trigger, status, started_at, finished_at, usd) VALUES (?, 'weekly', 'ok', ?, ?, 0)").run(kind, iso(nowMs), iso(nowMs));
// 新しく任された種類(振り分け)。窓に「任されました」の1行が出る。札は前の前の週に当てた物(その週は 2/4 = 50%)
db.prepare("INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, changes, created_at, applied_at) VALUES (?, 1, 't', 'w', 'business', 'route', ?, ?, ?)").run(
  conv,
  JSON.stringify({ seq: 1, to: "business", outcome: "used" }),
  iso(thisWeek - 10 * DAY),
  iso(thisWeek - 10 * DAY)
);
db.prepare("INSERT INTO clone_kinds (kind, enabled, enabled_at) VALUES ('chief|route', 1, ?)").run(iso(nowMs - 3_600_000));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`PC: ${String(e)}`));

  // 1. 名前は、どこでも「秘書」
  await p.goto(`${B}/clone`);
  const title = p.locator(".clone-page h1.view-title");
  await p.locator("section.clone-growth").waitFor({ timeout: 15_000 });
  check("1. 秘書の画面の題は「秘書」", (await textOf(title)) === "秘書", await textOf(title));
  const navChat = p.locator(".sidebar .nav-button .nav-label");
  const navPage = p.locator(".sidebar a.nav-item[href='/clone'] .nav-label");
  await p.waitForFunction(() => document.querySelector(".sidebar .nav-button .nav-label")?.textContent === "秘書と話す", null, { timeout: 8000 }).catch(() => {});
  check("1. サイドバーに「秘書と話す」", (await textOf(navChat)) === "秘書と話す", await textOf(navChat));
  check("1. サイドバーに「秘書」(前のクローン)", (await textOf(navPage)) === "秘書", await textOf(navPage));
  check("1. 前の名前(受付・秘書長・クローン)を出さない", !/受付|秘書長|クローン/.test((await p.locator("main").textContent()) ?? ""));

  // 2. 育ちの記録: 今週の合った割合と前の週との差・今週わかった事・週ごとの表
  const growth = p.locator("section.clone-growth");
  // #1486 で、一番上は「あなたの番」、その下が「秘書の今週」(合った割合と今週わかった事)。週ごとの表は「数とふり返り」に畳んだ
  check("2. 一番上の欄は「あなたの番」、次が「秘書の今週」", (await p.locator("section.clone-sec").first().getAttribute("aria-label")) === "あなたの番" && (await growth.getAttribute("aria-label")) === "秘書の今週");
  check("2. 今週の合った割合は 80%", (await textOf(growth.locator(".clone-growth-rate"))) === "80%", await textOf(growth.locator(".clone-growth-rate")));
  check("2. 先週(75%)からの差 +5 を、上がった色で出す", (await textOf(growth.locator(".clone-growth-delta"))) === "先週から +5" && (await growth.locator(".clone-growth-delta.up").count()) === 1);
  const learned = await growth.locator(".clone-learned li").allTextContents();
  check("2. 今週わかった事(2行)", learned.length === 2 && learned[0] === "平日の夜は、仕事より家の用事を先にしています", JSON.stringify(learned));
  await p.locator("section[data-fold='numbers'] summary").click();
  const rows = p.locator("section[data-fold='numbers'] .clone-growth-table tbody tr");
  await rows.first().waitFor({ timeout: 8000 });
  check("2. 週ごとの表: 今週・先週・その前の週の3行", (await rows.count()) === 3, String(await rows.count()));
  check("2. 表の今週の行: 合った 80%・差 +5・任された 1", (await textOf(rows.nth(0))).includes("今週") && (await textOf(rows.nth(0))).includes("80%") && (await textOf(rows.nth(0))).includes("+5"), await textOf(rows.nth(0)));
  check("2. 表の先週の行: 75%・差 +25", (await textOf(rows.nth(1))).includes("75%") && (await textOf(rows.nth(1))).includes("+25"), await textOf(rows.nth(1)));
  check("2. 表の前の前の週の行: 50%", (await textOf(rows.nth(2))).includes("50%"), await textOf(rows.nth(2)));
  await growth.screenshot({ path: `${SP}/hs1371-growth-PC.png` });

  // 3. AI の画面: 窓のボタンは「秘書と話す」、画面への入口は「秘書」
  await p.goto(`${B}/ai`);
  const aiChatBtn = p.locator(".header-tools button", { hasText: "秘書と話す" });
  await aiChatBtn.waitFor({ timeout: 15_000 });
  check("3. AI の画面に「秘書と話す」", (await aiChatBtn.count()) === 1);
  check("3. AI の画面の入口は「秘書」", (await textOf(p.locator("a.clone-link"))) === "秘書", await textOf(p.locator("a.clone-link")));

  // 4. 窓: 題は「秘書」。育ちの1行(先週の割合が上がった・振り分けを任された)を、話の中に出す
  await aiChatBtn.click();
  const chat = p.locator("section.ai-chat");
  await chat.waitFor({ timeout: 8000 });
  check("4. 窓の題は「秘書」", (await textOf(chat.locator(".ai-col-title"))) === "秘書");
  const lines = chat.locator(".ai-chat-growth");
  await lines.first().waitFor({ timeout: 8000 }).catch(() => {});
  const lineTexts = await lines.allTextContents();
  check(
    "4. 窓に育ちの1行(先週の割合が上がった)",
    lineTexts.some((t) => t.includes("あなたと答えが合った割合が 75% でした(前の週 50%。25ポイント上がりました)")),
    JSON.stringify(lineTexts)
  );
  check("4. 窓に育ちの1行(振り分けを任された)", lineTexts.some((t) => t.includes("「振り分け」を任されました")), JSON.stringify(lineTexts));
  check("4. 育ちの1行には「秘書の育ち」の印", (await textOf(lines.first().locator(".ai-chat-growth-tag"))) === "秘書の育ち");
  const pushes = db.prepare("SELECT count(*) AS n FROM push_log").get()?.n ?? 0;
  check("4. 通知は送らない", pushes === 0, String(pushes));
  // 鍵を入れて、1回話す(名前を変えた時に新しい話になるのを、後で確かめる)
  const key = await req("POST", "/api/chat/key", { key: GOOD_KEY });
  check("4. 鍵を入れる", key.status === 200, JSON.stringify(key.json));
  await p.reload();
  await chat.waitFor({ timeout: 8000 });
  const box = chat.locator(".ai-chat-compose textarea");
  const send = chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" });
  check("4. 書く欄は「秘書に話す」", (await box.getAttribute("aria-label")) === "秘書に話す");
  await box.fill("HS1371 こんにちは");
  await send.click();
  await chat.locator(".ai-msg.ai:not(.live)", { hasText: "はい。" }).first().waitFor({ timeout: 10_000 });
  const chatReq = requests.filter((r) => toolNames(r).includes("propose_task")).at(-1);
  check("4. 窓の決まり文に、呼び名「秘書」が入る", (chatReq?.system?.[0]?.text ?? "").includes("人間はあなたを「秘書」と呼びます"), JSON.stringify(chatReq?.system ?? requests.map(toolNames)).slice(0, 300));
  check("4. 窓の返事の主は「秘書」", (await textOf(chat.locator(".ai-msg.ai .ai-msg-who").last())) === "秘書");

  // 5. 質問: 秘書の画面の「質問を作る」→ 窓で答えると、続けて次の質問が来る(考えている間の1行)
  await p.goto(`${B}/clone`);
  await p.locator("button.clone-asks-run").click();
  await waitFor(() => askRow(ASK_A), 20_000);
  check("5. 質問を作る(1つ目)", !!askRow(ASK_A));
  await p.locator(".clone-asks-count", { hasText: "答えると、続けて聞きます" }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("5. 秘書の画面に「答えると、続けて聞きます」", (await textOf(p.locator(".clone-asks-count"))).includes("答えると、続けて聞きます"), await textOf(p.locator(".clone-asks-count")));
  check("5. 1日の数の上限は書かない", !(await textOf(p.locator("section[aria-label='秘書からの質問'] .clone-sub").first())).includes("1日に3つ"));
  await p.goto(`${B}/ai`);
  await aiChatBtn.waitFor({ timeout: 15_000 });
  // 窓は開いたままを覚えている(PC)。閉じていれば開く
  await p.waitForTimeout(500);
  if (!(await chat.isVisible().catch(() => false))) await aiChatBtn.click();
  await chat.waitFor({ timeout: 8000 });
  const asks = chat.locator("section.ai-chat-asks");
  await asks.waitFor({ timeout: 8000 });
  if ((await asks.locator(".ai-chat-asks-bar").count()) > 0) await asks.locator(".ai-chat-asks-bar").click();
  const askA = asks.locator(".ai-chat-ask", { hasText: ASK_A });
  await askA.waitFor({ timeout: 8000 });
  check("5. 窓の上に「秘書からの質問(1)」", (await textOf(asks.locator(".ai-chat-asks-title"))) === "秘書からの質問(1)", await textOf(asks.locator(".ai-chat-asks-title")));
  check("5. 質問に「今日はここまで」のボタン", (await askA.getByRole("button", { name: "今日はここまで" }).count()) === 1);
  await askA.getByRole("button", { name: "仕事" }).click();
  const thinking = chat.locator("section.ai-chat-asks[data-asks='thinking']");
  const sawThinking = await thinking.waitFor({ timeout: 5000 }).then(
    () => true,
    () => false
  );
  check("5. 答えると「秘書が次の質問を考えています…」", sawThinking && (await textOf(thinking)).includes("秘書が次の質問を考えています"));
  await p.screenshot({ path: `${SP}/hs1371-thinking-PC.png` });
  const askB = chat.locator(".ai-chat-ask", { hasText: ASK_B });
  await askB.waitFor({ timeout: 15_000 });
  check("5. 次の質問が、続けて窓に出る", (await askB.count()) === 1);
  const chain = db.prepare("SELECT trigger, status, satisfied FROM clone_runs WHERE kind = 'asks' ORDER BY id DESC LIMIT 1").get();
  check("5. 続けて動いた回(trigger chain)", chain?.trigger === "chain" && chain.status === "ok" && chain.satisfied === 0, JSON.stringify(chain));
  const chainReq = requests.filter((r) => toolNames(r).includes("propose_asks"))[1];
  check("5. 続けて動いた回の決まり文にも、呼び名が入る", (chainReq?.system?.[0]?.text ?? "").includes("人間はあなたを「秘書」と呼びます"));
  check("5. 続けて動いた回の最初の発言", firstText(chainReq).includes("人間が前の質問に答え終えたので、続けて動いた質問の回です。"), firstText(chainReq).slice(0, 200));

  // 6. 今日はここまで: 質問を窓に出さない・ボタンの数も消える。やっぱり続けるで戻る
  await askB.getByRole("button", { name: "今日はここまで" }).click();
  const stopped = chat.locator("section.ai-chat-asks[data-asks='stopped']");
  await stopped.waitFor({ timeout: 8000 });
  check("6. 「今日の質問は、ここまでにしました。明日また聞きます」", (await textOf(stopped)).includes("今日の質問は、ここまでにしました。明日また聞きます"));
  check("6. 質問は窓に出さない", (await chat.locator(".ai-chat-ask").count()) === 0);
  const day = new Date(Date.now() + JST).toISOString().slice(0, 10);
  check("6. 日本時間の今日の日付を残す", db.prepare("SELECT value FROM chat_settings WHERE key = 'asks_stop_day'").get()?.value === day);
  await p.waitForFunction(() => !document.querySelector(".sidebar .nav-count.chief"), null, { timeout: 8000 }).catch(() => {});
  check("6. ボタンの数も出さない", (await p.locator(".sidebar .nav-count.chief").count()) === 0);
  await stopped.getByRole("button", { name: "やっぱり続ける" }).click();
  await askB.waitFor({ timeout: 8000 });
  check("6. やっぱり続けるで、質問が戻る", (await askB.count()) === 1);

  // 7. 書いて答える → 続けた回で秘書が「今はこれで十分」→ その1行
  await askB.locator("input").fill("短い用事から");
  await askB.getByRole("button", { name: "答える" }).click();
  const done = chat.locator("section.ai-chat-asks[data-asks='done']");
  await done.waitFor({ timeout: 15_000 }).catch(() => {});
  check("7. 秘書が満足したら「今はこれで十分です」", (await textOf(done)).includes("秘書は、今はこれで十分です"), await textOf(chat.locator("section.ai-chat-asks")));
  check("7. 答えは「あなたの言葉」になる", db.prepare("SELECT count(*) AS n FROM clone_notes WHERE source = 'answer'").get().n === 2);
  check("7. 1日の数で止めていない(この24時間に2つ作り、両方に答えた)", db.prepare("SELECT count(*) AS n FROM clone_asks WHERE status = 'answered'").get().n === 2);
  check("PC: 窓は横に動かない", (await noOverflow(p)) <= 0);

  // 8. 名前を変える(秘書の画面の「名前」)。どこでも変わり、窓は新しい話になる
  await p.goto(`${B}/clone`);
  await p.locator("button.clone-name-edit").click();
  const nameInput = p.locator("#clone-name-input");
  await nameInput.waitFor({ timeout: 8000 });
  check("8. 名前の欄は、今の名前から始まる", (await nameInput.inputValue()) === "秘書");
  await nameInput.fill("さくら");
  await p.locator(".clone-name-form").getByRole("button", { name: "変える" }).click();
  await p.waitForFunction(() => document.querySelector(".clone-page h1.view-title")?.textContent === "さくら", null, { timeout: 8000 }).catch(() => {});
  check("8. 題が「さくら」になる", (await textOf(title)) === "さくら", await textOf(title));
  check("8. サイドバーも「さくらと話す」「さくら」", (await textOf(navChat)) === "さくらと話す" && (await textOf(navPage)) === "さくら", `${await textOf(navChat)} / ${await textOf(navPage)}`);
  check("8. 欄の名前も「さくらからの質問」「さくらの今週」", (await textOf(p.locator(".clone-page h3", { hasText: "からの質問" }))) === "さくらからの質問" && (await growth.getAttribute("aria-label")) === "さくらの今週");
  check("8. 名前を残す", db.prepare("SELECT value FROM chat_settings WHERE key = 'secretary_name'").get()?.value === "さくら");
  const badName = await req("POST", "/api/chat/name", { name: "【だめ】" });
  check("8. 【】の入った名前は断る", badName.status === 400, JSON.stringify(badName.json));
  await p.reload();
  await title.waitFor({ timeout: 8000 });
  await p.waitForFunction(() => document.querySelector(".clone-page h1.view-title")?.textContent === "さくら", null, { timeout: 8000 }).catch(() => {});
  check("8. 読み直しても「さくら」", (await textOf(title)) === "さくら" && (await textOf(navChat)) === "さくらと話す");
  await p.goto(`${B}/ai`);
  const sakuraBtn = p.locator(".header-tools button", { hasText: "さくらと話す" });
  await sakuraBtn.waitFor({ timeout: 15_000 });
  check("8. AI の画面も「さくらと話す」と「さくら」", (await sakuraBtn.count()) === 1 && (await textOf(p.locator("a.clone-link"))) === "さくら");
  await p.waitForTimeout(500);
  if (!(await chat.isVisible().catch(() => false))) await sakuraBtn.click();
  await chat.waitFor({ timeout: 8000 });
  check("8. 窓の題も「さくら」", (await textOf(chat.locator(".ai-col-title"))) === "さくら");
  await box.fill("HS1371 名前を変えたよ");
  await send.click();
  const notice = chat.locator(".ai-chat-notice", { hasText: "さくらの決まりと道具が変わったので、新しい話にしました" });
  await notice.waitFor({ timeout: 10_000 }).catch(() => {});
  check("8. 決まり文が変わったので、新しい話にしたと出る", (await notice.count()) === 1);
  await chat.locator(".ai-msg.ai:not(.live)", { hasText: "はい。" }).first().waitFor({ timeout: 10_000 }).catch(() => {});
  const chatReq2 = requests.filter((r) => toolNames(r).includes("propose_task")).at(-1);
  check("8. 窓の決まり文に、呼び名「さくら」が入る", (chatReq2?.system?.[0]?.text ?? "").includes("人間はあなたを「さくら」と呼びます"));
  await chat.locator(".ai-msg.ai .ai-msg-who", { hasText: "さくら" }).first().waitFor({ timeout: 10_000 }).catch(() => {});
  check("8. 返事の主も「さくら」", (await textOf(chat.locator(".ai-msg.ai .ai-msg-who").last())) === "さくら");
  await p.screenshot({ path: `${SP}/hs1371-renamed-PC.png` });
  await pc.close();

  // 9. スマホの幅: 秘書の画面(育ちの記録)と、窓の質問の欄(今日はここまで)
  db.prepare("INSERT INTO clone_asks (text, options, why, status, created_at) VALUES (?, ?, ?, 'open', ?)").run(ASK_P, JSON.stringify(["入れてよい", "入れない", "その日による"]), "平日の夜の決め方を確かめたい", new Date().toISOString());
  const W = 390;
  const phone = await browser.newContext({ viewport: { width: W, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/clone`);
  await m.locator("section.clone-growth").waitFor({ timeout: 15_000 });
  await m.locator("section[data-fold='numbers'] summary").tap();
  await m.locator(".clone-growth-table").waitFor({ timeout: 8000 });
  await m.waitForFunction(() => document.querySelector(".clone-page h1.view-title")?.textContent === "さくら", null, { timeout: 8000 }).catch(() => {});
  check("9. スマホでも題は「さくら」", (await textOf(m.locator(".clone-page h1.view-title"))) === "さくら");
  check("9. スマホの秘書の画面は横に動かない", (await noOverflow(m)) <= 0, String(await noOverflow(m)));
  const tableBox = await m.locator(".clone-growth-table").boundingBox();
  check("9. 育ちの表は画面の中", !!tableBox && tableBox.x >= 0 && tableBox.x + tableBox.width <= W + 0.5, JSON.stringify(tableBox));
  const btnInside = await m.locator(".clone-page button").evaluateAll((els) => els.every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
  check("9. 秘書の画面のボタンは画面の中", btnInside);
  await m.locator("section.clone-growth").screenshot({ path: `${SP}/hs1371-growth-phone.png` });
  await m.goto(`${B}/`);
  const fab = m.locator(".chat-fab");
  await fab.waitFor({ timeout: 15_000 });
  await m.waitForFunction(() => document.querySelector(".chat-fab")?.getAttribute("aria-label") === "さくらと話す", null, { timeout: 8000 }).catch(() => {});
  check("9. 丸いボタンは「さくらと話す」", (await fab.getAttribute("aria-label")) === "さくらと話す");
  await fab.tap();
  const mc = m.locator("section.ai-chat");
  await mc.waitFor({ timeout: 8000 });
  const mAsks = mc.locator("section.ai-chat-asks");
  await mAsks.waitFor({ timeout: 8000 });
  if ((await mAsks.locator(".ai-chat-asks-bar").count()) > 0) await mAsks.locator(".ai-chat-asks-bar").tap();
  const askP = mAsks.locator(".ai-chat-ask", { hasText: ASK_P });
  await askP.waitFor({ timeout: 8000 });
  const inside = await mc.evaluate((el) => {
    const W = window.innerWidth;
    return [...el.querySelectorAll(".ai-chat-asks button, .ai-chat-asks input, .ai-chat-growth")].every((e) => {
      const r = e.getBoundingClientRect();
      return r.left >= -0.5 && r.right <= W + 0.5;
    });
  });
  check("9. 質問の欄のボタン(今日はここまで も)と育ちの1行は画面の中", inside);
  check("9. スマホの窓は横に動かない", (await noOverflow(m)) <= 0);
  await m.screenshot({ path: `${SP}/hs1371-asks-phone.png` });
  await askP.getByRole("button", { name: "今日はここまで" }).tap();
  await mc.locator("section.ai-chat-asks[data-asks='stopped']").waitFor({ timeout: 8000 });
  check("9. スマホでも「今日はここまで」で質問を隠す", (await mc.locator(".ai-chat-ask").count()) === 0);
  const stopBtn = await mc.locator("section.ai-chat-asks[data-asks='stopped'] button").boundingBox();
  check("9. 「やっぱり続ける」は画面の中", !!stopBtn && stopBtn.x + stopBtn.width <= W + 0.5, JSON.stringify(stopBtn));
  check("9. 止めた後も横に動かない", (await noOverflow(m)) <= 0);
  await m.screenshot({ path: `${SP}/hs1371-stopped-phone.png` });
  await phone.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  mock.close();
  db.close();
}
check("画面のエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
