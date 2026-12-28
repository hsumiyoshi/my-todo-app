import { chromium } from "playwright-core";
// #750: PC のAI画面の列は、画面の残りの高さに合わせ、画面(ページ)は動かさない。
// 上に目標のカード(#730。今日の3つは #1477 でやめた)が入っても、列の下が画面の外へ出ない。たたむと列が伸びる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };

// 朝の8時(今週の目標を選ぶ欄が出る時刻)
const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const MORNING = new Date(`${day}T08:00:00+09:00`);

// テーマを2つ置き、今週の目標の欄を出す(終わったら戻す)
const original = (await req("GET", "/api/frames?only=settings")).json.settings;
await req("PUT", "/api/frames", {
  categories: [
    { id: "ai750-a", name: "AI750甲" },
    { id: "ai750-b", name: "AI750乙" },
  ],
  restId: null,
  rules: [],
  slots: [],
});
const made = [];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 1つのAIの列を、画面より長くする(やりとりを14件)
  const ai = "claude-code:haruki"; // 事業AI(seed で呼び名がある。呼び名の無いAIは列に出ない)
  for (let i = 1; i <= 14; i++) {
    const t = (await req("POST", "/api/tasks", { title: `AI750 頼んだ物 ${i}`, status: "todo", assigneeType: "ai", assigneeId: ai, description: "列を長くするための説明。".repeat(4) })).json.task;
    made.push(t);
    await req("POST", `/api/tasks/${t.id}/comments`, { text: `受け取りました ${i}` }, ai);
  }

  for (const vp of [{ width: 1280, height: 680 }, { width: 1280, height: 1000 }]) {
    const name = `${vp.width}x${vp.height}`;
    const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo" });
    await ctx.clock.setFixedTime(MORNING);
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(String(e)));
    await p.goto(`${B}/ai`);
    const col = p.locator(`section.ai-col:has(#ai-thread-${made[made.length - 1].id})`);
    await col.waitFor({ timeout: 15_000 });
    await p.locator(".goals-card").first().waitFor({ timeout: 10_000 });
    await p.waitForTimeout(800);
    // AI画面では、今週の目標は1行の文だけ(#1776。前は週の始めに選ぶ欄があり、開くと約250pxで列を押し出した)
    check(`${name}: this week's goal is one line of text on the AI screen`, /^(今週: |今週のタスク\d|今週に当たる節目はありません)/.test((await p.locator(".today-three .three-yesterday").textContent()) ?? "") && (await p.locator(".goals-card .mile-week").count()) === 0);
    const measure = () =>
      p.evaluate(() => {
        const cols = [...document.querySelectorAll(".ai-col")].map((c) => {
          const r = c.getBoundingClientRect();
          return { bottom: Math.round(r.bottom), h: c.clientHeight, sh: c.scrollHeight };
        });
        const se = document.scrollingElement;
        return { over: se.scrollHeight - window.innerHeight, inner: window.innerHeight, top: document.querySelector(".ai-cols")?.style.getPropertyValue("--ai-top"), cols };
      });
    const m1 = await measure();
    const long = m1.cols.reduce((a, c) => (c.sh > a.sh ? c : a), m1.cols[0]);
    check(`${name}: the card is above the columns`, (await p.locator(".today-three").count()) === 1);
    check(`${name}: the page does not scroll`, m1.over <= 1, JSON.stringify(m1));
    check(`${name}: no column goes below the screen`, m1.cols.every((c) => c.bottom <= m1.inner), JSON.stringify(m1.cols));
    check(`${name}: the long column scrolls inside itself`, long.sh > long.h + 50, JSON.stringify(long));
    check(`${name}: the column top is measured`, /^\d+px$/.test(m1.top ?? ""), m1.top);
    await p.screenshot({ path: `${SP}/ai750-${name}.png` });

    // たたむと、列の上端が上がり、列が伸びる。画面は動かないまま
    await p.locator(".today-three .three-fold").click();
    await p.waitForTimeout(600);
    const m2 = await measure();
    const long2 = m2.cols.reduce((a, c) => (c.sh > a.sh ? c : a), m2.cols[0]);
    check(`${name}: folding moves the column top up`, parseInt(m2.top) < parseInt(m1.top), `${m1.top} -> ${m2.top}`);
    check(`${name}: folding makes the long column taller`, long2.h > long.h, `${long.h} -> ${long2.h}`);
    check(`${name}: the page still does not scroll after folding`, m2.over <= 1, JSON.stringify(m2));
    // 開き直しても、列は縮んで画面に収まる
    await p.locator(".today-three .three-fold").click();
    await p.waitForTimeout(600);
    const m3 = await measure();
    check(`${name}: opening again shrinks the columns back`, m3.over <= 1 && m3.top === m1.top, `${m3.top} over ${m3.over}`);
    await ctx.close();
  }

  // スマホは今までどおり、列ごとに縦に送らず、画面で送る(列に高さの上限を付けない)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
  await ctx.clock.setFixedTime(MORNING);
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  await p.goto(`${B}/ai`);
  const tab = p.locator('[role="tab"]', { hasText: "事業AI" });
  await tab.first().waitFor({ timeout: 15_000 });
  await tab.first().click();
  await p.locator(`#ai-thread-${made[made.length - 1].id}`).waitFor({ timeout: 10_000 });
  const ph = await p.evaluate(() => { const c = document.querySelector(".ai-col"); return { mh: getComputedStyle(c).maxHeight, over: document.scrollingElement.scrollHeight - innerHeight }; });
  check("phone: the column has no height limit", ph.mh === "none", JSON.stringify(ph));
  check("phone: the page scrolls as before", ph.over > 0, JSON.stringify(ph));
  await ctx.close();
} finally {
  for (const t of made) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
  await req("PUT", "/api/frames", original);
  await browser.close();
}
check("no page errors", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAIL ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
