import { chromium } from "playwright-core";
// #878: ホームの「走っている計画」で、計画ごとに「次」と「その次」を出す。
// #1524 で、カードは「今の1件」(頭に誰の番かの札)と「その次」の2つになった。同じタスクは1回だけ出す。
// #1483 の D で、計画は目標の欄のテーマの行の下に入った(テーマごとに2つまで。残りは「ほかの計画 n件」)。
// 次の段は「⚑ 今日やる」で、今日やるへ上げられる(#1477。前は今日の3つへ入れた)。入っている物は増やさない。
// スマホの幅でも横にはみ出さない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const task = async (title, extra = {}) => (await req("POST", "/api/tasks", { title, status: "todo", ...extra })).json.task;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** 親子の計画を作る。段は作った順 */
const plan = async (name, steps) => {
  const p = await task(name);
  const kids = [];
  for (const [title, extra] of steps) {
    await wait(5);
    kids.push(await task(title, { parentId: p.id, ...extra }));
  }
  return { p, kids };
};

const kou = await plan("NP878 計画甲", [["NP878 甲の一"], ["NP878 甲の二"], ["NP878 甲の三"]]);
const otsu = await plan("NP878 計画乙", [["NP878 乙の一", { assigneeType: "ai", assigneeId: "claude-code:haruki" }], ["NP878 乙の二"]]);
const hei = await plan("NP878 計画丙", [["NP878 丙の一"], ["NP878 丙の二"]]);
const tei = await plan("NP878 計画丁", [["NP878 丁の一"], ["NP878 丁の二"]]);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
// 日曜は「今週の目標を選ぶ」が先に出て、計画は別の欄に出る。決めた事にしておく
const weekStart = (await req("GET", `/api/three?date=${new Date(Date.now() - 4 * 3600_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" })}`)).json?.weekStart;
const open = async (vp) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo" });
  // #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
  await ctx.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
  await ctx.addInitScript((w) => {
    try {
      if (w) localStorage.setItem(`todo:three:week:${w}`, "done");
    } catch {
      // 覚えられない時は、そのまま
    }
  }, weekStart);
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/");
  await p.locator(".today-group").first().waitFor({ timeout: 15_000 });
  // 走っている計画は、目標の欄のテーマの行の下に入った(#1483 の D)
  await p.locator(".goals-card .plans-list").first().waitFor({ timeout: 15_000 });
  return { ctx, p };
};
/** 計画の行(はじめは3つだけ出すので、無ければ「ほかの計画」を開く) */
const planRow = async (p, name) => {
  const title = p.locator(".plans-list .plan-title", { hasText: name });
  if (!(await title.count())) {
    // テーマごとに「ほかの計画」がある。まだ開いていない物を全部開く
    const more = p.locator('.plan-more button[aria-expanded="false"]');
    for (let i = await more.count(); i > 0; i--) await more.first().click();
  }
  return title;
};
/** 計画の題名の後に続く「今の1件」「その次」の行(grid の中で、行は兄弟として並ぶ) */
const linesOf = (p, name) =>
  p.evaluate((n) => {
    const t = [...document.querySelectorAll(".plans-list .plan-title")].find((el) => el.textContent.includes(n));
    const out = [];
    for (let el = t?.nextElementSibling; el && !el.classList.contains("plan-title"); el = el.nextElementSibling)
      if (el.classList.contains("plan-cur") || el.classList.contains("plan-next")) out.push(el.textContent.replace(/\s+/g, " ").trim());
    return out;
  }, name);
