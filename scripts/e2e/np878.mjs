import { chromium } from "playwright-core";
// #878: ホームの「走っている計画」を今日の3つのすぐ下に置き、計画ごとに「次」と「その次」を出す。
// 次の段は「今日に入れる」で今日の3つへ入れられる(空きがあれば足し、埋まっていれば、どれと替えるかを聞く)。
// 今日の3つの1つごとに「済むと → 次」を出す。スマホの幅でも横にはみ出さない。scripts/e2e/run.sh から起動する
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

// 先の日の朝10時(ほかのテストの「今日の3つ」と重ならない日)
const DAY = "2031-04-08";
const MORNING = new Date(`${DAY}T10:00:00+09:00`);

const kou = await plan("NP878 計画甲", [["NP878 甲の一"], ["NP878 甲の二"], ["NP878 甲の三"]]);
const otsu = await plan("NP878 計画乙", [["NP878 乙の一", { assigneeType: "ai", assigneeId: "claude-code:haruki" }], ["NP878 乙の二"]]);
const hei = await plan("NP878 計画丙", [["NP878 丙の一"], ["NP878 丙の二"]]);
const tei = await plan("NP878 計画丁", [["NP878 丁の一"], ["NP878 丁の二"]]);
// 案を3つ埋める(締切の過ぎた自分の物)
for (const t of ["NP878 案の1", "NP878 案の2", "NP878 案の3"]) await task(t, { dueDate: "2020-03-01" });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo" });
  await ctx.clock.setFixedTime(MORNING);
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/");
  await p.locator(".today-three .three-row").first().waitFor({ timeout: 15_000 });
  await p.locator(".plans-strip").waitFor({ timeout: 15_000 });
  return { ctx, p };
};
/** 計画の行(はじめは3つだけ出すので、無ければ「ほかの計画」を開く) */
const planRow = async (p, name) => {
  const title = p.locator(".plans-list .plan-title", { hasText: name });
  if (!(await title.count())) {
    const more = p.locator(".plan-more button");
    if (await more.count()) await more.click();
  }
  return title;
};
/** 計画の題名の後に続く「次」「その次」の行(grid の中で、行は兄弟として並ぶ) */
const linesOf = (p, name) =>
  p.evaluate((n) => {
    const t = [...document.querySelectorAll(".plans-list .plan-title")].find((el) => el.textContent.includes(n));
    const out = [];
    for (let el = t?.nextElementSibling; el && !el.classList.contains("plan-title"); el = el.nextElementSibling)
      if (el.classList.contains("plan-next")) out.push(el.textContent.replace(/\s+/g, " ").trim());
    return out;
  }, name);
const addToday = async (p, name) => {
  await planRow(p, name);
  const btn = p.locator(".plans-list .plan-next", { hasText: name.replace("計画", "") }).getByRole("button", { name: "今日に入れる" });
  return btn;
};
const rows = (p) => p.locator(".today-three .three-row .three-title").allTextContents();

