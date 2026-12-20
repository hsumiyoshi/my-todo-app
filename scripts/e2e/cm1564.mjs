import http from "node:http";
import { chromium } from "playwright-core";
// #1564: タスクの窓を開いたまま、秘書と話す。人間は「タスクモーダル開きながらでも秘書と会話したい」と書いた。
// 確かめる事:
// - PC(右の列・1280px): 窓の「秘書に聞く」で秘書の窓が開き、書く欄にタスクの番号が入る。タスクの窓は秘書の窓の左に寄り、重ならない。
//   秘書の窓を押してもタスクの窓は閉じない。秘書の窓の Escape は秘書の窓だけを閉じる。書きかけは上書きしない
// - PC(右の窓・1024px): 秘書の窓がタスクの窓の幕の上に出て、タスクの窓は左に寄る
// - スマホの AI 画面: タスクの窓から開いた秘書は、タスクの窓の上に画面いっぱいに出る。閉じるとタスクの窓に戻る
// - スマホのホーム: 秘書から開いたタスクの窓は、秘書の上に出る(前からの形)。閉じると秘書に戻る
// 秘書の鍵は、偽の Claude API(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で確かめる。話しかけはしない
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
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// 偽の Claude API(鍵の確かめだけに答える)
const mock = http.createServer((req, res) => {
  const key = req.headers["x-api-key"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key !== GOOD_KEY) return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid" } }));
  const model = /^\/v1\/models\/([\w.-]+)$/.exec(new URL(req.url, "http://x").pathname);
  if (req.method === "GET" && model)
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: model[1], display_name: model[1], created_at: "2026-11-01T00:00:00Z" }));
  if (req.method === "POST" && new URL(req.url, "http://x").pathname === "/v1/messages/count_tokens")
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const pageJson = (page, url, init) =>
  page.evaluate(
    async ([u, i]) => {
      const r = await fetch(u, i ?? undefined);
      return { status: r.status, ...(await r.json().catch(() => ({}))) };
    },
    [url, init ?? null],
  );
const openTaskIn = (page, id) => page.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), id);
const rectOf = (page, sel) =>
  page.evaluate((sel) => {
    const r = document.querySelector(sel)?.getBoundingClientRect();
    return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width } : null;
  }, sel);
/** sel の真ん中を押した時に当たる物が、inSel の中か */
const hitInside = (page, sel, inSel) =>
  page.evaluate(
    ([sel, inSel]) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      if (!r) return false;
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
      return !!el?.closest(inSel);
    },
    [sel, inSel],
  );