const addToday = async (p, name) => {
  await planRow(p, name);
  const btn = p.locator(".plans-list .plan-cur", { hasText: name.replace("計画", "") }).getByRole("button", { name: "⚑ 今日やる" });
  return btn;
};
// 題名の頭のタスクの番号(#37 など)は外して比べる
const rows = async (p) => (await p.locator(".today-row .today-row-title").allTextContents()).map((t) => t.trim().replace(/^#\d+\s*/, ""));

try {
  const { ctx, p } = await open({ width: 1280, height: 900 });

  // 1. 置き場所: 目標の欄の中(テーマの行の下)。前の「走っている計画」の欄は無い(#1483 の D)
  check("1 走っている計画は、目標の欄の中。別の欄は無い", (await p.locator(".goals-card .plans-list").count()) >= 1 && (await p.locator("section.plans-strip").count()) === 0);
  const plans = (await req("GET", "/api/plans")).json?.plans ?? [];
  check("1 計画の口は、各計画にテーマを添える", plans.length > 0 && plans.every((x) => "theme" in x), JSON.stringify(plans.slice(0, 3).map((x) => x.theme)));
  // テーマごとに2つまで。残りは「ほかの計画 n件」。出ている数と、たたんだ数を足すと全部
  const shown = await p.locator(".goals-card .plans-list .plan-title").count();
  const folded = (await p.locator(".goals-card .plan-more button").allTextContents()).reduce((n, t) => n + Number(t.match(/(\d+)件/)?.[1] ?? 0), 0);
  check("1 テーマごとに2つまで。残りは「ほかの計画」", shown + folded === plans.length, `${shown}+${folded}/${plans.length}`);

  // 2. 今の1件とその次(#1524)。頭の札で誰の番か。AI の段には「今日やる」を出さない
  await planRow(p, "NP878 計画甲");
  const kl = await linesOf(p, "NP878 計画甲");
  check("2 甲: 今の1件とその次", kl.length === 2 && kl[0].startsWith("あなたがやる") && kl[0].includes("NP878 甲の一") && kl[0].includes("今日やる") && kl[1].startsWith("その次: NP878 甲の二"), JSON.stringify(kl));
  check("2 甲: 同じタスクは1回だけ", kl.join(" ").split("甲の一").length === 2 && kl.join(" ").split("甲の二").length === 2, JSON.stringify(kl));
  const ol = await linesOf(p, "NP878 計画乙");
  check("2 乙: 頭の札は事業AI の番・今日やるは無い", ol[0]?.startsWith("事業AI の番") && ol[0]?.includes("NP878 乙の一") && !ol[0]?.includes("今日やる") && ol[1]?.startsWith("その次: NP878 乙の二"), JSON.stringify(ol));

  // 3. 「⚑ 今日やる」で、次の段が今日やるに上がる。押した順に並ぶ
  await (await addToday(p, "NP878 計画甲")).click();
  await p.locator(".today-row", { hasText: "NP878 甲の一" }).waitFor({ timeout: 10_000 });
  await (await addToday(p, "NP878 計画丙")).click();
  await p.locator(".today-row", { hasText: "NP878 丙の一" }).waitFor({ timeout: 10_000 });
  const added = await rows(p);
  check("3 次の段が今日やるに上がる(押した順)", JSON.stringify(added) === JSON.stringify(["NP878 甲の一", "NP878 丙の一"]), JSON.stringify(added));

  // 4. 入っている物は、もう一度押しても増やさない
  await (await addToday(p, "NP878 計画甲")).click();
  await p.waitForTimeout(800);
  check("4 入っている物は増やさない", (await rows(p)).length === 2, JSON.stringify(await rows(p)));
  const api = (await req("GET", "/api/today")).json;
  check("4 今日やるの口にも2件", api?.tasks?.length === 2, JSON.stringify(api?.tasks?.map((t) => t.title)));
  for (const t of api?.tasks ?? []) await req("PATCH", `/api/tasks/${t.id}`, { today: false });
  await ctx.close();

  // 6. スマホ: 横にはみ出さない。次とその次が読める
  const m = await open({ width: 390, height: 844 });
  await planRow(m.p, "NP878 計画甲");
  const wide = await m.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("6 スマホで横にはみ出さない", wide <= 0, String(wide));
  const ml = await linesOf(m.p, "NP878 計画甲");
  check("6 スマホでも今の1件とその次", ml.length === 2, JSON.stringify(ml));
  // 題名の列が細らない(その次を3つ目の列に置くと、題名が1文字ずつの縦書きになった)
  const tw = await m.p.locator(".plans-list .plan-title", { hasText: "NP878 計画甲" }).evaluate((el) => el.getBoundingClientRect().width);
  check("6 スマホで題名の列が細らない", tw > 150, String(tw));
  // その次は、同じ並びの題名と同じ左端から始まる(目標の欄の中に入ったので、画面の左端からの距離では見ない。#1483 の D)
  const aw = await m.p.evaluate(() =>
    [...document.querySelectorAll(".plans-list .plan-next.after")].map((el) => {
      const title = el.closest(".plans-list")?.querySelector(".plan-title");
      return Math.round(el.getBoundingClientRect().left - (title?.getBoundingClientRect().left ?? 0));
    })
  );
  check("6 スマホでその次は行の左から", aw.length > 0 && aw.every((x) => Math.abs(x) <= 2), JSON.stringify(aw.slice(0, 3)));
  await m.p.locator(".goals-card .plans-list").first().scrollIntoViewIfNeeded();
  await m.p.screenshot({ path: `${SP}/np878-phone.png` });
  await m.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
