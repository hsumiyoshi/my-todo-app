import http from "node:http";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1261: クローンの段2・段3。AI の質問と報告に、クローンが答えの下書きを付け、人間が任せた種類の質問にだけ答える。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受け、本物の SDK の流れ(SSE)で返す。
// 確かめる事: 「下書きを作る」で下書きが付く・AI の画面の質問と報告のカードに出る・「この答えで送る」で人間の答えとして送る・
// タスクの窓の質問で「直して送る」・タスクの窓の報告で「この答えで送る」(続けて依頼する)・質問箱でも送れる・
// 種類を任せると、次の回でクローンが答え「クローンが答えた物」に出る・本番の質問には答えない・「任せますか」と「まだ」・
// AI の画面の「クローン(N)」に「任せますか」を足す・AI が変えた物にも出る・スマホの幅で横に動かない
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
const AI = "claude-code:haruki"; // 事業AI(呼び名の既定がある)

/** AI の質問。タスクは AI の名指し */
async function quiz(title, text, options) {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  const q = (await req("POST", "/api/questions", { taskId: t.id, text, options }, AI)).json.question;
  return { ...t, qid: q.id };
}
/** AI の報告(人間が選ぶ前) */
async function reported(title, text) {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, AI);
  await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: text }, AI);
  return t;
}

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
    ev("content_block_start", { index: i, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
    ev("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    ev("content_block_stop", { index: i });
  }
  ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 400 } });
  ev("message_stop", {});
  res.end();
}
const WHY = "前に同じ形で決めた(#12 の答え)";
/** 見出しの題名ごとの下書き。無い物は、選択肢の1番か「完了にする」 */
const PLAN = {
  "CL1261B 色を決める": { option: 2 },
  "CL1261B 表を直す": { action: "reject", reject_text: "テストも足してください" },
};
function draftItems(first) {
  const out = [];
  for (const m of first.matchAll(/### \[(質問 q|報告 #)(\d+)\] [^(]*\(#\d+「([^」]*)」/g)) {
    const id = Number(m[2]);
    const plan = PLAN[m[3]] ?? {};
    if (m[1] === "報告 #") out.push({ target: "report", id, action: plan.action ?? "approve", ...(plan.reject_text ? { reject_text: plan.reject_text } : {}), reason: WHY });
    else out.push({ target: "question", id, option: plan.option ?? 1, reason: WHY });
  }
  return out;
}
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
    if (names.includes("propose_drafts"))
      return sse(res, { model: body.model, blocks: [{ id: `toolu_d${requests.length}`, name: "propose_drafts", input: { items: draftItems(firstText(body)) } }], stop: "tool_use" });
    if (names.includes("propose_notes"))
      return sse(res, { model: body.model, blocks: [{ id: "toolu_n", name: "propose_notes", input: { summary: "まとめ", notes: [] } }], stop: "tool_use" });
    if (names.includes("propose_wants"))
      return sse(res, { model: body.model, blocks: [{ id: "toolu_w", name: "propose_wants", input: { items: [{ text: "週の案", reason: "#1 のコメント", weight: "low" }] } }], stop: "tool_use" });
    return sse(res, { model: body.model, blocks: [], stop: "end_turn" });
  }
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const db = new Database(process.env.E2E_DB ?? "");
const draftOf = (taskId) => db.prepare("SELECT * FROM clone_drafts WHERE task_id = ? ORDER BY id DESC LIMIT 1").get(taskId);
const questionOf = (qid) => db.prepare("SELECT answer, answered_by, answered_at FROM questions WHERE id = ?").get(qid);
const waitFor = async (fn, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v || Date.now() > end) return v;
    await new Promise((ok) => setTimeout(ok, 200));
  }
};
/**
 * AI の画面の列の並びが、1.2秒替わらなくなるまで待つ。画面は、並びが替わってから0.7秒の押下を捨てる(useSettleGuard)。
 * 決まった秒数だけ待つと、読み直しが遅い時に、替わる前に待ち終えて押下が捨てられた
 */
