import { chromium } from "playwright-core";
// #1597: ホライズンの上の方が長くて、毎回スクロールする。人間は見本から案A(上の欄を1行にたたむ)を選んだ(質問691)。
// 前は(390×844・作り物のデータ)、今週の目標のカードが 495px・AIのおすすめが 270px・日付の点検が 88px あり、
// 今日やるは見出しだけ、タスクの一覧は2画面ほど下(1670px)だった。
// 確かめる事:
// #1781 で、今日やるを一番上に移し、日付の点検を1行の欄にし、AIのおすすめと日付の点検を PC でも1行にした。
// - スマホ: 目標・AIのおすすめ・日付の点検は1行。今日やるが一番上で、最初の画面に丸ごと見える
// - 押すと開き、「1行にする」で戻る。開け閉めは端末に覚える(読み直しても同じ)。日付で絞っている間は、点検の欄を開いておく
// - PC: 目標はいつも開く(「1行にする」を出さない)。AIのおすすめと日付の点検は1行
// - AI 画面の目標のカードは、前からの鍵で開け閉めする(ホライズンの鍵に引きずられない)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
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
const made = [];
const mk = async (title, extra = {}) => {
  const t = (await human("POST", "/api/tasks", { title, status: "todo", ...extra })).json?.task;
  if (t) made.push(t);
  return t;
};
const boxOf = (page, sel) =>
  page.evaluate((sel) => {
    const r = document.querySelector(sel)?.getBoundingClientRect();
    return r ? { top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY), height: Math.round(r.height) } : null;
  }, sel);
