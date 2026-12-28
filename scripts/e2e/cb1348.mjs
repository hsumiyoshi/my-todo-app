import http from "node:http";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1348: 秘書の振り分け・順番決めと、計画ごとの今の詰まり(質問621。#1754 で、詰まりは秘書が選ぶ形に替えた)。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受け、本物の SDK の流れ(SSE)で返す。
// 確かめる事: 毎時の仕事(/api/cron)で、秘書が止まっている段を今の詰まりに選び、訳を付ける・AI の鍵では決められない・
// ホームの段の一覧で「違う」を押すと選び直す・ほかの段を「詰まりにする」と、秘書は替えない・
// 振り分けと順番の札(「秘書長が決めた」の印・このとおりにする・違う)・10件のうち9件で「任せますか」・任せた振り分けは秘書長が当て、
// 「違う(戻す)」で戻して任せるのをやめる・クローンの画面の「秘書長がした事」と「違う」・AI の start_session と get_briefing で読める・
// PC と スマホ(390px)で横に動かない・ページのエラーが無い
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
  return res.isError ? { error: res.content[0].text } : res.content[0].text;
};
const AI = "claude-code:haruki"; // 事業AI(呼び名の既定がある)
const add = async (title, extra = {}) => (await req("POST", "/api/tasks", { title, status: "todo", ...extra })).json.task;

// ---- 偽の Claude API ----
const requests = [];
const toolNames = (body) => (body.tools ?? []).map((t) => t.name);
const firstText = (body) => body.messages[0]?.content?.[0]?.text ?? "";
const lastUser = (body) => body.messages.filter((m) => m.role === "user").at(-1);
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
const seqs = {};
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
    if (names.includes("propose_stall"))
      return sse(res, { model, blocks: [tool("toolu_stall", "propose_stall", { items: [], ask_more: [] })], stop: "tool_use" });
    if (names.includes("propose_asks")) return sse(res, { model, blocks: [tool("toolu_a", "propose_asks", { items: [] })], stop: "tool_use" });
    if (names.includes("propose_notes")) return sse(res, { model, blocks: [tool("toolu_n", "propose_notes", { summary: "まとめ", notes: [] })], stop: "tool_use" });
    if (names.includes("propose_wants")) return sse(res, { model, blocks: [tool("toolu_w", "propose_wants", { items: [{ text: "週の案", reason: "#1", weight: "low" }] })], stop: "tool_use" });
    if (names.includes("propose_drafts")) return sse(res, { model, blocks: [tool("toolu_d", "propose_drafts", { items: [] })], stop: "tool_use" });
    // 受付
    if (lastUser(body).content.some((b) => b.type === "tool_result")) return sse(res, { model, blocks: [{ type: "text", text: "札を出しました。" }], stop: "end_turn" });
    const said = userTexts(body);
    if (said.includes("CB1348 振り分けて2"))
      return sse(res, { model, blocks: [tool("toolu_route2", "propose_route", { seq: seqs.inbox2, assignee: "business", why: "会社の調べ物" })], stop: "tool_use" });
    if (said.includes("CB1348 振り分けて"))
      return sse(res, { model, blocks: [tool("toolu_route", "propose_route", { seq: seqs.inbox1, assignee: "business", why: "会社の調べ物" })], stop: "tool_use" });
    if (said.includes("CB1348 順番を決めて"))
      return sse(res, {
        model,
        blocks: [tool("toolu_order", "propose_order", { items: [{ seq: seqs.ai1, priority: 0 }, { seq: seqs.ai2, priority: 2 }], why: "今の詰まりを先にする" })],
        stop: "tool_use",
      });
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
/** ホームの計画を全部出す(#1776: 上に3つまで出し、残りは1行にたたむ) */
const openPlans = async (page) => {
  const card = page.locator(".goals-card.strong");
  await card.locator(".mile-week").waitFor({ timeout: 15_000 });
  for (const f of await card.locator('.mile-fold[aria-expanded="false"]').elementHandles()) await f.click();
  return card;
};
/** 計画の名前を押し、今の1件と段の一覧を開く。返すのは計画の行 */
const openPlan = async (page, key) => {
  const row = page.locator(`.goals-card.strong li[data-plan="${key}"]`);
  const name = row.locator("button.mile-plan-name");
  await name.waitFor({ timeout: 10_000 });
  if ((await name.getAttribute("aria-expanded")) !== "true") await name.click();
  await row.locator(".mile-inside").waitFor({ timeout: 10_000 });
  return row;
};
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const neckOf = (taskId) => db.prepare("SELECT * FROM chief_bottlenecks WHERE task_id = ? AND status = 'active'").get(taskId);
const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();
/** 詰まりと、そのタスクの記録を h 時間前にする(毎時の仕事で、24時間動いていない詰まりとして見る) */
const age = (taskId, h) => {
  db.prepare("UPDATE chief_bottlenecks SET set_at = ? WHERE task_id = ?").run(hoursAgo(h), taskId);
  db.prepare("UPDATE activity_log SET created_at = ? WHERE task_id = ?").run(hoursAgo(h + 1), taskId);
  db.prepare("UPDATE tasks SET created_at = ?, updated_at = ? WHERE id = ?").run(hoursAgo(h + 1), hoursAgo(h + 1), taskId);
};

