import { chromium } from "playwright-core";
// #1483: ホームの今週の目標を目立たせる(A)。見出し「今週の目標」と週の範囲、太い枠。
// テーマの行の右に今日やるの数(「今日やる 1件」)、今日やるに無いテーマは「今日やる なし」(#1524 で言葉を直した)。今日やるの行にテーマの札。
// 走っている計画は、そのテーマの行の下に入れて1枚にする(D。前の「走っている計画」の欄は無い)。
// AI画面の目標の欄は前のまま(見出しも数も出さない)。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

// 今日やるの日は朝4時で区切る
const now = new Date();
const jstHour = Number(now.toLocaleString("en-US", { timeZone: "Asia/Tokyo", hour: "numeric", hour12: false })) % 24;
const day = new Date(now.getTime() - (jstHour < 4 ? 86_400_000 : 0)).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const made = [];
const goals = [];
try {
  const t = (await human("POST", "/api/tasks", { title: "GL1483 目標につながる用事", status: "todo" })).json.task;
  made.push(t);
  await human("PATCH", `/api/tasks/${t.id}`, { today: true });
  const today = (await human("GET", "/api/today")).json;
  const mine = today.tasks.find((x) => x.id === t.id);
  check("0. 一覧の口はテーマの名前と、各行のテーマを返す", Array.isArray(today.themes) && today.themes.length >= 2 && !!mine?.todayTheme, JSON.stringify({ themes: today.themes?.length, theme: mine?.todayTheme }));
  const hit = today.themes.find((x) => x.id === mine?.todayTheme);
  const other = today.themes.find((x) => x.id !== mine?.todayTheme);
  const three = (await human("GET", `/api/three?date=${day}`)).json;
  for (const [th, text] of [[hit, "GL1483 つながる目標"], [other, "GL1483 今日やるの無い目標"]]) {
    if (!th) continue;
    await human("PUT", "/api/three/goals", { kind: "week", period: three.weekStart, category: th.id, text });
    goals.push({ period: three.weekStart, category: th.id });
  }

  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  // 日曜は「今週の目標を選ぶ」が先に出るので、決めた事にしておく(この見出しは、目標が決まった後の形に出す)
  await p.addInitScript((w) => {
    try {
      localStorage.setItem(`todo:three:week:${w}`, "done");
    } catch {
      // 覚えられない時は、そのまま
    }
  }, three.weekStart);
  await p.goto(`${B}/`);
  const card = p.locator(".goals-card.strong");
  await card.waitFor({ timeout: 15_000 });
  // 1. 見出しと週の範囲
  const head = ((await card.locator(".goals-head").textContent()) ?? "").trim();
  check("1. 見出し「今週の目標」と週の範囲", head.startsWith("今週の目標") && /\d+\/\d+〜\d+\/\d+/.test(head), head);
  // 2. テーマごとの今日やるの数
  const rowOf = (id) => card.locator(`.three-goals-row[data-theme="${id}"]`);
  await p.waitForFunction((id) => !!document.querySelector(`.goals-card.strong .three-goals-row[data-theme="${id}"] .goals-today`), hit.id, { timeout: 10_000 });
  const hitCount = ((await rowOf(hit.id).locator(".goals-today").textContent()) ?? "").trim();
  check("2. 今日やるがあるテーマに「今日やる 1件」", hitCount === "今日やる 1件", hitCount);
  const otherCount = ((await rowOf(other.id).locator(".goals-today.zero").textContent()) ?? "").trim();
  check("2. 今日やるが無いテーマに「今日やる なし」", otherCount === "今日やる なし", otherCount);
  // 3. 済むと「(済み1)」を添える
  await human("PATCH", `/api/tasks/${t.id}`, { status: "done" });
  await p.reload();
  await p.waitForFunction((id) => (document.querySelector(`.goals-card.strong .three-goals-row[data-theme="${id}"] .goals-today`)?.textContent ?? "").includes("済み1"), hit.id, { timeout: 10_000 }).catch(() => null);
  const doneCount = ((await rowOf(hit.id).locator(".goals-today").textContent()) ?? "").trim();
  check("3. 済んだ物も数え、済みの数を添える", doneCount === "今日やる 1件(済み1)", doneCount);
  // 4. 今日やるの行にテーマの札
  const chip = ((await p.locator(".today-row", { hasText: t.title }).locator(".today-theme").textContent()) ?? "").trim();
  check("4. 今日やるの行に、テーマの名前の札", chip === hit.name, `${chip} / ${hit.name}`);
  // 5. 目標の欄は今日やるのすぐ下(#1781 で並びを入れ替えた)にあり、見出しが目に入る大きさ
  const gBox = await card.boundingBox();
  const tBox = await p.locator(".today-group").boundingBox();
  check("5. 目標の欄は今日やるの下", !!gBox && !!tBox && gBox.y >= tBox.y + tBox.height - 1);
  await p.screenshot({ path: `${SP}/gl1483-home.png`, fullPage: false });

  // 8. 走っている計画は、そのテーマの行の下に入る(D)。前の別の欄は無い
  const parent = (await human("POST", "/api/tasks", { title: "GL1483 計画", status: "todo" })).json.task;
  made.push(parent);
  for (const n of ["一", "二"]) made.push((await human("POST", "/api/tasks", { title: `GL1483 計画の${n}`, status: "todo", parentId: parent.id })).json.task);
  const pl = ((await human("GET", "/api/plans")).json?.plans ?? []).find((x) => x.title.includes("GL1483 計画"));
  check("8. 計画の口は、計画のテーマを添える", !!pl && "theme" in pl, JSON.stringify(pl?.theme));
  await p.reload();
  await card.waitFor({ timeout: 15_000 });
  const more = card.locator('.plan-more button[aria-expanded="false"]');
  for (let i = await more.count(); i > 0; i--) await more.first().click();
  const where = pl?.theme ? `.three-goals-row[data-theme="${pl.theme}"]` : ".three-goals-row.loose";
  const under = await card.locator(`${where} .plan-title`, { hasText: "GL1483 計画" }).count();
  check("8. 計画は、そのテーマの行の下に入る", under === 1, `${where}: ${under}`);
  check("8. 前の「走っている計画」の欄は無い", (await p.locator("section.plans-strip").count()) === 0);
  check("8. 頭の地図の入口は、ホームの見出しの行にある(#1757)", (await p.locator(".page-header .header-link", { hasText: "頭の地図" }).count()) === 1);
  await p.screenshot({ path: `${SP}/gl1483-plans.png`, fullPage: false });

  // 6. AI画面の目標の欄は前のまま(見出しも数も出さない)
  await p.goto(`${B}/ai`);
  await p.locator(".goals-card").first().waitFor({ timeout: 15_000 }).catch(() => null);
  check("6. AI画面には、目立たせる形を出さない", (await p.locator(".goals-card.strong").count()) === 0 && (await p.locator(".goals-today").count()) === 0);

  // 7. スマホ: 横にはみ出さない。数の札が行の中に収まる
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  // #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
  await m.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
  await m.addInitScript((w) => {
    try {
      localStorage.setItem(`todo:three:week:${w}`, "done");
    } catch {
      // 覚えられない時は、そのまま
    }
  }, three.weekStart);
  await m.setViewportSize({ width: 390, height: 844 });
  await m.goto(`${B}/`);
  await m.locator(".goals-card.strong .goals-today").first().waitFor({ timeout: 15_000 });
  const over = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const badge = await m.locator(".goals-card.strong .goals-today").first().boundingBox();
  check("7. スマホ: 横にはみ出さず、数の札が画面の中", !over && !!badge && badge.x + badge.width <= 390.5, JSON.stringify(badge));
  await m.screenshot({ path: `${SP}/gl1483-phone.png`, fullPage: false });
  await m.close();
} finally {
  for (const t of made.slice().reverse()) await human("DELETE", `/api/tasks/${t.id}`);
  for (const g of goals) await human("PUT", "/api/three/goals", { kind: "week", period: g.period, category: g.category, text: "" });
}
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
