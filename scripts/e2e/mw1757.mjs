import { chromium } from "playwright-core";
// #1757 への追加の頼み: 頭の地図を、今いる画面の上に重ねる窓で見る。
// 確かめる事:
// - メニューの「頭の地図」と、ホームの見出しの行の「頭の地図」を押すと、画面を移らずに窓が開く
// - 計画を開き、タスクを押すと、タスクの窓が上に重なる。閉じると、地図の開いた所と送った所に戻る
// - ×・外側・Escape で閉じる。Escape は上の1枚だけを閉じる。閉じた後、後ろの画面は元の所のまま
// - 窓の中のリンクで別のページへ移ると、窓は閉じる。別のタブで開く押し方と、頭の地図のページは今まで通り
// - スマホの幅(320・390)と PC、明るい・暗い画面で、横にはみ出さない。題名と × は、下へ送っても上に残る
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, ok ? "" : info);
};
const errors = [];
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return await r.json().catch(() => ({}));
};
const made = [];
const browser = await chromium.launch();
try {
  for (const plan of ["棚", "明かり", "机", "窓", "床", "扉", "庭", "壁"])
    for (const step of ["寸法を測る", "店を選ぶ", "取り付ける"])
      made.push((await human("POST", "/api/tasks", { title: `【MW1757${plan}】${plan}の${step}`, status: "todo", assigneeType: "human", steps: ["始める"] })).task.id);

  const open = async (width, height, scheme = "light", path = "/") => {
    const small = width < 800;
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scheme, hasTouch: small, isMobile: small, timezoneId: "Asia/Tokyo" });
    const [name, ...v] = cookie.split("=");
    await ctx.addCookies([{ name, value: v.join("="), url: B }]);
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(`${B}${path}`);
    await p.waitForSelector(".view-title");
    return p;
  };
  const win = ".map-window";
  const shown = (p) => p.locator(`${win} .map-branch`).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  const gone = (p, sel = win) => p.locator(sel).waitFor({ state: "detached", timeout: 8000 }).then(() => true, () => false);
  const at = (p) => new URL(p.url()).pathname;
  const settle = (p) => p.waitForTimeout(1600);

  // ---- スマホ(390)。ホームのリンクから ----
  const p = await open(390, 844);
  const link = p.locator(".page-header .header-link", { hasText: "頭の地図" });
  await link.waitFor({ timeout: 15_000 });
  await p.evaluate(() => scrollTo(0, 40));
  const before = await p.evaluate(() => scrollY);
  await link.tap();
  check("ホームの「頭の地図」で、画面を移らずに窓が開く", (await shown(p)) && at(p) === "/", at(p));
  const desk = p.locator(`${win} .map-branch`, { hasText: "MW1757机" });
  await desk.scrollIntoViewIfNeeded();
  await desk.locator(".map-branch-head").tap();
  await p.screenshot({ path: `${SP}/mw1757-phone.png` });
  const spot = await p.evaluate(() => document.querySelector(".map-overlay").scrollTop);
  check("下へ送っても、題名と × が上に残る", await p.evaluate(() => {
    const [n, x] = [".map-window-name", ".map-window .modal-close"].map((s) => document.querySelector(s).getBoundingClientRect());
    return document.querySelector(".map-overlay").scrollTop > 50 && n.top >= 0 && n.bottom < 80 && x.top >= 0 && x.bottom < 80 && n.width > 0;
  }));
  await settle(p);
  await desk.locator(".map-leaf").first().tap();
  check("タスクを押すと、タスクの窓が上に重なる", await p.locator(".task-modal .title-input").waitFor({ timeout: 10_000 }).then(() => true, () => false));
  check("押す所は、タスクの窓の側に届く", await p.evaluate(() => !!document.elementFromPoint(195, 400)?.closest(".task-modal")));
  await p.locator(".task-modal .modal-close").tap();
  await gone(p, ".task-modal");
  check("タスクを閉じると、地図の開いた所と送った所に戻る", (await desk.locator(".map-branch-body").isVisible()) && Math.abs((await p.evaluate(() => document.querySelector(".map-overlay").scrollTop)) - spot) < 3);
  check("地図の窓が残る間は、後ろの画面を送らない", (await p.evaluate(() => document.body.style.overflow)) === "hidden");
  await settle(p);
  await p.locator(`${win} .modal-close`).tap();
  check("× で閉じると、ホームの元の所に戻る", (await gone(p)) && Math.abs((await p.evaluate(() => scrollY)) - before) < 3 && (await p.evaluate(() => document.body.style.overflow)) === "");

  // ---- スマホ。AI の画面から、メニューで ----
  await p.goto(`${B}/ai`);
  await p.waitForSelector(".view-title");
  await p.locator(".mobile-nav button, .tabbar button").last().tap();
  await p.locator(".sheet-item", { hasText: "頭の地図" }).tap();
  check("AI の画面からも、メニューの「頭の地図」で窓が開く", (await shown(p)) && at(p) === "/ai", at(p));
  await p.locator(`${win} .theme-card-head`).first().tap();
  await p.waitForURL(/\/themes\/.+/, { timeout: 10_000 }).catch(() => {});
  check("窓の中のリンクで別のページへ移ると、窓は閉じる", /^\/themes\/.+/.test(at(p)) && (await gone(p)), at(p));
  await p.context().close();

  // ---- PC ----
  for (const scheme of ["light", "dark"]) {
    const w = await open(1280, 800, scheme);
    await w.locator(".sidebar .nav-item", { hasText: "頭の地図" }).click();
    check(`PC(${scheme}): 左のメニューから、窓で開く`, (await shown(w)) && at(w) === "/", at(w));
    await w.screenshot({ path: `${SP}/mw1757-pc-${scheme}.png` });
    await w.evaluate(() => document.querySelector(".map-window").scrollTo(0, 9999));
    check(`PC(${scheme}): 下へ送っても、× が見える`, await w.evaluate(() => {
      const r = document.querySelector(".map-window .modal-close").getBoundingClientRect();
      return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(".modal-close");
    }));
    const b = w.locator(`${win} .map-branch`, { hasText: "MW1757棚" });
    await b.locator(".map-branch-head").click();
    await b.locator(".map-leaf").first().click();
    await w.waitForSelector(".task-modal .title-input");
    await w.keyboard.press("Escape");
    check(`PC(${scheme}): Escape は、上のタスクの窓だけを閉じる`, (await gone(w, ".task-modal")) && (await w.locator(win).count()) === 1);
    await w.keyboard.press("Escape");
    check(`PC(${scheme}): もう1回の Escape で、地図も閉じる`, await gone(w));
    await w.locator(".sidebar .nav-item", { hasText: "頭の地図" }).click();
    await shown(w);
    await w.mouse.click(4, 400);
    check(`PC(${scheme}): 窓の外側を押すと閉じる`, await gone(w));
    if (scheme === "light") {
      const [tab] = await Promise.all([w.context().waitForEvent("page"), w.locator(".sidebar .nav-item", { hasText: "頭の地図" }).click({ modifiers: ["ControlOrMeta"] })]);
      await tab.waitForURL(/\/themes$/, { timeout: 10_000 }).catch(() => {});
      check("別のタブで開く押し方では、頭の地図のページが開く", new URL(tab.url()).pathname === "/themes" && (await w.locator(win).count()) === 0, tab.url());
      await tab.waitForSelector(".map-branch");
      await tab.locator(".sidebar .nav-item", { hasText: "頭の地図" }).click();
      await tab.waitForTimeout(500);
      check("頭の地図のページにいる時は、窓を重ねない", (await tab.locator(win).count()) === 0);
    }
    await w.context().close();
  }
  for (const scheme of ["light", "dark"]) {
    const s = await open(320, 640, scheme);
    await s.locator(".page-header .header-link", { hasText: "頭の地図" }).tap();
    await shown(s);
    const m = await s.evaluate(() => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      out: [...document.querySelectorAll(".map-window *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 0.5; }).length,
    }));
    check(`320(${scheme})で、横にはみ出さない`, m.page <= 0 && m.out === 0, JSON.stringify(m));
    await s.screenshot({ path: `${SP}/mw1757-320-${scheme}.png` });
    await s.context().close();
  }
} finally {
  for (const id of made) await human("PATCH", `/api/tasks/${id}`, { status: "archived" });
  await browser.close();
}
check("画面の失敗が無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