// 種まき: 計画を3つ。【引っ越し】は2件が待つ人間の段、【見積もり】は予定日を過ぎた AI の段が止まっている。【家族旅行】は人間が決める
const moveA = await add("【CB1348 引っ越し】書類を集める");
const moveB = await add("【CB1348 引っ越し】業者を決める");
db.prepare("INSERT INTO task_deps (task_id, depends_on, created_at, created_by) VALUES (?, ?, ?, 'human')").run(moveB.id, moveA.id, new Date().toISOString());
const moveC = await add("【CB1348 引っ越し】荷物を詰める");
db.prepare("INSERT INTO task_deps (task_id, depends_on, created_at, created_by) VALUES (?, ?, ?, 'human')").run(moveC.id, moveA.id, new Date().toISOString());
const estA = await add("【CB1348 見積もり】見積もりを集める", { assigneeType: "ai", assigneeId: AI, description: "2社から取る", scheduledDate: "2026-01-05" });
await add("【CB1348 見積もり】比べる");
const famA = await add("【CB1348 家族旅行】妻と宿を決める", { assigneeType: "ai", assigneeId: AI });
await add("【CB1348 家族旅行】予約する");
const inbox1 = await add("CB1348 会社の調べ物", { status: "inbox" });
const inbox2 = await add("CB1348 会社の調べ物その2", { status: "inbox" });
const ai1 = await add("CB1348 AI の作業1", { assigneeType: "ai", assigneeId: AI, priority: 3 });
const ai2 = await add("CB1348 AI の作業2", { assigneeType: "ai", assigneeId: AI });
Object.assign(seqs, { inbox1: inbox1.seq, inbox2: inbox2.seq, ai1: ai1.seq, ai2: ai2.seq });
check("0. 種まき", !!moveA?.id && !!estA?.id && !!famA?.id && !!inbox2?.id, JSON.stringify({ moveA: !!moveA, estA: !!estA }));