const chatOver = (page) => page.evaluate(() => document.documentElement.dataset.chatOver ?? null);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const made = [];
try {
  // ---- PC(1280px。秘書は右の列) ----
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  const key = await pageJson(p, "/api/chat/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: GOOD_KEY }) });
  check("0. 秘書の鍵を入れる", key.status === 200, JSON.stringify(key).slice(0, 120));
  const mk = async (title) => {
    const r = await pageJson(p, "/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, status: "todo" }) });
    made.push(r.task);
    return r.task;
  };
  const t = await mk("CM1564 秘書と話しながら見るタスク");
  // 秘書の窓は閉じた所から始める(開いたままの印と、前の下書きを消す)
  await p.evaluate(() => {
    try {
      localStorage.setItem("todo:ai-chat", "off");
      localStorage.removeItem("todo:chat-draft");
    } catch {
      // 覚えられない時は、そのまま
    }
  });
  await p.reload();
  await p.locator(".sidebar").waitFor({ timeout: 15_000 });
  await openTaskIn(p, t.id);
  await p.locator(".task-modal .ask-secretary").waitFor({ timeout: 10_000 });
  check("1. 窓の頭に「秘書に聞く」", (await p.locator(".task-modal .ask-secretary").count()) === 1);
  check("1. 押す前は秘書の窓が無い", (await p.locator(".ai-col.ai-chat").count()) === 0);
  await p.locator(".task-modal .ask-secretary").click();
  await p.locator(".ai-col.ai-chat.pane .ai-chat-compose textarea:not([disabled])").waitFor({ timeout: 10_000 });
  await sleep(300);
  const ta = p.locator(".ai-col.ai-chat .ai-chat-compose textarea");
  check("2. 右の列に秘書の窓が開き、タスクの窓も開いたまま", (await p.locator(".task-modal").count()) === 1);
  check("2. タスクの窓の上に出す印(pane)", (await chatOver(p)) === "pane", String(await chatOver(p)));
  check("2. 書く欄にタスクの番号", (await ta.inputValue()) === `#${t.seq} `, JSON.stringify(await ta.inputValue()));
  check("2. 書く欄に移っている", await ta.evaluate((el) => document.activeElement === el));
  const panel = await rectOf(p, ".task-modal");
  const chat = await rectOf(p, ".ai-col.ai-chat");
  check("2. タスクの窓は、秘書の窓の左に寄り、重ならない", !!panel && !!chat && panel.right <= chat.left + 1, JSON.stringify({ panel, chat }));
  // 今日の予定の列がたたまれた後の位置で測る(前は開いた時の位置で測り、タスクの窓が狭くなった)
  check("2. タスクの窓は、秘書の窓の左の空きを使う(狭くしすぎない)", !!panel && !!chat && chat.left - panel.right <= 40, JSON.stringify({ gap: chat && panel ? chat.left - panel.right : null }));
  check("2. 秘書の書く欄を押すと、秘書の窓に当たる(幕に当たらない)", await hitInside(p, ".ai-col.ai-chat .ai-chat-compose textarea", ".ai-chat"));
  await p.screenshot({ path: `${SP}/cm1564-pc.png` });

  // 3. 秘書の窓で書く・押す。タスクの窓は閉じない
  await ta.click();
  await p.keyboard.type("の期限を相談したい");
  check("3. 書ける", (await ta.inputValue()) === `#${t.seq} の期限を相談したい`, JSON.stringify(await ta.inputValue()));
  await p.locator(".ai-col.ai-chat .ai-col-title").click();
  check("3. 秘書の窓を押しても、タスクの窓は閉じない", (await p.locator(".task-modal").count()) === 1);

  // 4. 秘書の窓の Escape は、秘書の窓だけを閉じる
  await ta.focus();
  await p.keyboard.press("Escape");
  await sleep(300);
  check("4. Escape で秘書の窓が閉じる", (await p.locator(".ai-col.ai-chat").count()) === 0);
  check("4. タスクの窓は開いたまま", (await p.locator(".task-modal").count()) === 1);
  check("4. 秘書の窓を閉じると、上に出す印も外れる", (await chatOver(p)) === null, String(await chatOver(p)));

  // 5. もう一度押しても、書きかけは上書きしない
  await p.locator(".task-modal .ask-secretary").click();
  await p.locator(".ai-col.ai-chat .ai-chat-compose textarea").waitFor({ timeout: 10_000 });
  await sleep(200);
  check("5. 書きかけは上書きしない", (await ta.inputValue()) === `#${t.seq} の期限を相談したい`, JSON.stringify(await ta.inputValue()));

  // 6. タスクの窓を閉じると、秘書の窓は右の列に残り、上に出す印は外れる
  await p.locator(".task-modal .modal-close").click();
  await p.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 });
  await p.waitForFunction(() => !document.documentElement.dataset.chatOver, null, { timeout: 3_000 }).catch(() => null);
  check("6. タスクの窓を閉じても、秘書の窓は残る", (await p.locator(".ai-col.ai-chat.pane").count()) === 1);
  check("6. 上に出す印は外れる", (await chatOver(p)) === null);

  // ---- PC(1024px。秘書は右に重ねる窓) ----
  await p.setViewportSize({ width: 1024, height: 800 });
  await p.locator(".ai-col.ai-chat.drawer").waitFor({ timeout: 10_000 });
  await openTaskIn(p, t.id);
  await p.locator(".task-modal").waitFor({ timeout: 10_000 });
  await sleep(400);
  const panel2 = await rectOf(p, ".task-modal");
  const drawer = await rectOf(p, ".ai-col.ai-chat.drawer");
  check("7. 右の窓: 上に出す印(drawer)", (await chatOver(p)) === "drawer", String(await chatOver(p)));
  check("7. 右の窓: タスクの窓は左に寄り、重ならない", !!panel2 && !!drawer && panel2.right <= drawer.left + 1, JSON.stringify({ panel2, drawer }));
  check("7. 右の窓: 秘書の書く欄を押すと、秘書の窓に当たる", await hitInside(p, ".ai-col.ai-chat .ai-chat-compose textarea", ".ai-chat"));
  check("7. 右の窓: 横に動かない", await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await p.screenshot({ path: `${SP}/cm1564-1024.png` });
  await p.locator(".task-modal .modal-close").click();
  await p.evaluate(() => {
    try {
      localStorage.removeItem("todo:chat-draft");
      localStorage.setItem("todo:ai-chat", "off");
    } catch {
      // 覚えられない時は、そのまま
    }
  });
  await ctx.close();

  // ---- スマホ(390×844) ----
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await mctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await mctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  // AI 画面: タスクの窓から開いた秘書は、タスクの窓の上に出る
  await m.goto(`${B}/ai`);
  await m.locator(".ai-cols, .empty").first().waitFor({ timeout: 15_000 });
  await openTaskIn(m, t.id);
  await m.locator(".task-modal .ask-secretary").waitFor({ timeout: 10_000 });
  await m.locator(".task-modal .ask-secretary").tap();
  await m.locator(".ai-col.ai-chat.sheet .ai-chat-compose textarea").waitFor({ timeout: 10_000 });
  await sleep(300);
  check("8. AI 画面: タスクの窓から開いた秘書が出る(画面いっぱい)", (await m.locator(".ai-col.ai-chat.sheet").count()) === 1);
  check("8. AI 画面: 上に出す印(sheet)", (await chatOver(m)) === "sheet", String(await chatOver(m)));
  check("8. AI 画面: 秘書の書く欄を押すと、秘書の窓に当たる(タスクの窓の下に隠れない)", await hitInside(m, ".ai-col.ai-chat.sheet .ai-chat-compose textarea", ".ai-chat"));
  check("8. AI 画面: 書く欄にタスクの番号", (await m.locator(".ai-col.ai-chat.sheet .ai-chat-compose textarea").inputValue()) === `#${t.seq} `);
  check("8. スマホ: 横に動かない", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await m.screenshot({ path: `${SP}/cm1564-phone-ai.png` });
  await m.locator(".ai-col.ai-chat.sheet [aria-label$='の窓を閉じる']").tap();
  await sleep(300);
  check("9. 秘書を閉じると、タスクの窓に戻る", (await m.locator(".ai-col.ai-chat.sheet").count()) === 0 && (await m.locator(".task-modal").count()) === 1);
  check("9. タスクの窓の題名を押すと、タスクの窓に当たる", await hitInside(m, ".task-modal .title-input", ".task-modal"));
  await m.locator(".task-modal .modal-close").tap();
  await m.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 });
  check("9. タスクの窓を閉じた後、AI 画面に秘書の窓を重ねない", (await m.locator(".ai-col.ai-chat.sheet").count()) === 0);

  // ホーム: 秘書から開いたタスクの窓は、秘書の上に出る(前からの形)
  await m.evaluate(() => {
    try {
      localStorage.removeItem("todo:chat-draft");
    } catch {
      // 覚えられない時は、そのまま
    }
  });
  await m.goto(`${B}/`);
  await m.locator(".chat-fab").waitFor({ timeout: 15_000 });
  await m.locator(".chat-fab").tap();
  await m.locator(".ai-col.ai-chat.sheet").waitFor({ timeout: 10_000 });
  check("10. ホーム: 秘書の窓だけの時は、上に出す印が無い", (await chatOver(m)) === null);
  await openTaskIn(m, t.id);
  await m.locator(".task-modal .title-input").waitFor({ timeout: 10_000 });
  await sleep(300);
  check("10. ホーム: 秘書から開いたタスクの窓は、秘書の上", await hitInside(m, ".task-modal .title-input", ".task-modal"));
  check("10. ホーム: 上に出す印は付けない", (await chatOver(m)) === null, String(await chatOver(m)));
  await m.locator(".task-modal .modal-close").tap();
  await m.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 });
  check("10. ホーム: タスクの窓を閉じると、秘書に戻る", (await m.locator(".ai-col.ai-chat.sheet").count()) === 1);
  await mctx.close();
} finally {
  const ctx = await browser.newContext();
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  for (const t of made) if (t?.id) await ctx.request.delete(`${B}/api/tasks/${t.id}`);
  await ctx.request.delete(`${B}/api/chat/key`).catch(() => null);
  await browser.close();
  mock.close();
}
check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 300));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
