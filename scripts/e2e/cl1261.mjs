import http from "node:http";
import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1261: クローンの段1。人間のやりたい事の表を、クローン(Claude API)が案にし、人間が決める。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受け、本物の SDK の流れ(SSE)で返す。
// 確かめる事: 「表を見直す」で案が出る(動いている間はボタンを押せない)・決める・直す・外す・戻すで欄が変わる・
// 鍵が無い時の週の回は止めた記録になる・週の回(止めた記録を消し、画面を開いて動かす)でふり返りのまとめと数と決まりの案が出る・採る・
// 次の回に、採った決まり・人間の直し・外した物が渡る・AI の画面の「クローン(N)」・スマホの幅で横に動かない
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

// ---- 偽の Claude API ----
const requests = [];
const toolNames = (body) => (body.tools ?? []).map((t) => t.name);
const firstText = (body) => body.messages[0]?.content?.[0]?.text ?? "";
const hasResult = (body, id) => body.messages.at(-1).content.some?.((b) => b.type === "tool_result" && b.tool_use_id === id);
// モデルの名前は書かず、送られて来た名前をそのまま返す(受付と同じ CHAT_MODEL を使う事は、ユニットテストで確かめる)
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
const it = (text, weight = "mid", reason = "#12 のコメント") => ({ text, reason, weight });
const FIRST_ITEMS = [
  it("家族と出かける日を増やす", "high", "#12 のコメント・12/6 の聞き取り"),
  it("体を動かす", "mid", "11/30 の週次レビュー"),
  it("英語を話せるようになる", "low", "計画【英語】"),
  it("本を読む時間を取る", "mid", "#20 のコメント"),
  it("重みが違う案", "top"),
  it("本を読む時間を取る", "mid", "#21 のコメント"),
];
let wantsRuns = 0;
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  let raw = "";
  for await (const c of req) raw += c;
  const key = req.headers["x-api-key"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key !== GOOD_KEY) return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid" } }));
  const modelPath = /^\/v1\/models\/([\w.-]+)$/.exec(u.pathname);
  if (req.method === "GET" && modelPath)
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: modelPath[1], display_name: modelPath[1], created_at: "2026-11-01T00:00:00Z" }));
  if (req.method === "POST" && u.pathname === "/v1/messages/count_tokens") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
  if (req.method === "POST" && u.pathname === "/v1/messages") {
    const body = JSON.parse(raw);
    requests.push(body);
    const names = toolNames(body);
    if (names.includes("propose_notes")) {
      const notes = [
        { text: "1回の会話でだけ出た事は出さない", why: "外した案は、どれも1回だけの話だった" },
        { text: "体の事は、続けたい形で書く", why: "「体を動かす」が「毎朝15分歩く」に直された" },
      ];
      return sse(res, { model: body.model, blocks: [{ type: "tool_use", id: "toolu_notes", name: "propose_notes", input: { summary: "そのまま決めた割合は33%でした。\n直された案は、形が大きすぎました。次は続けたい形で書きます。", notes } }], stop: "tool_use" });
    }
    if (names.includes("propose_wants")) {
      if (body.messages.length === 1) wantsRuns++;
      // 1回目(ボタン): 先に読む道具を1回使い、少し待ってから案を出す(動いている間の画面を見るため)
      if (wantsRuns === 1 && body.messages.length === 1) {
        await wait(2500);
        return sse(res, { model: body.model, blocks: [{ type: "tool_use", id: "toolu_read", name: "search_tasks", input: { query: "CL1261" } }], stop: "tool_use" });
      }
      if (wantsRuns === 1 && hasResult(body, "toolu_read")) return sse(res, { model: body.model, blocks: [{ type: "tool_use", id: "toolu_w1", name: "propose_wants", input: { items: FIRST_ITEMS } }], stop: "tool_use" });
      return sse(res, { model: body.model, blocks: [{ type: "tool_use", id: `toolu_w${wantsRuns}`, name: "propose_wants", input: { items: [it(`${wantsRuns}回目の案`, "low")] } }], stop: "tool_use" });
    }
    return sse(res, { model: body.model, blocks: [], stop: "end_turn" });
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
const db = new Database(process.env.E2E_DB ?? "");
const runsInDb = () => db.prepare("SELECT kind, trigger, status, error FROM clone_runs ORDER BY id").all();

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const W = 390;
  const H = 844;
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));

  // 1. AI の画面の「クローン」から開く。案が無い時は数を出さない
  await m.goto(`${B}/ai`);
  const link = m.locator("a.clone-link");
  await link.waitFor({ timeout: 15000 });
  check("1. AI の画面に「秘書」(#1371 でクローンを秘書にまとめた。案が0の時は数を出さない)", (await link.textContent()) === "秘書", await link.textContent());
  const lb = await link.boundingBox();
  check("1. 「秘書」は画面の中", !!lb && lb.x >= 0 && lb.x + lb.width <= W, JSON.stringify(lb));
  check("1. AI の画面は横に動かない", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  check("1. AI の画面を開いても、週の回は動かさない", runsInDb().length === 0, JSON.stringify(runsInDb()));
  await link.tap();
  await m.waitForURL(`${B}/clone`);
  const runBtn = m.locator("button.clone-run");
  await runBtn.waitFor({ timeout: 15000 });

  // 1. 画面を開くと週の回の時を確かめる。鍵がまだ無いので、動かさずに止めた記録が残る
  await m.locator(".clone-status", { hasText: "API の鍵がまだありません" }).waitFor({ timeout: 8000 });
  const skipped = runsInDb();
  check(
    "1. 鍵が無い時の週の回は、止めた記録になる(ふり返りと表を見直す)",
    JSON.stringify(skipped.map((r) => [r.kind, r.trigger, r.status])) ===
      JSON.stringify([
        ["review", "weekly", "skipped"],
        ["wants", "weekly", "skipped"],
      ]) && skipped.every((r) => /鍵がありません/.test(r.error ?? "")),
    JSON.stringify(skipped)
  );
  check("1. 動いた記録に「止めた」と訳を出す", (await m.locator(".clone-run-row.skipped").count()) === 2 && (await m.locator(".clone-run-row.skipped").first().textContent()).includes("鍵がありません"));
  // #1486 で、案は一番上の「あなたの番」に入れた。答える物が無い時は、あなたの番に1行
  check("1. 案が無い時の文", (await m.locator("section[aria-label='あなたの番'] .clone-empty").textContent())?.includes("「表を見直す」を押すと"));
  const key = await pageJson(m, "/api/chat/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: GOOD_KEY }) });
  check("1. 鍵を入れる", key.status === 200, JSON.stringify(key));
  await m.reload();
  await runBtn.waitFor({ timeout: 15000 });
  check("1. 止めた後24時間は、開いても週の回を動かさない", requests.length === 0 && runsInDb().length === 2, String(requests.length));
  check("1. 鍵を入れると、鍵の知らせは消える", (await m.locator(".clone-status").count()) === 0);

  // 2. 表を見直す: 動いている間はボタンを押せない・同じ口は 409。終わると案が出る
  await runBtn.tap();
  await m.locator(".clone-status", { hasText: "秘書が動いています" }).waitFor({ timeout: 8000 });
  check("2. 動いている間はボタンを押せない", (await runBtn.isDisabled()) && (await runBtn.textContent()) === "動いています…", await runBtn.textContent());
  const again = await pageJson(m, "/api/clone/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "wants" }) });
  check("2. 動いている間に押すと 409", again.status === 409, JSON.stringify(again));
  const proposedRows = m.locator("section[aria-label='案'] .clone-row");
  await m.waitForFunction(() => document.querySelectorAll("section[aria-label='案'] .clone-row").length === 4, null, { timeout: 20000 });
  await m.locator("button.clone-run", { hasText: "表を見直す" }).waitFor({ timeout: 10000 });
  const texts = (await proposedRows.locator(".clone-text").allTextContents()).map((t) => t.trim());
  check("2. 形の違う案と重なる案を外して、4件出る", JSON.stringify(texts) === JSON.stringify(["家族と出かける日を増やす", "体を動かす", "英語を話せるようになる", "本を読む時間を取る"]), JSON.stringify(texts));
  check("2. 重みと訳を出す", (await proposedRows.nth(0).locator(".clone-weight").textContent()) === "高" && (await proposedRows.nth(0).locator(".clone-reason").textContent()) === "訳: #12 のコメント・12/6 の聞き取り");
  const firstReq = requests[0];
  check(
    "2. クローンには読む道具と propose_wants だけを渡す(受付の札の道具は渡さない)",
    toolNames(firstReq).includes("propose_wants") && toolNames(firstReq).includes("get_reflections") && !toolNames(firstReq).some((n) => ["propose_task", "propose_change", "propose_estimates", "propose_skill"].includes(n)),
    JSON.stringify(toolNames(firstReq))
  );
  check("2. 考える量は high", firstReq.output_config?.effort === "high", JSON.stringify(firstReq.output_config));
  const runRow = m.locator(".clone-run-row").first();
  check(
    "2. 動いた記録に、外した数を書く",
    (await runRow.textContent()).includes("案を4件出しました。形が決まりと違う案を1件外しました。前からある物と重なる案を1件外しました。読む道具を1回使いました。"),
    await runRow.textContent()
  );
  check("2. 費用は source = clone で残る", db.prepare("SELECT count(*) AS n FROM chat_usage WHERE source = 'clone'").get().n === 2);
  await m.screenshot({ path: `${SP}/cl1261-phone-proposed.png`, fullPage: true });

  // 3. 決める・直す・外す・戻す。決めた物と外した物は「秘書が覚えている事」に畳んだ(#1486)ので、開く
  await openFold(m, "memory");
  const row = (t) => m.locator("section[aria-label='案'] .clone-row", { hasText: t });
  await row("家族と出かける日を増やす").getByRole("button", { name: "決める" }).tap();
  const decided = m.locator("section[aria-label='やりたい事']");
  await decided.locator(".clone-group[data-weight='high'] .clone-row", { hasText: "家族と出かける日を増やす" }).waitFor({ timeout: 8000 });
  check("3. 決めると「やりたい事」の重み 高 に並ぶ", (await row("家族と出かける日を増やす").count()) === 0);

  await row("体を動かす").getByRole("button", { name: "直す" }).tap();
  const edit = m.locator(".clone-edit");
  await edit.locator("textarea").fill("毎朝15分歩く");
  await edit.getByRole("button", { name: "低" }).tap();
  await m.screenshot({ path: `${SP}/cl1261-phone-edit.png`, fullPage: true });
  await edit.getByRole("button", { name: "直して決める" }).tap();
  const editedRow = decided.locator(".clone-group[data-weight='low'] .clone-row", { hasText: "毎朝15分歩く" });
  await editedRow.waitFor({ timeout: 8000 });
  check("3. 直すと決まり、「直した」の印が付く", (await editedRow.locator(".clone-tag").textContent()) === "直した");

  await row("英語を話せるようになる").getByRole("button", { name: "外す" }).tap();
  const fold = m.locator("details.clone-fold");
  await fold.locator("summary", { hasText: "外した物(1)" }).waitFor({ timeout: 8000 });
  await fold.locator("summary").tap();
  await fold.locator(".clone-row", { hasText: "英語を話せるようになる" }).getByRole("button", { name: "戻す" }).tap();
  await row("英語を話せるようになる").waitFor({ timeout: 8000 });
  check("3. 戻すと案に戻る", (await fold.locator("summary").textContent()) === "外した物(0)", await fold.locator("summary").textContent());
  await row("英語を話せるようになる").getByRole("button", { name: "外す" }).tap();
  await fold.locator("summary", { hasText: "外した物(1)" }).waitFor({ timeout: 8000 });
  check("3. 案に残るのは1件", (await proposedRows.count()) === 1);
  check("3. クローンはタスクを作らない", db.prepare("SELECT count(*) AS n FROM tasks WHERE created_by = 'clone' OR updated_by = 'clone'").get().n === 0);

  // 4. AI の画面の数
  await m.goto(`${B}/ai`);
  await m.waitForFunction(() => document.querySelector("a.clone-link")?.textContent === "秘書(1)", null, { timeout: 10000 });
  check("4. AI の画面の「秘書(N)」は、まだ見ていない案の数", true);

  // 5. 週の回: 止めた記録を消すと(24時間たった事にする)、画面を開いた時に動く(ふり返り → 表を見直す)
  db.prepare("DELETE FROM clone_runs WHERE trigger = 'weekly'").run();
  const before = requests.length;
  await m.goto(`${B}/clone`);
  // ふり返りは「数とふり返り」に畳んだ(#1486)
  await openFold(m, "numbers");
  const summary = m.locator(".clone-summary");
  await summary.waitFor({ timeout: 25000 });
  await m.locator("section[aria-label='案'] .clone-row", { hasText: "2回目の案" }).waitFor({ timeout: 25000 });
  const weekly = requests.slice(before);
  check(
    "5. 週の回は、ふり返り → 表を見直すの順",
    weekly.length === 2 && toolNames(weekly[0]).join() === "propose_notes" && toolNames(weekly[1]).includes("propose_wants"),
    JSON.stringify(weekly.map(toolNames))
  );
  const reviewFirst = firstText(weekly[0]);
  check("5. ふり返りには、アプリが数えた数を渡す", reviewFirst.includes("- そのまま決めた割合: この週 33% / これまで 33%") && reviewFirst.includes("「体を動かす」(中) → 「毎朝15分歩く」(低)"), reviewFirst.slice(0, 600));
  check("5. まとめを出す(改行も残す)", (await summary.textContent()) === "そのまま決めた割合は33%でした。\n直された案は、形が大きすぎました。次は続けたい形で書きます。", await summary.textContent());
  check("5. 割合を%で出す", (await m.locator(".clone-rate").textContent()).includes("この週 33%"), await m.locator(".clone-rate").textContent());
  const cells = await m.locator("section[aria-label='週のふり返り'] .clone-stats tbody tr").evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent)));
  check(
    "5. 数の表(この週・これまで)",
    JSON.stringify(cells) ===
      JSON.stringify([
        ["出した案", "4", "4"],
        ["そのまま決めた", "1", "1"],
        ["直して決めた", "1", "1"],
        ["外した", "1", "1"],
        ["まだ見ていない", "1", "1"],
      ]),
    JSON.stringify(cells)
  );
  const noteRows = m.locator(".clone-row[data-note]");
  check("5. 決まりの案が2件出る", (await noteRows.count()) === 2);
  await m.locator(".clone-row[data-note]", { hasText: "1回の会話でだけ出た事は出さない" }).getByRole("button", { name: "採る" }).tap();
  await m.locator("h3", { hasText: "採った決まり(1)" }).waitFor({ timeout: 8000 });
  await m.locator(".clone-row[data-note]", { hasText: "体の事は" }).getByRole("button", { name: "外す" }).tap();
  // 決まりの案が無くなると、あなたの番から決まりの案の欄が消える
  await m.waitForFunction(() => !document.querySelector("section[aria-label='決まりの案']"), null, { timeout: 8000 });
  check("5. 採る・外す", (await noteRows.count()) === 1);

  // 6. 次の回に、採った決まり・人間の直し・外した物・決めた物が渡る
  const before2 = requests.length;
  await m.locator("button.clone-run", { hasText: "表を見直す" }).tap();
  await m.locator("section[aria-label='案'] .clone-row", { hasText: "3回目の案" }).waitFor({ timeout: 20000 });
  const next = firstText(requests[before2]);
  check(
    "6. 次の回は、採った決まり・直し・外した物・決めた物を読む",
    next.includes("- 1回の会話でだけ出た事は出さない") &&
      !next.includes("体の事は、続けたい形で書く") &&
      next.includes("「体を動かす」(中) → 「毎朝15分歩く」(低)") &&
      /## 外したやりたい事[^#]*- 英語を話せるようになる/.test(next) &&
      /\[id \d+\] 高: 家族と出かける日を増やす/.test(next),
    next.slice(0, 900)
  );

  // 7. スマホの幅: 横に動かない。ボタンは画面の中
  await m.locator("details.clone-fold summary").tap();
  const wide = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("7. 横に動かない", wide <= 0, String(wide));
  const inside = await m.locator(".clone-page button, .clone-page textarea").evaluateAll((els) => els.every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
  check("7. ボタンは画面の中", inside);
  const noteBox = await m.locator(".clone-row[data-note]").first().boundingBox();
  check("7. 決まりの行は、中身の高さ(文の下に空きを作らない)", !!noteBox && noteBox.height < 140, JSON.stringify(noteBox));
  await m.screenshot({ path: `${SP}/cl1261-phone.png`, fullPage: true });

  // 8. AI の鍵では読めない・押せない
  const asAi = (path, init = {}) => fetch(`${B}${path}`, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e", "Content-Type": "application/json" } });
  const aiGet = await asAi("/api/clone");
  const aiRun = await asAi("/api/clone/run", { method: "POST", body: JSON.stringify({ kind: "wants" }) });
  check("8. AI の鍵は 403", aiGet.status === 403 && aiRun.status === 403, `${aiGet.status} ${aiRun.status}`);
  await ctx.close();

  // 9. PC: 左のメニューに「クローン」
  const pc = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/clone`);
  const nav = p.locator(".sidebar a.nav-item[href='/clone']");
  await nav.waitFor({ timeout: 15000 });
  check("9. PC の左のメニューに「秘書」(開いている時は選んだ印)", (await nav.textContent()).includes("秘書") && (await nav.getAttribute("class")).includes("active"));
  await p.locator(".clone-row").first().waitFor({ timeout: 10000 });
  await p.screenshot({ path: `${SP}/cl1261-pc.png`, fullPage: true });
  await pc.close();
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