// 詰まりの口は人間だけ。AI は読める
const plans = (await req("GET", "/api/plans", null, AI)).json.plans;
const movePlan = plans.find((p) => p.key === "label:CB1348 引っ越し");
check("0. AI の鍵でも、計画の今の詰まりの欄を読める(選ぶ前は空)", !!movePlan?.chief && movePlan.chief.bottleneck === null, JSON.stringify(movePlan?.chief));
const aiSet = await req("POST", "/api/chief/bottleneck", { action: "set", plan: "label:CB1348 引っ越し", task: moveA.id }, AI);
check("0. AI の鍵では、今の詰まりを決められない(403)", aiSet.status === 403 && !neckOf(moveA.id), JSON.stringify(aiSet.json));
const famSet = await req("POST", "/api/chief/bottleneck", { action: "set", plan: "label:CB1348 家族旅行", task: famA.id });
check("0. 人間は決められる", famSet.status === 200, JSON.stringify(famSet.json));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ymd = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const morning = new Date(`${ymd}T10:00:00+09:00`);
try {
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.clock.setFixedTime(morning);
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`PC: ${String(e)}`));

  // 1. 毎時の仕事: 止まっている段を、秘書が今の詰まりに選び、訳を付ける(鍵はまだ入れない。Claude API は呼ばない)
  for (const t of [moveA.id, moveB.id, moveC.id, estA.id]) age(t, 80);
  const cron1 = await req("GET", "/api/cron", null, AI);
  check("1. 毎時の仕事が動く", cron1.status === 200, JSON.stringify(cron1.json));
  check("1. 2件が待つ段を選び、訳を付ける", neckOf(moveA.id)?.set_by === "chief" && neckOf(moveA.id)?.why === "後ろで2件が待つ・3日 進んでいない", JSON.stringify(neckOf(moveA.id)));
  check("1. AI の番の段も選ぶ", (neckOf(estA.id)?.why ?? "").startsWith("予定日 1/5 を過ぎた"), JSON.stringify(neckOf(estA.id)));
  check("1. 人間が決めた段は替えない", neckOf(famA.id)?.set_by === "human");
  check("1. タスクにコメントを書かない・通知も送らない", db.prepare("SELECT count(*) AS n FROM activity_log WHERE actor = 'chief' AND task_id IN (?, ?)").get(moveA.id, estA.id).n === 0 && db.prepare("SELECT count(*) AS n FROM push_pending").get().n === 0);
  await p.goto(`${B}/`);
  await openPlans(p);
  const moveRow = await openPlan(p, "label:CB1348 引っ越し");
  const neck = moveRow.locator(".plan-cur", { has: p.locator(".plan-neck-mark") });
  await neck.waitFor({ timeout: 10_000 });
  check("1. 今の1件が詰まりの段になり、題名の横に「詰まり」の印", ((await neck.locator(".plan-cur-title").textContent()) ?? "").includes("書類を集める") && (await neck.locator(".plan-neck-mark").textContent()) === "詰まり", await neck.textContent());
  check("1. 訳の1行が出る", (await neck.locator(".plan-lack").textContent().catch(() => "")) === "後ろで2件が待つ・3日 進んでいない", await neck.textContent());
  await p.screenshot({ path: `${SP}/cb1348-home-neck-PC.png` });
  const stepOf = (t) => moveRow.locator(".plan-steps .plan-step", { hasText: t });
  await stepOf("書類を集める").waitFor({ timeout: 10_000 });
  check("1. 段の一覧に「今の詰まり」と「違う」", (await stepOf("書類を集める").locator(".plan-step-neck-mark").textContent().catch(() => "")) === "今の詰まり" && (await stepOf("書類を集める").getByRole("button", { name: "違う" }).count()) === 1);
  await stepOf("書類を集める").getByRole("button", { name: "違う" }).click();
  await waitFor(() => !neckOf(moveA.id));
  check("1. 「違う」で外れ、秘書はもう選ばない", !neckOf(moveA.id) && db.prepare("SELECT status FROM chief_bottlenecks WHERE task_id = ? ORDER BY id DESC LIMIT 1").get(moveA.id).status === "wrong");
  await req("GET", "/api/cron", null, AI);
  check("1. 次の毎時の仕事でも選ばない", !neckOf(moveA.id));
  await stepOf("業者を決める").getByRole("button", { name: "詰まりにする" }).click();
  await waitFor(() => neckOf(moveB.id));
  await req("GET", "/api/cron", null, AI);
  check("1. 人間が「詰まりにする」を押した段は、秘書が替えない", neckOf(moveB.id)?.set_by === "human");
  const estRow = await openPlan(p, "label:CB1348 見積もり");
  const estCur = estRow.locator(".plan-cur");
  check("1. ほかの計画の詰まりも出る", ((await estCur.textContent()) ?? "").includes("見積もりを集める") && (await estCur.locator(".plan-neck-mark").count()) === 1);
  check("PC: ホームは横に動かない", (await noOverflow(p)) <= 0);
  await moveRow.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/cb1348-plans-PC.png` });

  // 2. AI が読む: start_session の bottlenecks と、get_briefing の1行
  const session = await mcp(AI, "start_session", {});
  check("2. start_session に自分の担当の詰まりと訳", session.includes('"bottlenecks"') && session.includes("見積もりを集める") && session.includes("予定日 1/5 を過ぎた"), session.slice(0, 200));
  const brief = await mcp(AI, "get_briefing", { task_id: estA.id });
  check("2. get_briefing に「今の詰まり」の1行と訳", brief.includes("今の詰まりです(秘書が選んだ。予定日 1/5 を過ぎた"), brief.slice(0, 300));
  const keyR = await req("POST", "/api/chat/key", { key: GOOD_KEY });
  check("2. 鍵を入れる", keyR.status === 200, JSON.stringify(keyR.json));

  // 5. 受付の窓: 振り分けと順番の札
  await p.goto(`${B}/ai`);
  const chat = p.locator("section.ai-chat");
  await p.locator(".header-tools button", { hasText: "秘書と話す" }).waitFor({ timeout: 15_000 });
  if (!(await chat.isVisible())) await p.locator(".header-tools button", { hasText: "秘書と話す" }).click();
  await chat.waitFor({ timeout: 10_000 });
  const box = chat.locator(".ai-chat-compose textarea");
  const send = chat.locator(".ai-chat-send .btn.primary", { hasText: "送る" });
  await box.fill("CB1348 振り分けて");
  await send.click();
  const route = chat.locator(".ai-chat-card.chief-card.route", { hasText: "CB1348 会社の調べ物" });
  await route.waitFor({ timeout: 10_000 });
  check("5. 振り分けの札に「秘書が決めた」の印", ((await route.locator(".ai-chat-card-tag.chief").textContent()) ?? "") === "秘書が決めた");
  check("5. 押すまでは渡さない", db.prepare("SELECT assignee_type FROM tasks WHERE id = ?").get(inbox1.id).assignee_type === "human");
  await route.getByRole("button", { name: "このとおりにする" }).click();
  const routed = await waitFor(() => {
    const t = db.prepare("SELECT assignee_type, assignee_id, status FROM tasks WHERE id = ?").get(inbox1.id);
    return t.assignee_type === "ai" && t;
  });
  check("5. 押すと事業AI に渡し、Inbox は Todo になる(人間の操作)", routed?.assignee_id === AI && routed.status === "todo", JSON.stringify(routed));
  await box.fill("CB1348 順番を決めて");
  await send.click();
  const order = chat.locator(".ai-chat-card.chief-card.order");
  await order.waitFor({ timeout: 10_000 });
  check("5. 順番の札に「P3 → P0」の行", ((await order.textContent()) ?? "").includes("P3 → P0"), await order.textContent());
  await order.getByRole("button", { name: "違う" }).click();
  await order.locator("textarea").fill("今週は作業2を先にする");
  await order.getByRole("button", { name: "「違う」と送る" }).click();
  await order.locator(".ai-hint", { hasText: "「違う」と答えました" }).waitFor({ timeout: 8000 }).catch(() => {});
  check("5. 「違う」は変えずに閉じ、書いた文を覚える", db.prepare("SELECT priority FROM tasks WHERE id = ?").get(ai1.id).priority === 3 && !!db.prepare("SELECT 1 FROM clone_notes WHERE text = '今週は作業2を先にする'").get());
  await p.screenshot({ path: `${SP}/cb1348-chat-cards-PC.png` });

  // 6. 任せますか: 直近10件のうち9件がそのまま(種まき)→ 任せる → 秘書長が当てる → 「違う(戻す)」
  const conv = db.prepare("SELECT id FROM chat_conversations ORDER BY id DESC LIMIT 1").get().id;
  const seed = db.prepare(
    "INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, target_task_id, changes, applied_at, created_at) VALUES (?, -1, ?, '訳', 'business', 'route', ?, ?, ?, ?)"
  );
  for (let i = 0; i < 9; i++) {
    const outcome = i === 0 ? "differed" : "used";
    seed.run(conv, `種 ${i}`, inbox1.id, JSON.stringify({ seq: inbox1.seq, to: "business", from: { assigneeType: "human", assigneeId: null, status: "inbox", project: null }, why: "訳", outcome }), hoursAgo(2 - i * 0.1), hoursAgo(3));
  }
  await p.goto(`${B}/clone`);
  const offer = p.locator(".clone-offer[data-chief-kind='route']");
  await offer.waitFor({ timeout: 15_000 });
  check("6. 「秘書に振り分けを任せますか」", ((await offer.locator(".clone-offer-q").textContent()) ?? "") === "秘書に振り分けを任せますか");
  const aiKind = await req("POST", "/api/chief/kinds", { kind: "route", action: "enable" }, AI);
  check("6. AI の鍵では任せられない", aiKind.status === 403);
  await offer.getByRole("button", { name: "任せる" }).click();
  await waitFor(() => db.prepare("SELECT enabled FROM clone_kinds WHERE kind = 'chief|route'").get()?.enabled === 1);
  check("6. 「任せる」で任せた種類になる", db.prepare("SELECT enabled FROM clone_kinds WHERE kind = 'chief|route'").get()?.enabled === 1);
  // クローンの画面の「秘書長がした事」
  const sec = p.locator("section[aria-label='秘書がした事']");
  await sec.waitFor({ timeout: 10_000 });
  // これまでの数の1行は「数とふり返り」に畳んだ(#1486)。した事の並びは「秘書の今週」に残る
  check("6. 数の1行(振り分け・順番)", /振り分け \d+・順番 \d+/.test((await p.locator(".clone-chief-counts").textContent()) ?? ""), await p.locator(".clone-chief-counts").textContent());
  check("6. した事に、振り分けと順番の行が出る", (await sec.locator(".clone-chief", { hasText: "振り分け" }).count()) > 0 && (await sec.locator(".clone-chief", { hasText: "順番" }).count()) > 0, await sec.textContent());
  check("PC: クローンの画面は横に動かない", (await noOverflow(p)) <= 0);
  await sec.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/cb1348-clone-PC.png` });
  // 任せた振り分け: 秘書長が当てる
  await p.goto(`${B}/ai`);
  // 受付の窓は、5. で開いたまま(端末に覚える)。閉じている時だけ開く
  await p.locator(".header-tools button", { hasText: "秘書と話す" }).waitFor({ timeout: 15_000 });
  if (!(await chat.isVisible())) await p.locator(".header-tools button", { hasText: "秘書と話す" }).click();
  await chat.waitFor({ timeout: 10_000 });
  await box.fill("CB1348 振り分けて2");
  await send.click();
  const direct = chat.locator(".ai-chat-card.chief-card.route", { hasText: "CB1348 会社の調べ物その2" });
  await direct.waitFor({ timeout: 10_000 });
  await direct.locator(".ai-hint", { hasText: "任されているので" }).waitFor({ timeout: 8000 }).catch(() => {});
  const chiefUpd = db.prepare("SELECT actor FROM activity_log WHERE task_id = ? AND action = 'update' ORDER BY id DESC LIMIT 1").get(inbox2.id);
  check("6. 任せた振り分けは、秘書長が当てる(actor chief・印つき)", chiefUpd?.actor === "chief" && ((await direct.locator(".ai-hint").textContent()) ?? "").includes("任されているので"), JSON.stringify(chiefUpd));
  await direct.getByRole("button", { name: "違う(戻す)" }).click();
  await direct.getByRole("button", { name: "「違う」と送る" }).click();
  const back = await waitFor(() => {
    const t = db.prepare("SELECT assignee_type, status FROM tasks WHERE id = ?").get(inbox2.id);
    return t.assignee_type === "human" && t;
  });
  check("6. 「違う(戻す)」で元に戻し、任せるのをやめる", back?.status === "inbox" && db.prepare("SELECT enabled FROM clone_kinds WHERE kind = 'chief|route'").get()?.enabled === 0, JSON.stringify(back));
  // 札を出した後にタスクが変わった振り分けの札(押した時に断った札): 訳を出し、「このとおりにする」は出さない
  db.prepare(
    "INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, target_task_id, changes, created_at) VALUES (?, 0, 'CB1348 古い札', '訳', 'business', 'route', ?, ?, ?)"
  ).run(conv, inbox1.id, JSON.stringify({ seq: inbox1.seq, to: "business", from: { assigneeType: "human", assigneeId: null, status: "inbox", project: null }, why: "訳", stale: "AI が作業中です" }), new Date().toISOString());
  await p.reload();
  await p.locator(".header-tools button", { hasText: "秘書と話す" }).waitFor({ timeout: 15_000 });
  if (!(await chat.isVisible())) await p.locator(".header-tools button", { hasText: "秘書と話す" }).click();
  const stale = chat.locator(".ai-chat-card.chief-card.route", { hasText: "CB1348 古い札" });
  await stale.waitFor({ timeout: 10_000 });
  check(
    "6. 古くなった札は、訳を出し、「このとおりにする」を出さない",
    ((await stale.locator(".ai-hint").textContent()) ?? "").startsWith("渡せません: AI が作業中です") && (await stale.getByRole("button", { name: "このとおりにする" }).count()) === 0,
    await stale.textContent()
  );
  check("PC: 受付の窓は横に動かない", (await noOverflow(p)) <= 0);
  await pc.close();

  // 7. スマホの幅(390px): 計画の行・受付の窓の秘書長の札・クローンの画面
  const W = 390;
  const phone = await browser.newContext({ viewport: { width: W, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  // #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
  await phone.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
  await phone.clock.setFixedTime(morning);
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/`);
  const mStrip = await openPlans(m);
  const mNeck = (await openPlan(m, "label:CB1348 引っ越し")).locator(".plan-cur");
  await mNeck.waitFor({ timeout: 10_000 });
  check("7. スマホのホームは横に動かない", (await noOverflow(m)) <= 0);
  const neckInside = await mStrip.evaluate((el) => [...el.querySelectorAll(".plan-cur, .plan-cur button, .plan-cur span")].every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
  check("7. 今の1件とボタンは画面の中", neckInside);
  await mNeck.scrollIntoViewIfNeeded();
  await m.screenshot({ path: `${SP}/cb1348-plans-phone.png` });
  const fab = m.locator(".chat-fab");
  await fab.waitFor({ timeout: 10_000 });
  await fab.tap();
  const mc = m.locator("section.ai-chat");
  await mc.waitFor({ timeout: 8000 });
  await mc.locator(".ai-chat-card.chief-card").first().waitFor({ timeout: 8000 });
  const inside = await mc.evaluate((el) => [...el.querySelectorAll(".ai-chat-card button, .ai-chat-card select")].every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
  check("7. 秘書長の札のボタンは画面の中", inside);
  check("7. スマホの受付の窓は横に動かない", (await noOverflow(m)) <= 0);
  await mc.locator(".ai-chat-card.chief-card.order").scrollIntoViewIfNeeded();
  await m.screenshot({ path: `${SP}/cb1348-chat-phone.png` });
  await m.goto(`${B}/clone`);
  await m.locator("section[aria-label='秘書がした事'] .clone-chief").first().waitFor({ timeout: 15_000 });
  check("7. スマホのクローンの画面は横に動かない", (await noOverflow(m)) <= 0);
  const btnInside = await m.locator(".clone-page button").evaluateAll((els) => els.every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
  check("7. クローンの画面のボタンは画面の中", btnInside);
  await m.locator("section[aria-label='秘書がした事']").scrollIntoViewIfNeeded();
  await m.screenshot({ path: `${SP}/cb1348-clone-phone.png` });
  await phone.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  mock.close();
  // 同じ台帳で続けて流す組の数を変えないよう、この組のタスク・詰まり・札・任せる種類を片付ける
  db.prepare("UPDATE tasks SET status = 'archived' WHERE title LIKE '%CB1348%'").run();
  db.prepare("DELETE FROM chief_bottlenecks").run();
  for (const t of ["stall_items", "stall_reports", "chief_consults"]) db.prepare(`DELETE FROM ${t}`).run();
  db.prepare("DELETE FROM clone_kinds").run();
  db.prepare("DELETE FROM chat_proposals").run();
  // 「違う」で覚えた決まり(あなたの言葉)も消す。同じ台帳で続けて流す cs1336 が、出どころ judgment の決まりを数える
  db.prepare("DELETE FROM clone_notes").run();
  db.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
