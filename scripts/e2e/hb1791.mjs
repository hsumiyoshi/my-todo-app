import { chromium } from "playwright-core";
// #1791: ホームの上の帯(題名・頭の地図・ブックマーク・知らせ)を、PC では下へ送っても上に残す。scripts/e2e/run.sh から起動する
// 確かめる事:
// - 一番下まで送っても帯が上に残り、3つのボタンがそのまま押せる。残るのは帯だけで、下の欄は流れる
// - 帯の裏の行が透けない・押せない。知らせの箱は帯の外まで出て、行より手前に出る
// - 画面を動かして合わせた時、行き先の頭が帯に隠れない。旗を押した所の守りは hd1512・hz1549、今夜の順番は ev1759 が見る
// - タスクの窓は、帯より手前に出る。圏外の帯が出ている間は、そちらが残り、重ならない
// - 狭い PC と iPad でも残る。スマホ(縦・横)では残らない。ほかの画面の帯は変えない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const today = new Date().toLocaleDateString("sv-SE");
for (let i = 0; i < 26; i++) {
  await fetch(`${B}/api/tasks`, {
    method: "POST",
    headers: { Cookie: COOKIE, "content-type": "application/json" },
    body: JSON.stringify({ title: `HB1791 本棚の${i + 1}段目を片付ける`, status: "todo", assigneeType: "human", scheduledDate: today }),
  });
}
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (opts, path = "/") => {
  const ctx = await browser.newContext({ timezoneId: process.env.TZ ?? "Asia/Tokyo", ...opts });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}${path}`);
  await p.locator(".page-header").waitFor({ timeout: 15_000 });
  if (path === "/") await p.locator("[data-hold-row]").nth(20).waitFor({ timeout: 15_000 });
  return { ctx, p };
};
const toBottom = async (p) => {
  await p.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
  await p.waitForTimeout(250);
  return p.evaluate(() => window.scrollY);
};
const box = (p, sel) => p.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null; }, sel);
/** 帯の中の、いくつかの所の一番手前の物が、帯の中の物か */
const front = (p) =>
  p.evaluate(() => {
    const h = document.querySelector(".page-header");
    const r = h.getBoundingClientRect();
    return [0.02, 0.3, 0.5, 0.7, 0.98].flatMap((x) => [0.15, 0.85].map((y) => h.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)))).every(Boolean);
  });

for (const [label, opts] of [
  ["PC", { viewport: { width: 1280, height: 900 } }],
  ["狭い PC", { viewport: { width: 760, height: 620 } }],
  ["iPad", { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true }],
]) {
  const { ctx, p } = await open(opts);
  const y = await toBottom(p);
  const h = await box(p, ".page-header");
  check(`${label}: 一番下まで送っても、帯が上に残る`, y > 300 && Math.abs(h.top) < 1, JSON.stringify({ y, h }));
  check(`${label}: 残るのは帯だけ(今日やるは流れる)`, ((await box(p, ".today-group"))?.bottom ?? 0) < 0);
  check(`${label}: 帯が、行より手前に出る`, await front(p));
  check(`${label}: 帯の地が透けない`, await p.evaluate(() => /^rgb\(/.test(getComputedStyle(document.querySelector(".page-header")).backgroundColor)), await p.evaluate(() => getComputedStyle(document.querySelector(".page-header")).backgroundColor));
  check(`${label}: 横に動かない`, (await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  // 途中の行へ合わせる。行の頭が、帯のすぐ下に出る
  const row = await p.evaluate(() => { const r = document.querySelectorAll("[data-hold-row]")[12]; r.scrollIntoView({ block: "start", behavior: "instant" }); return r.getBoundingClientRect().top; });
  check(`${label}: 合わせた行の頭が、帯に隠れない`, row >= h.bottom - h.top + 2 && row < h.bottom - h.top + 24, JSON.stringify({ row, bar: h.bottom - h.top }));
  await p.screenshot({ path: `${SP}/hb1791-${label === "PC" ? "pc" : label === "iPad" ? "ipad" : "narrow"}.png` });

  // 知らせ: 帯の外まで出て、行より手前
  await p.locator(".page-header .bell-btn").click();
  await p.locator(".bell-panel").waitFor({ timeout: 5000 });
  const bell = await box(p, ".bell-panel");
  check(`${label}: 知らせの箱が、行より手前に出る`, bell.bottom > h.bottom && (await p.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".bell-panel"), { x: (bell.left + bell.right) / 2, y: bell.bottom - 12 })), JSON.stringify(bell));
  if (label === "PC") await p.screenshot({ path: `${SP}/hb1791-bell.png` });
  await p.keyboard.press("Escape");
  if (await p.locator(".bell-panel").count()) await p.mouse.click(400, 400);
  await p.locator(".bell-panel").waitFor({ state: "detached", timeout: 5000 });

  // キーで帯のボタンに移っても、画面が動かない(上の空きを付けただけだと、約370px 動いた)
  await p.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo({ top: 900, behavior: "instant" }); });
  const jumps = [];
  for (const i of [0, 1, 2]) {
    await p.evaluate((n) => document.querySelectorAll(".page-header :is(a, button)")[n].focus(), i);
    await p.waitForTimeout(80);
    jumps.push(await p.evaluate(() => window.scrollY));
  }
  check(`${label}: 帯のボタンにキーで移っても、画面が動かない`, jumps.every((v) => Math.abs(v - 900) < 2), JSON.stringify(jumps));

  // 頭の地図: 送った所のまま開き、閉じても同じ所
  await toBottom(p);
  const y1 = await p.evaluate(() => window.scrollY);
  await p.locator(".page-header .header-link", { hasText: "頭の地図" }).click();
  const map = p.locator("[role=dialog]");
  await map.first().waitFor({ timeout: 8000 });
  check(`${label}: 頭の地図の窓が、帯より手前に出る`, !(await front(p)));
  await p.keyboard.press("Escape");
  await map.first().waitFor({ state: "detached", timeout: 5000 });
  check(`${label}: 窓を閉じても、同じ所にいる`, Math.abs((await p.evaluate(() => window.scrollY)) - y1) < 2);

  // タスクの窓
  await p.locator("[data-hold-row] .row-title").last().click();
  await p.locator(".modal-overlay").waitFor({ timeout: 8000 });
  await p.waitForTimeout(300);
  check(`${label}: タスクの窓が、帯より手前に出る`, !(await front(p)));
  await p.keyboard.press("Escape");
  await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5000 });

  // 圏外の帯: そちらが上に残り、この帯は流れる
  if (label === "PC") {
    await p.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await ctx.setOffline(true);
    await p.locator(".offline-banner").waitFor({ timeout: 8000 });
    const seen = [];
    for (const top of [0, 20, 45, 90, 600]) {
      await p.evaluate((t) => window.scrollTo({ top: t, behavior: "instant" }), top);
      await p.waitForTimeout(120);
      const o = await box(p, ".offline-banner");
      const b = await box(p, ".page-header");
      seen.push({ top, o: Math.round(o.top), b: Math.round(b.top), hit: await p.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".offline-banner"), { x: o.left + 30, y: (o.top + o.bottom) / 2 }) });
    }
    check("PC: 圏外の帯は、いつも読める", seen.every((s) => s.hit) && seen.at(-1).b < 0, JSON.stringify(seen));
    await ctx.setOffline(false);
    await p.locator(".offline-banner").waitFor({ state: "detached", timeout: 20_000 });
    await toBottom(p);
    check("PC: つながったら、また帯が残る", Math.abs((await box(p, ".page-header")).top) < 1);
  }

  // ブックマーク: 送った所から、そのまま押せる
  await toBottom(p);
  await p.locator(".page-header .header-link", { hasText: "ブックマーク" }).click();
  await p.waitForURL(/\/bookmarks/, { timeout: 10_000 });
  check(`${label}: ブックマークが、送った所から押せる`, true);
  await ctx.close();
}

for (const [label, opts] of [
  ["スマホ 縦", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  ["スマホ 横", { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true }],
]) {
  const { ctx, p } = await open(opts);
  const bar = await box(p, ".page-header");
  const tabs = await box(p, ".tabbar");
  await toBottom(p);
  check(`${label}: 帯は残さない`, (await box(p, ".page-header")).bottom < 0, `帯 ${Math.round(bar.bottom - bar.top)}px・下のタブ ${tabs ? Math.round(tabs.bottom - tabs.top) : 0}px・画面 ${opts.viewport.height}px`);
  check(`${label}: 合わせる所も変えない`, ["auto", "0px"].includes(await p.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)));
  await ctx.close();
}
{
  const { ctx, p } = await open({ viewport: { width: 1280, height: 900 } }, "/tasks");
  check("ほかの画面(一覧)の帯は、今までどおり", (await p.evaluate(() => getComputedStyle(document.querySelector(".page-header")).position)) === "static");
  await ctx.close();
}
check("画面の例外が無い", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