const listSettled = async (page, ms = 15_000) => {
  const order = () => page.evaluate(() => [...document.querySelectorAll('[id^="ai-thread-"]')].map((e) => e.id).join(","));
  const end = Date.now() + ms;
  let last = await order();
  let since = Date.now();
  while (Date.now() < end) {
    await page.waitForTimeout(200);
    const now = await order();
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= 1200) return;
  }
};

// 種まき: 質問3つと報告2つ(どれも事業AI)
const Q1 = await quiz("CL1261B どちらで進める", "画面の並びをどちらで進めますか", ["A で進める", "B で進める"]);
const R1 = await reported("CL1261B 見出しを直す", "見出しを直しました");
const Q2 = await quiz("CL1261B 色を決める", "ボタンの色はどちらにしますか", ["青にする", "赤にする"]);
const R2 = await reported("CL1261B 表を直す", "表を直しました");
const Q3 = await quiz("CL1261B 置き場を決める", "書類の置き場はどちらにしますか", ["棚に置く", "箱に置く"]);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));

  // 1. 鍵が無い間に画面を開く(週の回は止めた記録になる)。鍵を入れて「下書きを作る」
  await p.goto(`${B}/clone`);
  const run = p.locator("button.clone-drafts-run");
  await run.waitFor({ timeout: 15_000 });
  check("1. 下書きが無い時の文", ((await p.locator("section[aria-label='下書き'] .clone-empty").textContent()) ?? "").includes("「下書きを作る」を押すと"));
  const key = await req("POST", "/api/chat/key", { key: GOOD_KEY });
  check("1. 鍵を入れる", key.status === 200, JSON.stringify(key));
  await p.reload();
  await run.waitFor({ timeout: 15_000 });
  // 動いた記録・任せる種類・種類ごとの下書きは「任せる種類と費用」に畳んだ(#1486)。開くと、この端末で覚える
  await openFold(p, "kinds");
  await run.click();
  const row1 = p.locator(".clone-run-row", { hasText: "下書きを5件作りました" });
  await row1.waitFor({ timeout: 20_000 });
  const draftReq = requests.find((r) => toolNames(r).includes("propose_drafts"));
  check("1. 下書きの回には、読む道具と propose_drafts を渡す", !!draftReq && toolNames(draftReq).includes("get_task") && !toolNames(draftReq).includes("propose_task"), JSON.stringify(draftReq && toolNames(draftReq)));
  check("1. 渡す物に、選択肢の番号が付く", firstText(draftReq).includes("1. A で進める\n2. B で進める"), firstText(draftReq).slice(0, 500));
  const cells = await p.locator(".clone-kind-stats tbody tr").evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
  check(
    "1. 種類ごとの数(質問3・報告2)",
    JSON.stringify(cells) ===
      JSON.stringify([
        ["事業AI・質問", "3", "0", "—"],
        ["事業AI・報告", "2", "0", "—"],
      ]),
    JSON.stringify(cells)
  );
  check("1. 下書きは5件とも、人間が選ぶ前", db.prepare("SELECT count(*) AS n FROM clone_drafts WHERE status = 'pending'").get().n === 5);
  check("1. 動いた記録に「下書き」「ボタン」", ((await row1.textContent()) ?? "").includes("下書き") && ((await row1.textContent()) ?? "").includes("ボタン"));

  // 2. AI の画面: 質問のカードと報告のカードに下書き。「この答えで送る」で人間の答えとして送る
  await p.goto(`${B}/ai`);
  const t1 = p.locator(`#ai-thread-${Q1.id}`);
  const d1 = t1.locator(".clone-draft");
  await d1.waitFor({ timeout: 15_000 });
  check("2. 質問のカードに下書き(選ぶ物と訳)", ((await d1.textContent()) ?? "").includes("「A で進める」を選ぶ") && ((await d1.textContent()) ?? "").includes(`訳: ${WHY}`), await d1.textContent());
  check("2. 質問の下書きは「直して送る」も出す", (await d1.getByRole("button", { name: "直して送る" }).count()) === 1);
  await p.screenshot({ path: `${SP}/cl1261b-ai-draft.png` });
  await d1.getByRole("button", { name: "この答えで送る" }).click();
  const a1 = await waitFor(() => questionOf(Q1.qid).answered_at && questionOf(Q1.qid));
  check("2. 「この答えで送る」で、人間の答えとして送る", a1 && a1.answer === "A で進める" && a1.answered_by === "human", JSON.stringify(a1));
  check("2. 下書きは「そのまま」", draftOf(Q1.id).status === "used", draftOf(Q1.id).status);
  await t1.locator(".ai-answered", { hasText: "あなたの答え: A で進める" }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("2. 答えはカードに「あなたの答え」で出る", (await t1.locator(".ai-answered").count()) === 1);
  const t2 = p.locator(`#ai-thread-${R1.id}`);
  const d2 = t2.locator(".clone-draft");
  await d2.waitFor({ timeout: 10_000 });
  check("2. 報告のカードに下書き(完了にする)", ((await d2.textContent()) ?? "").includes("「完了にする」を選ぶ"), await d2.textContent());
  check("2. 完了にするの下書きは、直さない", (await d2.getByRole("button", { name: "直して送る" }).count()) === 0);
  // 答えた後は並びが替わる。替わった直後の押下は、画面が捨てる(useSettleGuard。押し間違いの守り)
  await listSettled(p);
  await d2.getByRole("button", { name: "この答えで送る" }).click();
  const r1 = await waitFor(() => db.prepare("SELECT status FROM tasks WHERE id = ?").get(R1.id).status === "done");
  check("2. 報告は完了になる", r1 && draftOf(R1.id).status === "used", draftOf(R1.id).status);

  // 3. タスクの窓: 質問の「直して送る」(直した物として数える)。報告の「この答えで送る」(続けて依頼する)
  await p.goto(`${B}/tasks/${Q2.id}`);
  const d3 = p.locator(".detail-question .clone-draft");
  await d3.waitFor({ timeout: 15_000 });
  check("3. タスクの窓の質問にも下書き", ((await d3.textContent()) ?? "").includes("「赤にする」を選ぶ"), await d3.textContent());
  await d3.getByRole("button", { name: "直して送る" }).click();
  const free = p.locator(`#question-free-${Q2.qid}`);
  check("3. 「直して送る」で、書く欄に下書きが入る", (await free.inputValue()) === "赤にする", await free.inputValue());
  await free.fill("赤にする。濃いめで");
  await p.locator(".detail-question .question-free button[type=submit]").click();
  const a3 = await waitFor(() => questionOf(Q2.qid).answered_at && questionOf(Q2.qid));
  check("3. 直した文で答える", a3 && a3.answer === "赤にする。濃いめで", JSON.stringify(a3));
  check("3. 下書きは「直した」", draftOf(Q2.id).status === "edited", draftOf(Q2.id).status);
  await p.goto(`${B}/tasks/${R2.id}`);
  const d4 = p.locator(".detail-question.report .clone-draft");
  await d4.waitFor({ timeout: 15_000 });
  check("3. タスクの窓の報告にも下書き(続けて依頼する)", ((await d4.textContent()) ?? "").includes("「続けて依頼する」: テストも足してください"), await d4.textContent());
  await d4.getByRole("button", { name: "この答えで送る" }).click();
  // 置き場が変わった後に、下書きを閉じる。両方を待つ(置き場だけを待つと、閉じる前に読む事があった)
  const r2 = await waitFor(() => db.prepare("SELECT status FROM tasks WHERE id = ?").get(R2.id).status === "todo" && draftOf(R2.id).status !== "pending");
  const rejectText = db.prepare("SELECT detail FROM activity_log WHERE task_id = ? AND action = 'comment' ORDER BY id DESC LIMIT 1").get(R2.id)?.detail ?? "";
  check("3. 続けて依頼する(頼む文は下書きのまま)", r2 && rejectText.includes("テストも足してください") && draftOf(R2.id).status === "used", `${draftOf(R2.id).status} ${rejectText}`);

  // 4. 質問箱(PC): 下書きを「この答えで送る」
  await p.goto(`${B}/?q=${Q3.qid}`);
  const d5 = p.locator(".bell-panel .clone-draft");
  await d5.waitFor({ timeout: 15_000 });
  check("4. 質問箱にも下書き", ((await d5.textContent()) ?? "").includes("「棚に置く」を選ぶ"), await d5.textContent());
  await d5.getByRole("button", { name: "この答えで送る" }).click();
  const a5 = await waitFor(() => questionOf(Q3.qid).answered_at && questionOf(Q3.qid));
  check("4. 質問箱から送る", a5 && a5.answer === "棚に置く" && draftOf(Q3.id).status === "used", JSON.stringify(a5));

  // 5. 任せる種類: 事業AI の質問を任せる → 次の回で、クローンが答える。本番の質問には答えない
  await p.goto(`${B}/clone`);
  const kindRow = p.locator(".clone-kind", { hasText: "事業AIの質問" });
  await kindRow.waitFor({ timeout: 15_000 });
  check("5. 種類の行(直近3件のうち、そのまま2件)", ((await kindRow.textContent()) ?? "").includes("直近3件のうち、そのまま2件"), await kindRow.textContent());
  await kindRow.getByRole("button", { name: "任せる" }).click();
  await kindRow.locator(".clone-tag", { hasText: "任せている" }).waitFor({ timeout: 10_000 });
  check("5. 任せると「任せている」", db.prepare("SELECT enabled FROM clone_kinds WHERE kind = ?").get(`ai:${AI}|question`)?.enabled === 1);
  check("5. 報告の種類は、任せる行に出さない", (await p.locator(".clone-kind", { hasText: "報告" }).count()) === 0);
  const Q4 = await quiz("CL1261B 並びを決める", "一覧の並びはどちらにしますか", ["新しい順", "古い順"]);
  const Q5 = await quiz("CL1261B 出す許可", "v300 を出してよいですか", ["本番に出す", "まだ出さない"]);
  await p.locator("button.clone-drafts-run").click();
  await p.locator(".clone-run-row", { hasText: "任せた種類の質問に1件答えました" }).waitFor({ timeout: 20_000 });
  const ans = p.locator(".clone-answer").first();
  await ans.waitFor({ timeout: 10_000 });
  const ansText = (await ans.textContent()) ?? "";
  check("5. 「秘書が答えた物」に出る(タスク・選んだ答え・訳)", ansText.includes(`#${Q4.seq} CL1261B 並びを決める`) && ansText.includes("選んだ答え: 新しい順") && ansText.includes(`訳: ${WHY}`), ansText);
  check("5. 取り消せない事と、直し方を書く(「秘書がした事」の行)", ansText.includes("取り消せません") && (await p.locator("section[aria-label='秘書がした事'] .clone-answer").count()) === 1);
  const a4 = questionOf(Q4.qid);
  check("5. 答えた人は clone", a4.answer === "新しい順" && a4.answered_by === "clone", JSON.stringify(a4));
  check("5. 本番の質問には答えない(下書きのまま)", questionOf(Q5.qid).answered_at === null && /「本番」/.test(draftOf(Q5.id).held ?? ""), JSON.stringify(draftOf(Q5.id)));
  await p.goto(`${B}/ai`);
  const t4 = p.locator(`#ai-thread-${Q4.id}`);
  await t4.locator(".ai-answered").waitFor({ timeout: 15_000 });
  check("5. AI の画面では「秘書の答え」と出す", ((await t4.locator(".ai-answered").textContent()) ?? "") === "秘書の答え: 新しい順", await t4.locator(".ai-answered").textContent());
  const d6 = p.locator(`#ai-thread-${Q5.id} .clone-draft`);
  await d6.waitFor({ timeout: 10_000 });
  check("5. 本番の質問の下書きに、答えなかった訳", ((await d6.locator(".clone-draft-held").textContent()) ?? "").includes("本番"), await d6.textContent());
  const changes = (await req("GET", "/api/ai-changes")).json.items.filter((i) => i.kind === "clone_answer");
  check("5. AI が変えた物にも出る(秘書)", changes.length === 1 && changes[0].actorLabel === "秘書" && changes[0].text.includes("「新しい順」と答えた"), JSON.stringify(changes));

  // 6. 「任せますか」: 開発AI の質問で、直近10件のうち9件がそのまま(記録を入れて確かめる)。「クローン(N)」に足す。「まだ」で消える
  const now = new Date().toISOString();
  const ins = db.prepare(
    "INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, created_at, resolved_at) VALUES ('question', ?, ?, 'ai:claude-code:app-dev', '{}', '訳', ?, ?, ?)"
  );
  for (let i = 0; i < 10; i++) ins.run(String(900000 + i), `cl1261b-offer-${i}`, i === 0 ? "other" : "used", now, now);
  await p.goto(`${B}/ai`);
  await p.waitForFunction(() => /秘書\(1\)/.test(document.querySelector("a.clone-link")?.textContent ?? ""), null, { timeout: 10_000 }).catch(() => {});
  check("6. 「秘書(N)」に「任せますか」を足す", ((await p.locator("a.clone-link").textContent()) ?? "") === "秘書(1)", await p.locator("a.clone-link").textContent());
  await p.goto(`${B}/clone`);
  const offer = p.locator(".clone-offer");
  await offer.waitFor({ timeout: 15_000 });
  check("6. 「開発AIの質問を任せますか」", ((await offer.locator(".clone-offer-q").textContent()) ?? "") === "開発AIの質問を任せますか", await offer.textContent());
  check("6. 聞くだけで、入れない", db.prepare("SELECT enabled FROM clone_kinds WHERE kind = 'ai:claude-code:app-dev|question'").get()?.enabled !== 1);
  await offer.getByRole("button", { name: "まだ" }).click();
  await p.waitForFunction(() => document.querySelectorAll(".clone-offer").length === 0, null, { timeout: 10_000 }).catch(() => {});
  check("6. 「まだ」で消える", (await p.locator(".clone-offer").count()) === 0);
  await pc.close();

  // 7. スマホの幅: クローンの画面と AI の画面は横に動かない。下書きのボタンは画面の中
  const W = 390;
  const phone = await browser.newContext({ viewport: { width: W, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.goto(`${B}/clone`);
  await m.locator(".clone-answer").first().waitFor({ timeout: 15_000 });
  const wide = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("7. クローンの画面は横に動かない", wide <= 0, String(wide));
  const inside = await m.locator(".clone-page button").evaluateAll((els) => els.every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
  check("7. ボタンは画面の中", inside);
  await m.screenshot({ path: `${SP}/cl1261b-phone-clone.png`, fullPage: true });
  await m.goto(`${B}/tasks/${Q5.id}`);
  const d7 = m.locator(".detail-question .clone-draft");
  await d7.waitFor({ timeout: 15_000 });
  const db7 = await d7.boundingBox();
  check("7. タスクの窓の下書きは画面の中", !!db7 && db7.x >= 0 && db7.x + db7.width <= W + 0.5, JSON.stringify(db7));
  check("7. タスクの窓は横に動かない", (await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await m.screenshot({ path: `${SP}/cl1261b-phone-task.png`, fullPage: true });
  await phone.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  mock.close();
  db.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
