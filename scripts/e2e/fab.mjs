import { chromium } from "playwright-core";
// E2E テスト(リポジトリ外から取り込んだ物)。scripts/e2e/run.sh から起動する。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN / E2E_DB(直接書き換える物だけ)
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  db: process.env.E2E_DB ?? "",
  out: new URL("./out", import.meta.url).pathname,
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
const SP = __E2E.out;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: __E2E.chromium });
for (const scheme of ["light", "dark"]) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: scheme });
  await ctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
  const m = await ctx.newPage();
  await m.goto(`${B}/`);
  await m.waitForTimeout(1200);
  const st = await m.locator(".add-fab").evaluate((e) => { const c = getComputedStyle(e); return { pos: c.position, bg: c.backgroundColor, radius: c.borderRadius, w: c.width }; });
  check(`${scheme}: fab is fixed blue circle`, st.pos === "fixed" && st.radius === "50%" && st.w === "56px" && st.bg !== "rgba(0, 0, 0, 0)", JSON.stringify(st));
  check(`${scheme}: inline quick-add hidden`, !(await m.locator(".quick-add-wrap").first().isVisible()));
  await m.screenshot({ path: `${SP}/fab-${scheme}-home.png` });
  await m.locator(".add-fab").tap();
  await m.waitForSelector(".mqa-modal");
  const mb = await m.locator(".mqa-modal").boundingBox();
  const ov = await m.locator(".mqa-overlay").evaluate((e) => getComputedStyle(e).position);
  check(`${scheme}: modal overlay fixed & modal at bottom`, ov === "fixed" && Math.abs(mb.y + mb.height - 844) <= 1, JSON.stringify(mb));
  check(`${scheme}: chips styled`, (await m.locator(".mqa-chip").first().evaluate((e) => getComputedStyle(e).borderRadius)) !== "0px");
  await m.locator(".mqa-input").fill(`FAB確認${scheme} sched:today`);
  // 詳細はその場で入れる(#281)。詳細の Enter は改行で、追加しない
  await m.locator(".mqa-desc").fill("https://example.com/read-later");
  await m.locator(".mqa-desc").press("Enter");
  await m.locator(".mqa-desc").pressSequentially("あとで読む");
  check(`${scheme}: Enter in description keeps the modal`, (await m.locator(".mqa-modal").count()) === 1);
  await m.screenshot({ path: `${SP}/fab-${scheme}-modal.png` });
  await m.locator(".mqa-input").press("Enter");
  await m.waitForTimeout(800);
  check(`${scheme}: added toast`, (await m.locator(".app-toast", { hasText: "追加しました" }).count()) === 1);
  check(`${scheme}: modal closed`, (await m.locator(".mqa-modal").count()) === 0);
  const found = await (await ctx.request.get(`${B}/api/tasks?q=${encodeURIComponent(`FAB確認${scheme}`)}`, { headers: { Authorization: `Bearer ${__E2E.token}` } })).json();
  const t = found.tasks?.find((x) => x.title === `FAB確認${scheme}`);
  check(`${scheme}: description saved with the task`, t?.description === "https://example.com/read-later\nあとで読む", JSON.stringify(t?.description));
  // 長い題名は、詳細で折り返して全文を出す(1行の入力欄では後ろが切れた。#282)
  if (scheme === "light") {
    const long = "【家族NISA】T6 スイ: 楽天証券の既存の未成年口座にこどもNISAを申し込む";
    const made = await (await ctx.request.post(`${B}/api/tasks`, { data: { title: long, status: "todo" }, headers: { Authorization: `Bearer ${__E2E.token}`, "X-Actor-Id": "claude-code:e2e" } })).json();
    await m.goto(`${B}/tasks/${made.task.id}`);
    await m.waitForSelector(".title-input");
    const box = await m.locator(".title-input").first().evaluate((e) => ({ tag: e.tagName, sw: e.scrollWidth, cw: e.clientWidth, h: e.clientHeight, v: e.value }));
    check("light: long title wraps in detail", box.tag === "TEXTAREA" && box.sw <= box.cw + 1 && box.h > 40 && box.v === long, JSON.stringify(box));
    await m.screenshot({ path: `${SP}/fab-long-title.png` });
  }
  await ctx.close();
}
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
