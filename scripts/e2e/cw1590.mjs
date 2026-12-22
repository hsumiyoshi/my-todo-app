import http from "node:http";
import { chromium } from "playwright-core";
// #1590: スマホの AI 画面で、秘書の窓が狭くて読みにくい。人間は「スマホで AI の画面を開いて秘書を開くと、狭くて読みにくい」と書いた。
// 上に今日やる・今日・AI の札・目標・AI のタブ・秘書の見出しが並び、話の欄は返事が1つ見える程度だった。
// 確かめる事(iPhone の縦向きの大きさ 390×844):
// - 秘書のタブでは、上の欄(今日やる・今日・AI の札・目標)をしまい、話の欄が返事を2つ以上出せる高さになる
// - AI のタブと急ぎの知らせは残る。書く欄と送るボタンは、下のタブより上に見える
// - 見出しの「上を出す」で上の欄が戻り、「広げる」でまたしまう。選んだ形は端末に覚える
// - 形を変えても、最後の返事が下に隠れない
// - ほかの AI のタブでは、上の欄を前のとおり出す。PC と、ほかの画面で開く秘書の窓は前のまま
// 秘書の返事は、偽の Claude API(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で作る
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
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// 秘書の返事(ふだんの返事と同じくらいの長さ。箇条書きと2つの段落。中身は作り物)
const REPLY = [
  "札を2枚出しました。押すとタスクになります。\n\n",
  "- 10:00 資料を読む(目安は30分)\n- 15:00 返事を書く(資料を読んだ後に)\n\n",
  "写真は付いていませんでした。要るなら、もう一度送ってください。どちらも今日の予定に入れてあります。",
];
let turn = 0;
async function sse(res, parts) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  turn++;
  ev("message_start", {
    message: {
      id: `msg_cw${turn}`,
      type: "message",
      role: "assistant",
      model: "claude-opus-5-6",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  });
  ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  for (const p of parts) ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: p } });
  ev("content_block_stop", { index: 0 });
  ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 30 } });
  ev("message_stop", {});
  res.end();
}
const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  for await (const _ of req) void _;
  const key = req.headers["x-api-key"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key !== GOOD_KEY) return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid" } }));
  const model = /^\/v1\/models\/([\w.-]+)$/.exec(u.pathname);
  if (req.method === "GET" && model)
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: model[1], display_name: model[1], created_at: "2026-11-01T00:00:00Z" }));
  if (req.method === "POST" && u.pathname === "/v1/messages/count_tokens")
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
  if (req.method === "POST" && u.pathname === "/v1/messages") return sse(res, REPLY);
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const pageJson = (page, url, init) =>
  page.evaluate(
    async ([u, i]) => {
      const r = await fetch(u, i ?? undefined);
      const text = await r.text();
      try {
        return { status: r.status, ...JSON.parse(text) };
      } catch {
        return { status: r.status };
      }
    },
    [url, init ?? null],
  );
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
/** 見えているか(しまった物は display: none で、箱が無い) */
const shownOf = (page, sel) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }, sel);
const boxOf = (page, sel) =>
  page.evaluate((sel) => {
    const r = document.querySelector(sel)?.getBoundingClientRect();
    return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), width: Math.round(r.width) } : null;
  }, sel);
/** 話の欄の中に、上から下まで丸ごと見えている秘書の返事の数と、欄が下まで送ってあるか */
const logView = (page) =>
  page.evaluate(() => {
    const log = document.querySelector("section.ai-chat.phone .ai-chat-log");
    if (!log) return null;
    const lr = log.getBoundingClientRect();
    const replies = [...log.querySelectorAll(".ai-chat-msg.ai")].filter((m) => {
      const r = m.getBoundingClientRect();
      return r.top >= lr.top - 1 && r.bottom <= lr.bottom + 1;
    }).length;
    return { height: Math.round(lr.height), replies, atBottom: log.scrollHeight - log.scrollTop - log.clientHeight < 2 };
  });