const textOf = async (page, sel) => ((await page.locator(sel).first().textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
const count = (page, sel) => page.locator(sel).count();

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // ---- 準備: 前に測った時と同じ形の台帳(今日の用事・今日やる・計画2つ・ピン・目標・AI の質問・おすすめ) ----
  for (const t of ["HF1597 資料を読む", "HF1597 返事を書く", "HF1597 請求書を確かめる", "HF1597 買い物リストを作る"]) await mk(t, { scheduledDate: day });
  for (const t of ["HF1597 発表の下書きを直す", "HF1597 写真を整理する", "HF1597 表を更新する"]) {
    const x = await mk(t, { scheduledDate: day });
    await human("PATCH", `/api/tasks/${x.id}`, { today: true });
  }
  for (const t of ["【HF資料】目次を決める", "【HF資料】図を描く", "【HF片付け】棚を空ける", "【HF片付け】要らない物を出す"]) await mk(t);
  const pin = await mk("HF1597 ピン留めした作業");
  await human("PATCH", `/api/tasks/${pin.id}`, { pinned: true });
  const today = (await human("GET", "/api/today")).json;
  for (const th of today?.themes ?? []) await human("PUT", "/api/three/goals", { kind: "year", period: day.slice(0, 4), category: th.id, text: `HF1597 ${th.name}の目標` });
  // 今週に当たる節目(#1776)。案を AI が書き、人間が決めた後の形にする
  const step = (t) => `#${made.find((x) => x.title === t).seq}`;
  const miles = await mcp("claude-code:app-dev", "set_plan_milestones", {
    plan: "HF資料",
    milestones: [
      { text: "HF1597 目次が決まり、書き始められる", due: day, steps: [step("【HF資料】目次を決める")] },
      { text: "HF1597 図が入っている", due: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10), steps: [step("【HF資料】図を描く")] },
    ],
  });
  const agreed = await human("POST", "/api/milestones", { draft: { plan: "label:HF資料", ok: true } });
  const q = await mk("HF1597 AI に頼んだ下調べ", { assigneeType: "ai", assigneeId: "claude-code:app-dev" });
  const asked = await mcp("claude-code:app-dev", "ask_human", { purpose: "画面の流れを試すため", task_id: q.id, question: "HF1597 どちらで進めますか", options: ["A", "B"] });
  const sug = await mcp("claude-code:app-dev", "add_suggestions", {
    items: [
      { kind: "new", title: "HF1597 週末の予定を決める", reason: "来週の予定がまだ空いています" },
      { kind: "new", title: "HF1597 古いメモを片付ける", reason: "1か月さわっていないメモが増えています" },
    ],
  });
  check("0. 台帳の準備(目標・AI の質問・おすすめ)", (today?.themes?.length ?? 0) >= 2 && !!asked?.question && !sug.error && !miles.error && agreed.status === 200, JSON.stringify({ themes: today?.themes?.length, asked: !!asked?.question, sug: sug.error ?? "ok" }));
  // ---- スマホ(iPhone の縦向き) ----
  const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await pctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await pctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  const home = async () => {
    await m.goto(`${B}/`);
    await m.locator(".horizon-group").first().waitFor({ timeout: 20_000 });
    await m.locator(".goals-card").waitFor({ timeout: 10_000 });
    await m.locator(".suggest-panel").waitFor({ timeout: 10_000 });
    await sleep(500);
  };
  await home();
  const tabbar = await boxOf(m, ".tabbar");
  const fold = tabbar?.top ?? 792;
  // 1. 初めて開いた時(覚えていない時)は、3つともたたむ
  const goals = await boxOf(m, ".goals-card.home-folded");
  const goalsText = await textOf(m, ".goals-card.home-folded .three-yesterday");
  check("1. 目標は1行のカード(高さ 64px 以下)", !!goals && goals.height <= 64, JSON.stringify(goals));
  // 計画の数は、画面と同じ口(/api/plans)で数える(種の台帳にも計画がある)
  const planN = (await human("GET", "/api/plans")).json?.plans?.length ?? -1;
  check("1. 1行に今週の節目", goalsText.startsWith("今週: HF1597 目次が決まり"), goalsText.slice(0, 40));
  const plansLabel = await textOf(m, ".goals-card.home-folded .home-fold-plans");
  const plansFits = await m.evaluate(() => {
    const card = document.querySelector(".goals-card.home-folded")?.getBoundingClientRect();
    const lab = document.querySelector(".goals-card.home-folded .home-fold-plans")?.getBoundingClientRect();
    return !!card && !!lab && lab.width > 0 && lab.right <= card.right && lab.left >= card.left;
  });
  check("1. 走っている計画の数は別の札で、目標が長くても切れずに見える", planN >= 2 && plansLabel === `計画 ${planN}件` && plansFits, JSON.stringify({ planN, plansLabel, plansFits }));
  check("1. 目標の文は1行に収まる(はみ出す分は …)", await m.locator(".goals-card.home-folded .three-yesterday").evaluate((el) => getComputedStyle(el).whiteSpace === "nowrap" && el.getBoundingClientRect().height <= 24));
  check("1. 目標の大きいカード(テーマの行)は出さない", (await count(m, ".goals-card.strong")) === 0 && (await count(m, ".three-goals-row")) === 0);
  const sugBox = await boxOf(m, ".suggest-panel.folded");
  check("1. AIのおすすめは1行(高さ 56px 以下)で、数が出る", !!sugBox && sugBox.height <= 56 && (await textOf(m, ".suggest-panel.folded")).includes("AIのおすすめ2"), JSON.stringify({ sugBox, t: await textOf(m, ".suggest-panel.folded") }));
  check("1. おすすめの札は出さない", (await count(m, ".suggest-panel .suggest-section, .suggest-panel .suggest-card")) === 0);
  const line = m.locator(".date-check.folded");
  const lineBox = await boxOf(m, ".date-check.folded");
  check("1. 日付の点検も1行(高さ 56px 以下)で、中の札は出さない", (await line.count()) === 1 && !!lineBox && lineBox.height <= 56 && (await count(m, ".date-check-item")) === 0, JSON.stringify(lineBox));
  check("1. 要対応・停滞の欄は出さない", (await count(m, ".attention-strip, .radar, .stall-card")) === 0);
  const chipN = Number((await line.locator(".nav-count").textContent()) ?? -1);
  check("1. 数は、日付の抜けのあるタスクの数", chipN > 0, String(chipN));
  const todayDo = await boxOf(m, ".today-group");
  // #1781 で、決めた物の下に候補が入った。決めた3件と、候補の1件目までは、送らずに見える
  const lastMine = await m.locator(".today-group-rows .today-row").last().evaluate((el) => el.getBoundingClientRect().bottom);
  const firstCand = await boxOf(m, ".cands .cand");
  // 候補は、朝4時から20時までだけ出る
  const candTime = await m.evaluate(() => new Date().getHours() >= 4 && new Date().getHours() < 20);
  check("1. 決めた3件と、候補の1件目が、最初の画面に見える(下のタブより上)", (await count(m, ".today-group-rows .today-row")) === 3 && lastMine <= fold && (!candTime || (!!firstCand && firstCand.bottom <= fold)), JSON.stringify({ lastMine, firstCand, fold }));
  check("1. 今日やるは、目標・AIのおすすめ・日付の点検より上", !!todayDo && [goals, sugBox, lineBox].every((b) => !!b && b.top >= todayDo.bottom - 1), JSON.stringify([goals?.top, sugBox?.top, lineBox?.top]));
  const firstRow = await boxOf(m, ".horizon-group .row");
  check("1. タスクの一覧の始まりが、前(1670px)より 400px 以上上がる(候補の3件を足しても)", !!firstRow && firstRow.top <= 1270, JSON.stringify(firstRow));
  const scrollX = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("1. 横に動かない", scrollX <= 0, String(scrollX));
  await m.screenshot({ path: `${SP}/hf1597-phone.png` });

  // 2. 目標: 開く → 大きいカードと「1行にする」。覚える
  await m.locator(".goals-card.home-folded .three-fold").tap();
  await m.locator(".goals-card.strong").waitFor({ timeout: 5000 });
  check("2. 「開く」で大きいカード(見出し・計画・今年の目標)が出る", (await count(m, ".goals-card.strong .goals-head")) === 1 && (await count(m, ".goals-card.strong .mile-plan")) >= 1 && (await count(m, ".goals-card.strong .three-goals-row")) >= 2);
  check("2. 開いたカードに「1行にする」", (await textOf(m, ".goals-card.strong .home-fold-btn")) === "1行にする");
  await home();
  check("2. 読み直しても、開いたまま", (await count(m, ".goals-card.strong")) === 1 && (await count(m, ".goals-card.home-folded")) === 0);
  await m.locator(".goals-card.strong .home-fold-btn").tap();
  await m.locator(".goals-card.home-folded").waitFor({ timeout: 5000 });
  await home();
  check("2. 「1行にする」の後は、読み直してもたたんだまま", (await count(m, ".goals-card.home-folded")) === 1);

  // 3. AIのおすすめ: 見る → 札が出る。1行に戻す
  await m.locator(".suggest-panel.folded .suggest-panel-fold").tap();
  await m.locator(".suggest-panel:not(.folded) .suggest-panel-unfold").waitFor({ timeout: 5000 });
  check("3. 「見る」で、おすすめの札が出る", (await m.locator(".suggest-panel").textContent())?.includes("HF1597 週末の予定を決める") === true);
  check("3. 開いた欄の「1行にする」は、3件から先をたたむ「たたむ」と別の文", (await textOf(m, ".suggest-panel .suggest-panel-unfold")) === "1行にする");
  await m.locator(".suggest-panel .suggest-panel-unfold").tap();
  await m.locator(".suggest-panel.folded").waitFor({ timeout: 5000 });
  check("3. 「1行にする」で1行に戻る", (await count(m, ".suggest-panel.folded")) === 1);

  // 4. 日付の点検: 数を押す → 欄が開く。絞っている間は開いたまま。1行に戻す
  await line.tap();
  await m.locator(".date-check:not(.folded)").waitFor({ timeout: 5000 });
  check("4. 1行を押すと、日付の点検の欄が開く", (await count(m, ".date-check .date-check-item")) >= 1 && (await line.count()) === 0);
  await m.locator(".date-check .date-check-item").first().tap();
  await sleep(300);
  check("4. 絞っている間は「1行にする」を出さない(「すべて表示」で戻る)", (await count(m, ".date-check .date-check-fold")) === 0 && (await count(m, ".date-check .date-check-clear")) === 1);
  await m.locator(".date-check .date-check-clear").tap();
  await sleep(300);
  await m.locator(".date-check .date-check-fold").tap();
  await sleep(300);
  check("4. 「1行にする」で、1行に戻る", (await count(m, ".date-check-item")) === 0 && (await line.count()) === 1);

  // 5. AI 画面の目標のカードは、前からの鍵で開け閉めする(ホライズンで開いても、AI 画面はたたんだまま)
  await m.locator(".goals-card.home-folded .three-fold").tap();
  await m.locator(".goals-card.strong").waitFor({ timeout: 5000 });
  await m.goto(`${B}/ai`);
  await m.locator(".ai-page .goals-card").waitFor({ timeout: 15_000 });
  check("5. AI 画面の目標は、前のとおりたたんだ形", (await count(m, ".ai-page .goals-card.folded")) === 1 && (await count(m, ".ai-page .goals-card .home-fold-btn")) === 0);
  await pctx.close();

  // ---- PC: 目標は開いたまま。おすすめと日付の点検は1行 ----
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  await p.locator(".goals-card.strong").waitFor({ timeout: 20_000 });
  await p.locator(".suggest-panel").waitFor({ timeout: 10_000 });
  await sleep(400);
  check("6. PC: 目標のカードは開いたまま。「1行にする」を出さない", (await count(p, ".goals-card.home-folded")) === 0 && (await count(p, ".home-fold-btn")) === 0);
  check("6. PC: AIのおすすめは1行で、数だけ出す", (await textOf(p, ".suggest-panel.folded")).includes("AIのおすすめ2") && (await count(p, ".suggest-panel .suggest-card")) === 0);
  check("6. PC: 日付の点検も1行で、数だけ出す", (await count(p, ".date-check.folded")) === 1 && (await count(p, ".date-check-item")) === 0);
  await p.locator(".suggest-panel.folded .suggest-panel-fold").click();
  await p.locator(".date-check.folded").click();
  check("6. PC: 押すと、その場で開く", (await p.locator(".suggest-panel").textContent())?.includes("HF1597 週末の予定を決める") === true && (await count(p, ".date-check .date-check-item")) >= 1);
  await p.reload();
  await p.locator(".suggest-panel").waitFor({ timeout: 20_000 });
  await sleep(400);
  check("6. PC: 開いた事を覚える", (await count(p, ".suggest-panel.folded")) === 0 && (await count(p, ".date-check.folded")) === 0);
  await ctx.close();

  check("画面のエラーが無い", errors.length === 0, errors.join(" | "));
} finally {
  const ctx = await browser.newContext();
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  for (const t of made) if (t?.id) await ctx.request.delete(`${B}/api/tasks/${t.id}`);
  await browser.close();
}
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