try {
  const { ctx, p } = await open({ width: 1280, height: 900 });

  // 1. 置き場所: 今日の3つのすぐ下
  const order = await p.evaluate(() => document.querySelector(".today-three")?.nextElementSibling?.className ?? "");
  check("1 走っている計画は、今日の3つのすぐ下", order.includes("plans-strip"), order);
  const total = (await req("GET", "/api/plans")).json?.plans?.length ?? 0;
  const shown = await p.locator(".plans-list .plan-title").count();
  check("1 はじめは3つまで。残りは「ほかの計画」", total > 3 ? shown === 3 && (await p.locator(".plan-more button").textContent()).includes(`${total - 3}件`) : shown === total, `${shown}/${total}`);

  // 2. 次とその次。AI の次の段には「今日に入れる」を出さない
  await planRow(p, "NP878 計画甲");
  const kl = await linesOf(p, "NP878 計画甲");
  check("2 甲: 次とその次", kl.length === 2 && kl[0].startsWith("次: NP878 甲の一") && kl[0].includes("自分") && kl[0].includes("今日に入れる") && kl[1].startsWith("その次: NP878 甲の二"), JSON.stringify(kl));
  const ol = await linesOf(p, "NP878 計画乙");
  check("2 乙: 次は事業AI・今日に入れるは無い", ol[0]?.includes("事業AI") && !ol[0]?.includes("今日に入れる") && ol[1]?.startsWith("その次: NP878 乙の二"), JSON.stringify(ol));

  // 3. 決める前: 3つ埋まっていれば、どれと替えるかを聞く
  const before = await rows(p);
  check("3 案は3つ", before.length === 3, JSON.stringify(before));
  await (await addToday(p, "NP878 計画甲")).click();
  const bar = p.locator(".today-three .three-incoming");
  await bar.waitFor({ timeout: 5_000 }).catch(() => {});
  check("3 替える物を聞く", (await bar.textContent().catch(() => "")).includes("NP878 甲の一"));
  await p.locator(".today-three .three-row").nth(2).locator(".three-swap-in").click();
  const swapped = await rows(p);
  check("3 3つ目と替わる・問いが消える", swapped[2] === "NP878 甲の一" && swapped[0] === before[0] && (await bar.count()) === 0, JSON.stringify(swapped));
  const next1 = await p.locator(".today-three .three-row").nth(2).locator(".three-next").textContent().catch(() => "");
  check("3 「済むと → 次」が出る", next1.includes("済むと → 次: NP878 甲の二") && next1.includes("自分"), next1);

  // 4. 空きがあれば、案の最後に足す
  await p.locator(".today-three .three-row").nth(1).getByRole("button", { name: /2番目を外す/ }).click();
  await (await addToday(p, "NP878 計画丙")).click();
  await p.waitForTimeout(300);
  const added = await rows(p);
  check("4 空きに足す", added.length === 3 && added[2] === "NP878 丙の一" && (await bar.count()) === 0, JSON.stringify(added));
  await p.getByRole("button", { name: "これでいく" }).click();
  await p.locator(".today-three .three-list.decided").waitFor({ timeout: 10_000 });
  const decided = await rows(p);
  check("4 これでいくで決まる", decided.join("|") === added.join("|"), JSON.stringify(decided));
  const dayNext = await p.locator(".today-three .three-list.decided .three-next").allTextContents();
  check("4 決めた後も「済むと → 次」が出る", dayNext.some((t) => t.includes("NP878 甲の二")) && dayNext.some((t) => t.includes("NP878 丙の二")), JSON.stringify(dayNext));

  // 5. 決めた後: 埋まっていれば聞き、替えると残る
  await (await addToday(p, "NP878 計画丁")).click();
  await bar.waitFor({ timeout: 5_000 }).catch(() => {});
  check("5 決めた後も替える物を聞く", (await bar.textContent().catch(() => "")).includes("NP878 丁の一"));
  await p.locator(".today-three .three-row").nth(1).locator(".three-swap-in").click();
  await p.waitForTimeout(800);
  await p.reload();
  await p.locator(".today-three .three-list.decided").waitFor({ timeout: 10_000 });
  const kept = await rows(p);
  check("5 替えた3つが残る", kept[1] === "NP878 丁の一" && kept[0] === decided[0] && kept[2] === decided[2], JSON.stringify(kept));
  // 同じ物をもう一度入れても、増えない
  await (await addToday(p, "NP878 計画丁")).click();
  await p.waitForTimeout(500);
  check("5 入っている物は増やさない", (await rows(p)).length === 3 && (await bar.count()) === 0);
  await ctx.close();

  // 6. スマホ: 横にはみ出さない。次とその次が読める
  const m = await open({ width: 390, height: 844 });
  await planRow(m.p, "NP878 計画甲");
  const wide = await m.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("6 スマホで横にはみ出さない", wide <= 0, String(wide));
  const ml = await linesOf(m.p, "NP878 計画甲");
  check("6 スマホでも次とその次", ml.length === 2, JSON.stringify(ml));
  // 題名の列が細らない(その次を3つ目の列に置くと、題名が1文字ずつの縦書きになった)
  const tw = await m.p.locator(".plans-list .plan-title", { hasText: "NP878 計画甲" }).evaluate((el) => el.getBoundingClientRect().width);
  check("6 スマホで題名の列が細らない", tw > 150, String(tw));
  const aw = await m.p.evaluate(() => [...document.querySelectorAll(".plans-list .plan-next.after")].map((el) => el.getBoundingClientRect().left));
  check("6 スマホでその次は行の左から", aw.every((x) => x < 40), JSON.stringify(aw.slice(0, 3)));
  await m.p.locator(".plans-strip").scrollIntoViewIfNeeded();
  await m.p.screenshot({ path: `${SP}/np878-phone.png` });
  await m.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