const TOP_CARDS = {
  今日やる: ".content-inner > .today-banner",
  今日: ".content-inner > .today-strip-row",
  "AI の札": ".ai-page > .page-header",
  目標: ".ai-page > .goals-card",
};
/** しまう欄の高さの合計(上下の余白を含む)。話の欄は、この分だけ伸びるはず */
const cardsHeight = (page) =>
  page.evaluate((sels) => {
    let sum = 0;
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const cs = getComputedStyle(el);
      sum += el.getBoundingClientRect().height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom);
    }
    return Math.round(sum);
  }, Object.values(TOP_CARDS));
const cardsShown = async (page) => {
  const out = {};
  for (const [name, sel] of Object.entries(TOP_CARDS)) out[name] = await shownOf(page, sel);
  return out;
};
const wideBtn = (page) => page.locator("section.ai-chat.phone .ai-chat-wide-btn");

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const made = [];
try {
  // ---- 準備: 鍵を入れ、秘書と3回話しておく(PC の窓から) ----
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  const key = await pageJson(p, "/api/chat/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: GOOD_KEY }) });
  check("0. 秘書の鍵を入れる", key.status === 200, JSON.stringify(key).slice(0, 120));
  for (const said of ["CW1590 今日の予定を出して", "CW1590 写真も付けて", "CW1590 どちらが先"]) {
    const r = await pageJson(p, "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: said }) });
    if (r.status !== 200) check(`0. 秘書と話す(${said})`, false, JSON.stringify(r).slice(0, 160));
  }
  const st = await pageJson(p, "/api/chat");
  const aiCount = (st.conversation?.items ?? []).filter((it) => it.kind === "ai").length;
  check("0. 秘書の返事が3つある", aiCount >= 3, String(aiCount));
  // 今日の1行と今日やるの1行を出すため、今日の予定のタスクを1つ置く
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const t = await pageJson(p, "/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "CW1590 今日の予定", status: "todo", scheduledDate: today }) });
  made.push(t.task);
  // PC: 右の列の秘書には、広げるボタンを出さない(前のまま)
  await p.evaluate(() => localStorage.setItem("todo:ai-chat", "on"));
  await p.reload();
  await p.locator(".ai-col.ai-chat.pane .ai-chat-head").waitFor({ timeout: 15_000 });
  check("1. PC: 右の列の秘書には「広げる」が無い", (await p.locator(".ai-col.ai-chat .ai-chat-wide-btn").count()) === 0);
  check("1. PC: 右の列の秘書は広げない", (await p.locator(".ai-col.ai-chat.wide").count()) === 0);
  await ctx.close();

  // ---- スマホ(iPhone の縦向き) ----
  const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await pctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await pctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  // 前の形(上の欄を出したまま)で測る
  await m.goto(`${B}/ai`);
  await m.evaluate(() => {
    localStorage.setItem("todo:ai-tab", "#chat");
    localStorage.setItem("todo:chat-wide", "0");
  });
  await m.reload();
  const chat = m.locator("section.ai-chat.phone");
  await chat.locator(".ai-chat-msg.ai").first().waitFor({ timeout: 15_000 });
  await sleep(400);
  const before = await logView(m);
  const beforeCards = await cardsShown(m);
  const hidden = await cardsHeight(m);
  check("2. 前の形: 上の欄が出ている", Object.values(beforeCards).every(Boolean), JSON.stringify(beforeCards));
  check("2. 前の形: 見出しに「広げる」", (await wideBtn(m).textContent())?.trim() === "広げる");
  await m.screenshot({ path: `${SP}/cw1590-before.png` });

  // 3. 覚えていない時(初めて): 広げた形で開く
  await m.evaluate(() => localStorage.removeItem("todo:chat-wide"));
  await m.reload();
  await chat.locator(".ai-chat-msg.ai").first().waitFor({ timeout: 15_000 });
  await sleep(400);
  const wideCards = await cardsShown(m);
  check("3. 広げた形: 上の欄(今日やる・今日・AI の札・目標)をしまう", Object.values(wideCards).every((v) => v === false), JSON.stringify(wideCards));
  check("3. 広げた形: AI のタブは残る", await shownOf(m, ".ai-tabs"));
  check("3. 広げた形: 見出しに「上を出す」", (await wideBtn(m).textContent())?.trim() === "上を出す");
  const after = await logView(m);
  check(
    "3. 話の欄が、しまった上の欄の分だけ高くなる(150px 以上)",
    !!before && !!after && hidden >= 150 && after.height - before.height >= hidden - 8,
    JSON.stringify({ before: before?.height, after: after?.height, hidden }),
  );
  check("3. 秘書の返事が2つ以上、丸ごと見える(前の形は1つ以下)", !!after && after.replies >= 2 && !!before && before.replies <= 1, JSON.stringify({ before: before?.replies, after: after?.replies }));
  check("3. 最後の返事まで下へ送ってある", !!after?.atBottom);
  const compose = await boxOf(m, "section.ai-chat.phone .ai-chat-compose");
  const tabbar = await boxOf(m, ".tabbar");
  check("3. 書く欄は、下のタブより上に見える", !!compose && !!tabbar && compose.bottom <= tabbar.top + 1 && compose.top > 0, JSON.stringify({ compose, tabbar }));
  const sendBox = await chat.locator(".ai-chat-send .btn.primary").boundingBox();
  check("3. 送るボタンは画面の中", !!sendBox && sendBox.y > 0 && sendBox.y + sendBox.height <= (tabbar?.top ?? 844), JSON.stringify(sendBox));
  const head = await boxOf(m, "section.ai-chat.phone .ai-chat-head");
  check("3. 見出しのボタンは1行に収まる", !!head && head.height <= 56, JSON.stringify(head));
  const scrollX = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("3. 横に動かない", scrollX <= 0, String(scrollX));
  await m.screenshot({ path: `${SP}/cw1590-wide.png` });
  await m.setViewportSize({ width: 375, height: 667 });
  await sleep(400);
  const head375 = await boxOf(m, "section.ai-chat.phone .ai-chat-head");
  check("3. 幅 375px でも、見出しのボタンは1行に収まる", !!head375 && head375.height <= 56, JSON.stringify(head375));
  const scroll375 = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("3. 幅 375px でも、横に動かない", scroll375 <= 0, String(scroll375));
  const view375 = await logView(m);
  check("3. 幅 375px・高さ 667px でも、返事が1つ以上丸ごと見える", !!view375 && view375.replies >= 1, JSON.stringify(view375));
  await m.setViewportSize({ width: 390, height: 844 });
  await sleep(400);

  // 4. 「上を出す」: 上の欄が戻り、最後の返事は下に隠れない
  await wideBtn(m).tap();
  await sleep(500);
  const backCards = await cardsShown(m);
  check("4. 「上を出す」で上の欄が戻る", Object.values(backCards).every(Boolean), JSON.stringify(backCards));
  check("4. 見出しは「広げる」になる", (await wideBtn(m).textContent())?.trim() === "広げる");
  const back = await logView(m);
  check("4. 話の欄は前の高さに戻る", !!back && !!before && Math.abs(back.height - before.height) <= 4, JSON.stringify({ back, before }));
  check("4. 縮めても、最後の返事まで下へ送ってある", !!back?.atBottom);
  await m.reload();
  await chat.locator(".ai-chat-msg.ai").first().waitFor({ timeout: 15_000 });
  await sleep(300);
  check("4. 読み直しても、上を出した形を覚えている", (await wideBtn(m).textContent())?.trim() === "広げる" && (await shownOf(m, TOP_CARDS["目標"])) === true);

  // 5. 「広げる」: またしまい、覚える
  await wideBtn(m).tap();
  await sleep(500);
  check("5. 「広げる」で上の欄をしまう", Object.values(await cardsShown(m)).every((v) => v === false));
  check("5. 広げても、最後の返事まで下へ送ってある", !!(await logView(m))?.atBottom);
  await m.reload();
  await chat.locator(".ai-chat-msg.ai").first().waitFor({ timeout: 15_000 });
  await sleep(300);
  check("5. 読み直しても、広げた形を覚えている", (await wideBtn(m).textContent())?.trim() === "上を出す" && (await shownOf(m, TOP_CARDS["目標"])) === false);

  // 6. ほかの AI のタブ: 上の欄は前のとおり出す。秘書のタブに戻ると、また広げる
  const tabs = m.locator(".ai-tabs [role=tab]");
  const n = await tabs.count();
  check("6. ほかの AI のタブがある", n >= 2, String(n));
  await tabs.nth(1).tap();
  await m.locator("section.ai-col:not(.ai-chat)").first().waitFor({ timeout: 8000 });
  await sleep(300);
  const otherCards = await cardsShown(m);
  check("6. ほかの AI のタブでは、上の欄を出す", Object.values(otherCards).every(Boolean), JSON.stringify(otherCards));
  check("6. ほかの AI のタブでは、秘書の窓を出さない(前のまま)", (await m.locator("section.ai-chat").count()) === 0);
  await tabs.first().tap();
  await chat.locator(".ai-chat-msg.ai").first().waitFor({ timeout: 8000 });
  await sleep(300);
  check("6. 秘書のタブに戻ると、また広げる", Object.values(await cardsShown(m)).every((v) => v === false));

  // 7. 急ぎの知らせは、広げてもしまわない
  const alert = await mcp("claude-code:app-dev", "alert_human", { task_id: made[0].id, text: "CW1590 急ぎの知らせ" });
  check("7. 急ぎの知らせを出す", alert.alert?.id > 0, JSON.stringify(alert).slice(0, 160));
  await m.reload();
  await chat.locator(".ai-chat-msg.ai").first().waitFor({ timeout: 15_000 });
  await m.locator(".alert-band").waitFor({ timeout: 8000 });
  await sleep(300);
  check("7. 広げた形でも、急ぎの知らせは出る", await shownOf(m, ".alert-band"));
  const band = await boxOf(m, ".alert-band");
  const chatTop = await boxOf(m, "section.ai-chat.phone");
  check("7. 急ぎの知らせは、秘書の窓の上にあり重ならない", !!band && !!chatTop && band.bottom <= chatTop.top + 1, JSON.stringify({ band, chatTop }));
  const compose2 = await boxOf(m, "section.ai-chat.phone .ai-chat-compose");
  const tabbar2 = await boxOf(m, ".tabbar");
  check("7. 急ぎの知らせがあっても、書く欄は下のタブより上", !!compose2 && !!tabbar2 && compose2.bottom <= tabbar2.top + 1, JSON.stringify({ compose2, tabbar2 }));
  await m.screenshot({ path: `${SP}/cw1590-alert.png` });
  if (alert.alert?.id) await m.evaluate((id) => fetch(`/api/urgent/${id}/seen`, { method: "POST" }), alert.alert.id);
  await m.reload();

  // 8. ほかの画面で開く秘書の窓(画面いっぱい)は、前のまま。広げるボタンを出さない
  await m.goto(`${B}/`);
  const fab = m.locator(".chat-fab");
  await fab.waitFor({ timeout: 8000 });
  await fab.tap();
  const sheet = m.locator("section.ai-chat.sheet");
  await sheet.waitFor({ timeout: 8000 });
  check("8. ほかの画面の秘書の窓には「広げる」が無い", (await sheet.locator(".ai-chat-wide-btn").count()) === 0);
  check("8. ほかの画面では、上の欄をしまわない", (await shownOf(m, ".content-inner > .today-banner")) !== false);
  await pctx.close();

  check("画面のエラーが無い", errors.length === 0, errors.join(" | "));
} finally {
  const ctx = await browser.newContext();
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  for (const t of made) if (t?.id) await ctx.request.delete(`${B}/api/tasks/${t.id}`);
  await ctx.request.delete(`${B}/api/chat/key`).catch(() => null);
  await browser.close();
  mock.close();
}
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
