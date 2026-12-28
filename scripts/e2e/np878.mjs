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
const open = async (vp) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo" });
  // #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
  await ctx.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/");
  await p.locator(".today-group").first().waitFor({ timeout: 15_000 });
  // 走っている計画は、今週の目標の欄に入った(#1483 の D → #1776)。たたんだ計画も開いておく
  await openPlans(p);
  return { ctx, p };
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
/** 計画の行を、名前で探して開く */
const planRow = async (p, name) => {
  const key = ((await req("GET", "/api/plans")).json?.plans ?? []).find((x) => x.title.includes(name))?.key;
  return openPlan(p, key);
};
const curOf = async (row) => ((await row.locator(".plan-cur").textContent()) ?? "").replace(/\s+/g, " ").trim();
const addToday = async (p, name) => (await planRow(p, name)).locator(".plan-cur").getByRole("button", { name: "⚑ 今日やる" });
// 題名の頭のタスクの番号(#37 など)は外して比べる
const rows = async (p) => (await p.locator(".today-row .today-row-title").allTextContents()).map((t) => t.trim().replace(/^#\d+\s*/, ""));

try {
  const { ctx, p } = await open({ width: 1280, height: 900 });

  // 1. 置き場所: 今週の目標の欄の中。前の「走っている計画」の欄は無い(#1483 の D)
  const plans = (await req("GET", "/api/plans")).json?.plans ?? [];
  const keys = await p.locator(".goals-card li[data-plan]").evaluateAll((l) => l.map((e) => e.dataset.plan));
  check("1 走っている計画は、全部が今週の目標の欄の中に1回ずつ。別の欄は無い", plans.length > 0 && JSON.stringify([...keys].sort()) === JSON.stringify(plans.map((x) => x.key).sort()) && (await p.locator("section.plans-strip").count()) === 0, `${keys.length}/${plans.length}`);
  check("1 計画の口は、各計画にテーマを添える", plans.every((x) => "theme" in x), JSON.stringify(plans.slice(0, 3).map((x) => x.theme)));
  check("1 上に出すのは3つまで", (await p.locator(".goals-card .mile-plans > li").count()) <= 3);

  // 2. 今の1件(#1524)と段の一覧。頭の札で誰の番か。AI の段には「今日やる」を出さない
  const kou = await planRow(p, "NP878 計画甲");
  const kl = await curOf(kou);
  check("2 甲: 今の1件", kl.startsWith("あなたがやる") && kl.includes("NP878 甲の一") && kl.includes("今日やる") && !kl.includes("甲の二"), kl);
  check("2 甲: 後の段は、段の一覧に1回だけ", (await kou.locator(".plan-steps .plan-step", { hasText: "NP878 甲の二" }).count()) === 1);
  const ol = await curOf(await planRow(p, "NP878 計画乙"));
  check("2 乙: 頭の札は事業AI の番・今日やるは無い", ol.startsWith("事業AI の番") && ol.includes("NP878 乙の一") && !ol.includes("今日やる"), ol);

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
  const mr = await planRow(m.p, "NP878 計画甲");
  const wide = await m.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("6 スマホで横にはみ出さない", wide <= 0, String(wide));
  check("6 スマホでも今の1件", (await curOf(mr)).includes("NP878 甲の一"));
  // 題名の列が細らない(1文字ずつの縦書きにならない)
  const tw = await mr.locator(".plan-cur-title").evaluate((el) => el.getBoundingClientRect().height);
  check("6 スマホで今の1件の題名が細らない(2行まで)", tw <= 60, String(tw));
  await mr.scrollIntoViewIfNeeded();
  await m.p.screenshot({ path: `${SP}/np878-phone.png` });
  await m.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
