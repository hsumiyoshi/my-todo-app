import { chromium } from "playwright-core";
// #1788: 報告を送るボタンに、選ぶ物の中身を文で出す。前は「勧めのとおり送る: 1ア」とだけ出て、何を送るのか分からなかった。
// 確かめる事: 決める事が1つならボタンの中に文が出る・長い文も切れない・2つ以上なら「1. 問い → 選ぶ物」がボタンの上に出る・
// 下の欄が大きくなりすぎない・開いた欄では、選んでも高さが変わらない・待つ間と返した後の知らせも文で出る・記号だけの所が無い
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
const AI = "claude-code:haruki";
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b, ai) => {
  const r = await fetch(B + p, {
    method: m,
    headers: ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": AI } : { Cookie: COOKIE, "content-type": "application/json" },
    body: b ? JSON.stringify(b) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const BODY = Array.from({ length: 24 }, (_, i) => `${i + 1}つ目の段落です。案内のページの直した所が続きます。`).join("\n\n");
const REPORT = `## 何の話か\n春の催しの案内のページを直しました。\n\n${BODY}\n\n## あなたの分\n決める事があります。`;
const LONG = "字の大きさだけを先に直し、写真の入れ替えと申し込みの欄の並べ替えは、次の週にまとめて直してから知らせる形で進める";
const d = (ask, options) => ({ ask, options, recommended: options[0], recommended_reason: "早く知らせられるため" });
const ONE = d("案内のページを、いつ出すか", ["直してから出す", "今のまま出す"]);
const MANY = [ONE, d("申し込みの締め切りを、どうするか", ["1週間のばす", "変えない"]), d("表紙の写真を替えるか", ["会場の写真に替える", "今のまま"]), d("知らせを、だれに送るか", ["前に来た人だけ", "全員", LONG])];
async function reported(title, decisions) {
  const t = (await req("POST", "/api/tasks", { title, description: "春の催しを知らせるページです。", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, true);
  const r = await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: REPORT, decisions, purpose: "春の催しに、前より多くの人に来てもらうため" }, true);
  if (r.status !== 200) throw new Error(JSON.stringify(r));
  return t;
}
const T1 = await reported("案内のページを直す", [ONE]);
const T2 = await reported("案内のページの出し方を決める", MANY.slice(0, 2));
const T3 = await reported("案内のページの長い選択肢", [d("進め方を、どうするか", [LONG, "全部を直してから知らせる"])]);
const T4 = await reported("案内のページの4つを決める", MANY);
const words = (s) => s.replace(/\s+/g, " ").trim();
/** 「1ア」のような、記号だけの返事が画面に出ていないか */
const MARK = /\d[アイウエ](\s|$|」)/;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const enter = async (vp, extra) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/todo`);
  await p.waitForTimeout(700);
  return { ctx, p };
};
const show = async (p, t) => {
  if (await p.locator(".modal-overlay").count()) {
    await p.locator(".task-modal .modal-close").click();
    await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 });
  }
  await p.evaluate((detail) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail })), { id: t.id });
  await p.locator(".task-modal .title-input").waitFor({ timeout: 10_000 });
};
/** 文が枠からはみ出していない・切れていない(横にも縦にも) */
const whole = (loc) => loc.evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
/** 重なっている押す所が無い */
const apart = (dock) =>
  dock.evaluate((el) => {
    const r = [...el.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
    return r.every((a, i) => r.every((b, k) => i >= k || a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5));
  });
try {
  for (const width of [390, 320]) {
    const { ctx, p } = await enter({ width, height: 844 }, { isMobile: true, hasTouch: true });
    const dock = p.locator(".ask-sheet-dock .reply-dock");
    const send = dock.locator(".decisions-send");
    const raise = async (t) => {
      await show(p, t);
      await p.locator(".ask-bar-open").tap();
      await p.waitForTimeout(1600);
    };
    const tall = async () => (await dock.boundingBox()).height;

    await raise(T1);
    check(`${width}px 1つ: ボタンの中に、選ぶ物の文が出る`, words(await send.innerText()) === "勧めのとおり送る: 直してから出す", await send.innerText());
    check(`${width}px 1つ: 並びは出さない`, (await dock.locator(".decisions-sum").count()) === 0);
    check(`${width}px 1つ: 欄は2行分より大きくしない`, (await tall()) <= 84, String(await tall()));
    await p.locator(".ask-sheet-body").evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
    await p.waitForTimeout(200);
    check(`${width}px 1つ: 報告の途中を読んでいても見える`, await send.evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight));
    if (width === 390) await p.screenshot({ path: `${SP}/sw1788-one.png` });

    await raise(T3);
    check(`${width}px 長い文: 切らずに全部出る`, words(await send.innerText()) === `勧めのとおり送る: ${LONG}` && (await whole(dock.locator(".send-pick"))) && (await whole(send)), await send.innerText());
    check(`${width}px 長い文: 画面の4分の1に収まる`, (await tall()) <= 211, String(await tall()));
    if (width === 390) await p.screenshot({ path: `${SP}/sw1788-long.png` });
    // 待つ間の1行が2行以上になっても、欄の高さは変わらない
    const before = await tall();
    await send.tap();
    await dock.locator(".decisions.held").waitFor({ timeout: 2_000 });
    check(`${width}px 長い文: 待つ間も、何を返すかが読める`, words(await dock.locator(".decisions-held-text").innerText()) === `返します: ${LONG}` && (await whole(dock.locator(".decisions-held-text"))), await dock.innerText());
    check(`${width}px 長い文: 待つ間も、欄の高さが変わらない`, Math.abs((await tall()) - before) <= 1, `${before} → ${await tall()}`);
    await dock.getByRole("button", { name: "取り消す" }).tap();

    for (const [t, list, name] of [
      [T2, MANY.slice(0, 2), "two"],
      [T4, MANY, "four"],
    ]) {
      await raise(t);
      const rows = (await dock.locator(".decisions-sum li").allInnerTexts()).map(words);
      check(`${width}px ${list.length}つ: ボタンの上に、問いと選ぶ物が1つずつ出る`, JSON.stringify(rows) === JSON.stringify(list.map((x, i) => `${i + 1}. ${x.ask} → ${x.options[0]}`)), JSON.stringify(rows));
      check(`${width}px ${list.length}つ: 送って読まなくても、全部見える`, await whole(dock.locator(".decisions-sum")));
      check(`${width}px ${list.length}つ: 押す所が重ならず、高さ44px 以上`, (await apart(dock)) && (await dock.locator("button").evaluateAll((els) => els.every((el) => el.getBoundingClientRect().height >= 43.5))));
      check(`${width}px ${list.length}つ: 欄は画面の3分の1まで`, (await tall()) <= 844 / 3, String(await tall()));
      check(`${width}px ${list.length}つ: 横に動かない`, (await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
      if (width === 390) await p.screenshot({ path: `${SP}/sw1788-${name}.png` });
    }

    // 開いた欄。選ぶたびに並びの文が替わっても、押す所が上下に動かない
    await dock.getByRole("button", { name: "選ぶ" }).tap();
    await dock.locator(".decision").first().waitFor();
    const list = dock.locator(".decisions-sum");
    const size = async () => (await list.boundingBox()).height;
    const first = await size();
    const pick = async (i, k) => {
      const o = dock.locator(".decision").nth(i).locator(".decision-option").nth(k);
      await o.scrollIntoViewIfNeeded();
      await p.waitForTimeout(100);
      await o.tap();
      await p.waitForTimeout(100);
    };
    await pick(0, 1);
    check(`${width}px 開いた欄: 1つ選ぶと、残りは「まだ選んでいません」`, words(await list.innerText()).startsWith("1. 今のまま出す 2. まだ選んでいません"), await list.innerText());
    const part = await size();
    await pick(1, 1);
    await pick(2, 1);
    await pick(3, 2);
    check(`${width}px 開いた欄: 選んだ文に替わる`, words(await list.innerText()) === `1. 今のまま出す 2. 変えない 3. 今のまま 4. ${LONG}`, await list.innerText());
    check(`${width}px 開いた欄: 選んでも、並びの高さが変わらない`, Math.abs(first - part) < 1 && Math.abs(first - (await size())) < 1, `${first} ${part} ${await size()}`);
    check(`${width}px 記号だけの返事を、どこにも出さない`, !MARK.test(await dock.locator(".decisions-foot").innerText()) && !MARK.test(await list.innerText()));
    if (width === 390) {
      await list.scrollIntoViewIfNeeded();
      await p.screenshot({ path: `${SP}/sw1788-open.png` });
      await dock.getByRole("button", { name: "たたむ" }).tap();
      await p.waitForTimeout(300);
      await send.tap();
      await dock.locator(".decisions.held").waitFor({ timeout: 2_000 });
      check("4つ: 待つ間は「取り消す」だけを出す", (await dock.locator("button:visible").allInnerTexts()).join("|") === "取り消す");
      await p.screenshot({ path: `${SP}/sw1788-held.png` });
      const told = p.locator(".app-toast", { hasText: `#${T4.seq} に返しました: 1. 今のまま出す 2. 変えない` });
      await told.waitFor({ timeout: 12_000 }).catch(() => {});
      check("返した後の知らせも、選んだ文で出る", (await told.count()) === 1);
      const sent = (await req("GET", `/api/tasks/${T4.id}`, undefined, true)).json.activity.map((a) => a.detail).find((x) => String(x).includes("差し戻し")) ?? "";
      check("AI へ送る文は、短い返事と意味のまま", String(sent).includes("1イ 2イ 3イ 4ウ") && String(sent).includes("【記号の意味】"), String(sent).slice(0, 80));
      // 320px の分のために、もう一度報告しておく
      await req("PATCH", `/api/tasks/${T4.id}`, { status: "doing" }, true);
      const again = await req("PATCH", `/api/tasks/${T4.id}`, { status: "done", report: REPORT, decisions: MANY, decided: "なし" }, true);
      check("もう一度報告できる", again.status === 200, JSON.stringify(again.json).slice(0, 200));
    }
    await ctx.close();
  }

  // AI の画面と、PC の右の欄
  const { ctx, p } = await enter({ width: 1280, height: 900 });
  await p.goto(`${B}/ai`);
  const card = p.locator(`#ai-thread-${T2.id}`);
  await card.locator(".decisions-sum").waitFor({ timeout: 15_000 });
  check("AI の画面: 選ぶ物の文が、送るボタンの上に出る", words(await card.locator(".decisions-sum").innerText()) === "1. 直してから出す 2. 1週間のばす" && (await card.locator(".decisions-send").innerText()) === "勧めのとおり送る", await card.locator(".decisions-sum").innerText());
  await card.locator(".decisions-foot").scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/sw1788-ai.png` });
  await p.goto(`${B}/todo`);
  await p.waitForTimeout(700);
  await show(p, T1);
  const side = p.locator(".reply-dock.side");
  await side.waitFor({ timeout: 10_000 });
  const fold = side.getByRole("button", { name: "たたむ" });
  if (await fold.count()) await fold.click();
  check("PC の右の欄: 畳んでも、選ぶ物の文が出る", words(await side.locator(".decisions-send").innerText()) === "勧めのとおり送る: 直してから出す", await side.innerText());
  await p.screenshot({ path: `${SP}/sw1788-pc.png` });
  await show(p, T2);
  await side.waitFor({ timeout: 10_000 });
  if (await fold.count()) await fold.click();
  check("PC の右の欄: 2つの時も、押す所が重ならない", (await side.locator(".decisions-sum li").count()) === 2 && (await apart(side)));
  await p.screenshot({ path: `${SP}/sw1788-pc-two.png` });
  await ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
