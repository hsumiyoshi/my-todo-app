import { chromium } from "playwright-core";
// #1936: ブックマークを、アプリのメニューにも出す。scripts/e2e/run.sh から起動する
// - 「直す」で名前を付けると、左のメニューの「頭の地図」の次に出て、別の画面で開く。カードに「メニュー」の印が付く
// - しまうと消え、出すと戻る。名前を空にすると外れる
// - スマホは「メニュー」のシートに出る。iPhone のホーム画面アプリでは、ほかの外のリンクと同じ開き方になる
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const H = { Cookie: login.headers.get("set-cookie").split(";")[0], "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };

const MAP = "https://claude.ai/artifact/mn1936-map";
const OTHER = "https://example.com/mn1936-tool";
const map = (await req("POST", "/api/bookmarks", { title: "MN1936 使う｜枝が増える見本の地図", url: MAP, shelf: "MN1936" })).json.bookmark;
const tool = (await req("POST", "/api/bookmarks", { title: "MN1936 道具", url: OTHER, shelf: "MN1936" })).json.bookmark;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (opts, path, ready, init) => {
  const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...opts });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  if (init) await p.addInitScript(init);
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + path);
  await p.locator(ready).first().waitFor({ timeout: 15_000 });
  return { ctx, p };
};
const gone = (loc) => loc.waitFor({ state: "detached", timeout: 8000 }).then(() => true, () => false);
const seen = (loc) => loc.waitFor({ timeout: 8000 }).then(() => true, () => false);

try {
  // 1. パソコン: 名前を付けると、すぐ左のメニューに出る
  const { ctx, p } = await open({ viewport: { width: 1280, height: 1000 } }, "/bookmarks", ".bm-tile");
  const row = p.locator(".sidebar-nav a.nav-item", { hasText: "マインドマップ" });
  const tile = p.locator(".bm-tile", { hasText: "枝が増える見本の地図" });
  check("1 名前を付ける前は出ない", (await row.count()) === 0);
  await tile.getByRole("button", { name: "直す", exact: true }).click();
  const form = p.locator(".bm-tile.editing");
  await form.getByLabel(/アプリのメニューに出す名前/).fill("マインドマップ");
  await form.getByRole("button", { name: "直す", exact: true }).click();
  check("1 付けると、左のメニューに出る", await seen(row));
  check("1 別の画面で開く", (await row.getAttribute("href")) === MAP && (await row.getAttribute("target")) === "_blank", String(await row.getAttribute("href")));
  const order = await p.locator(".sidebar-nav .nav-item .nav-label").allTextContents();
  check("1 「頭の地図」の次に並ぶ", order.indexOf("マインドマップ") === order.indexOf("頭の地図") + 1, order.join("|"));
  check("1 カードに「メニュー」の印", (await tile.locator(".bm-tag.menu").textContent())?.trim() === "メニュー");
  await p.screenshot({ path: `${SP}/mn1936-pc.png` });

  // 2. しまうと消え、出すと戻る
  await tile.getByRole("button", { name: "しまう", exact: true }).click();
  check("2 しまうと、メニューから消える", await gone(row));
  await p.locator(".bm-shelved summary").click();
  await p.locator(".bm-item", { hasText: "枝が増える見本の地図" }).getByRole("button", { name: "出す", exact: true }).click();
  check("2 出すと戻る", await seen(row));
  await ctx.close();

  // 3. スマホ: 「メニュー」のシートに出る
  await req("PATCH", `/api/bookmarks/${tool.id}`, { menu: "道具の見本" });
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  const sheet = async (opts, init) => {
    const o = await open(opts, "/", ".tabbar-item.status-fab", init);
    await o.p.locator(".tabbar-item.status-fab").click();
    const item = o.p.locator(".sheet-item", { hasText: "マインドマップ" });
    await seen(item);
    return { ...o, item, other: o.p.locator(".sheet-item", { hasText: "道具の見本" }) };
  };
  const a = await sheet(phone);
  check("3 シートに出る", (await a.item.count()) === 1 && (await a.item.getAttribute("href")) === MAP);
  await a.item.scrollIntoViewIfNeeded();
  const box = await a.item.boundingBox();
  check("3 押す所が小さすぎず、1行に収まる", !!box && box.height >= 44 && box.height < 60 && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
  const wide = await a.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("3 横にはみ出さない", wide <= 0, String(wide));
  await a.p.screenshot({ path: `${SP}/mn1936-phone.png` });
  // 押すとシートが閉じ、別の画面が開く(外へは出さず、開こうとした住所だけを見る)
  await a.ctx.route(/claude\.ai/, (r) => r.fulfill({ contentType: "text/html", body: "<title>map</title>" }));
  const [pop] = await Promise.all([a.ctx.waitForEvent("page", { timeout: 8000 }).catch(() => null), a.item.tap()]);
  await pop?.waitForLoadState().catch(() => {});
  check("3 押すと、地図のページが別の画面で開く", pop?.url() === MAP, String(pop?.url()));
  await a.p.bringToFront();
  check("3 シートは閉じる", await gone(a.item));
  check("3 my-todo は、元の画面のまま", new URL(a.p.url()).pathname === "/", a.p.url());
  await a.ctx.close();

  // 4. iPhone のホーム画面アプリ: Claude のページはそのまま、ほかのページは Safari で開く(#900)
  const ios = await sheet(
    { ...phone, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" },
    () => Object.defineProperty(navigator, "standalone", { get: () => true })
  );
  check("4 Claude のページは、そのままの住所", (await ios.item.getAttribute("href")) === MAP, String(await ios.item.getAttribute("href")));
  check("4 ほかのページは、Safari で開く", (await ios.other.getAttribute("href")) === `x-safari-${OTHER}`, String(await ios.other.getAttribute("href")));
  await ios.ctx.close();

  // 5. 名前を空にすると外れる
  const c = await open({ viewport: { width: 1280, height: 1000 } }, "/bookmarks", ".sidebar-nav a.nav-item:has-text('マインドマップ')");
  const tile2 = c.p.locator(".bm-tile", { hasText: "枝が増える見本の地図" });
  await tile2.getByRole("button", { name: "直す", exact: true }).click();
  await c.p.locator(".bm-tile.editing").getByLabel(/アプリのメニューに出す名前/).fill("");
  await c.p.locator(".bm-tile.editing").getByRole("button", { name: "直す", exact: true }).click();
  check("5 空にすると外れる", await gone(c.p.locator(".sidebar-nav a.nav-item", { hasText: "マインドマップ" })));
  check("5 カードの印も消える", await gone(tile2.locator(".bm-tag.menu")));
  await c.ctx.close();
} finally {
  for (const b of [map, tool]) await req("DELETE", `/api/bookmarks/${b.id}`);
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
