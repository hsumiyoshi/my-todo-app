import { chromium } from "playwright-core";
// #576: iPhone のホームバーの帯(縦で下 34pt)と、横向きの切り欠き(左右 59pt)を避ける。scripts/e2e/run.sh から起動する
// 帯の高さは Chromium の Emulation.setSafeAreaInsetsOverride で再現する(素の Chromium では env(safe-area-inset-*) が 0)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

/** 帯を再現した画面を開く */
const open = async (viewport, insets) => {
  const ctx = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  if (insets) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
  }
  return { ctx, page, errors };
};
const rect = (page, sel) =>
  page.locator(sel).first().evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) };
  });
/**
 * 帯に入り込んだ部品を並べる。押す物(リンク・ボタン・入力欄)と見出しを見る。
 * - 左右は全部の部品を見る。横に送れる列(チップの並びなど)は、列の枠で切った見えている所だけを見る
 * - 下は、画面に固定して動かない部品だけを見る。流れる中身と、縦に送れる箱の中身は、送れば帯の上へ出る(endBottom で別に確かめる)
 */
const intruders = (page, insets, root = "body") =>
  page.evaluate(
    ([insets, root]) => {
      const W = window.innerWidth;
      const H = window.innerHeight;
      const out = new Set();
      for (const el of document.querySelector(root).querySelectorAll("a, button, input, textarea, select, [role=button], h1, h2, h3, .tabbar-label")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === "hidden") continue;
        let { left, right, top, bottom } = r;
        let fixed = getComputedStyle(el).position === "fixed";
        let scrolls = false;
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const cs = getComputedStyle(p);
          if (cs.position === "fixed") fixed = true;
          if (cs.overflowY === "auto" || cs.overflowY === "scroll") scrolls = true;
          if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
            const pr = p.getBoundingClientRect();
            left = Math.max(left, pr.left);
            right = Math.min(right, pr.right);
            top = Math.max(top, pr.top);
            bottom = Math.min(bottom, pr.bottom);
          }
        }
        if (right <= left || bottom <= top || bottom < 0 || top > H) continue; // 見えていない
        const bad = [];
        if (left < insets.left - 0.5) bad.push(`L${Math.round(left)}`);
        if (right > W - insets.right + 0.5) bad.push(`R${Math.round(W - right)}`);
        if (fixed && !scrolls && bottom > H - insets.bottom + 0.5) bad.push(`B${Math.round(H - bottom)}`);
        if (bad.length) out.add(`${bad.join(",")} ${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} ${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 12)}`);
      }
      return [...out];
    },
    [insets, root],
  );
/** 縦に送れる箱を最後まで送り、中の押す物の一番下の端を返す(帯の上まで送り出せるかを見る) */
const endBottom = (page, scroller) =>
  page.locator(scroller).first().evaluate((box) => {
    box.scrollTo(0, box.scrollHeight);
    const bottoms = [...box.querySelectorAll("a, button, input, textarea, select")].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => Math.round(r.bottom));
    return Math.max(...bottoms);
  });
const settle = (page) => page.waitForTimeout(700);

// --- 縦: ホームバーの帯(下 34)。本番の iPhone の測り値は 画面 430x873 ---
{
  const insets = { top: 0, bottom: 34, left: 0, right: 0 };
  const { ctx, page: m, errors } = await open({ width: 430, height: 873 }, insets);
  await m.goto(`${B}/`);
  await m.locator(".tabbar").waitFor();
  await settle(m);
  const meta = await m.locator('meta[name="viewport"]').getAttribute("content");
  check("the page asks for the whole screen (viewport-fit=cover)", /viewport-fit=cover/.test(meta ?? ""), meta ?? "");
  const bar = await rect(m, ".tabbar");
  check("the tab bar grows by the home bar's band", bar.top === 873 - 52 - 34 && bar.bottom === 873, JSON.stringify(bar));
  const tabs = await m.locator(".tabbar .tabbar-item").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }));
  check("every tab sits above the band", tabs.length === 5 && tabs.every(([, b]) => b <= 873 - 34), JSON.stringify(tabs));
  check("every tab is still at least 44px tall", tabs.every(([t, b]) => b - t >= 44), JSON.stringify(tabs));
  const labels = await m.locator(".tabbar .tabbar-label").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().bottom)));
  check("the tab labels sit above the band", labels.every((b) => b <= 873 - 34), JSON.stringify(labels));
  const add = await rect(m, ".add-fab");
  const cam = await rect(m, ".capture-fab");
  // 本番の測り値(get_viewport_log の fab)と比べる数。帯が 0 の時は 805 だった
  check("the add button rises with the band (bottom 771)", add.bottom === 873 - 34 - 52 - 16, JSON.stringify(add));
  check("the add button floats above the tab bar", add.bottom <= bar.top, JSON.stringify({ add, bar }));
  check("the camera stays above the add button", cam.bottom <= add.top, JSON.stringify({ cam, add }));
  check("nothing fixed sits in the band on the horizon", (await intruders(m, insets)).length === 0, JSON.stringify(await intruders(m, insets)));
  await m.screenshot({ path: `${SP}/sa576-portrait-home.png` });

  // メニューのシート: 最後の行が帯の上に出る
  await m.locator(".tabbar .status-fab").tap();
  await m.locator(".sheet").waitFor();
  await settle(m);
  const lastItem = await endBottom(m, ".sheet");
  check("the last row of the menu sheet sits above the band", lastItem <= 873 - 34, String(lastItem));
  await m.screenshot({ path: `${SP}/sa576-portrait-sheet.png` });
  await m.locator(".sheet-overlay").tap({ position: { x: 215, y: 20 } });
  await m.locator(".sheet").waitFor({ state: "detached" });

  // 追加のモーダル: 中のボタンが帯の上に出る
  await m.locator(".add-fab").tap();
  await m.locator(".mqa-modal").waitFor();
  await settle(m);
  const lastInAdd = await endBottom(m, ".mqa-modal");
  check("the add modal keeps its last button above the band", lastInAdd <= 873 - 34, String(lastInAdd));
  await m.screenshot({ path: `${SP}/sa576-portrait-add.png` });
  await m.keyboard.press("Escape");

  // タイムラインの日・週・月も、タブの上に浮く
  await m.goto(`${B}/timeline`);
  await m.locator(".timeline-modes").first().waitFor();
  await settle(m);
  const modes = await rect(m, ".page-header .seg-control.timeline-modes");
  check("the day/week/month switch floats above the tab bar", modes.bottom <= bar.top, JSON.stringify(modes));

  // Inbox整理の判断ボタンも、タブの上に浮く
  await m.goto(`${B}/process`);
  await m.locator(".process-actions").waitFor();
  await settle(m);
  const actions = await rect(m, ".process-actions");
  check("the process buttons float above the tab bar", actions.bottom <= bar.top, JSON.stringify(actions));
  check("no page errors in portrait", errors.length === 0, errors.join(" | "));
  await ctx.close();
}

// --- 横: 左右の切り欠き(59)と、低い帯(下 21) ---
{
  const insets = { top: 0, bottom: 21, left: 59, right: 59 };
  const { ctx, page: m, errors } = await open({ width: 932, height: 430 }, insets);
  for (const path of ["/", "/todo", "/ai", "/lifelog", "/timeline", "/capture", "/stats", "/suggest", "/voice", "/start", "/process", "/lifeplan", "/bookmarks", "/okaeshi", "/reference"]) {
    await m.goto(`${B}${path}`);
    await m.locator(".tabbar").waitFor();
    await settle(m);
    const bad = await intruders(m, insets);
    check(`sideways ${path}: nothing hides under the notch or the band`, bad.length === 0, JSON.stringify(bad.slice(0, 6)));
  }
  await m.goto(`${B}/todo`);
  await m.locator(".tabbar").waitFor();
  await settle(m);
  const inner = await rect(m, ".content-inner");
  check("sideways: the content keeps clear of both notches", inner.left === 59 && inner.right === 932 - 59, JSON.stringify(inner));
  const bar = await rect(m, ".tabbar");
  check("sideways: the tab bar still paints edge to edge", bar.left === 0 && bar.right === 932, JSON.stringify(bar));
  const add = await rect(m, ".add-fab");
  check("sideways: the add button moves inside the notch", add.left === 59 + 16, JSON.stringify(add));
  await m.screenshot({ path: `${SP}/sa576-landscape-todo.png` });

  // 開く部品も、切り欠きの内側に収まる
  await m.locator(".tabbar .status-fab").tap();
  await m.locator(".sheet").waitFor();
  await settle(m);
  const sheet = await rect(m, ".sheet");
  const overlay = await rect(m, ".sheet-overlay");
  check("sideways: the menu sheet keeps clear of both notches", sheet.left >= 59 && sheet.right <= 932 - 59, JSON.stringify(sheet));
  check("sideways: the dim behind the sheet still covers the whole screen", overlay.left === 0 && overlay.right === 932, JSON.stringify(overlay));
  check("sideways: no row of the sheet hides under a notch", (await intruders(m, insets, ".sheet-overlay")).length === 0, JSON.stringify(await intruders(m, insets, ".sheet-overlay")));
  const lastRow = await endBottom(m, ".sheet");
  check("sideways: the last row of the sheet scrolls above the band", lastRow <= 430 - 21, String(lastRow));
  await m.screenshot({ path: `${SP}/sa576-landscape-sheet.png` });
  await m.locator(".sheet-overlay").tap({ position: { x: 466, y: 10 } });
  await m.locator(".sheet").waitFor({ state: "detached" });

  await m.locator(".add-fab").tap();
  await m.locator(".mqa-modal").waitFor();
  await settle(m);
  check("sideways: the add modal keeps clear of both notches", (await intruders(m, insets, ".mqa-overlay")).length === 0, JSON.stringify(await intruders(m, insets, ".mqa-overlay")));
  await m.keyboard.press("Escape");
  await m.locator(".mqa-modal").waitFor({ state: "detached" });

  await m.locator(".row .row-title").first().tap();
  await m.locator(".modal-panel").waitFor();
  await settle(m);
  const panel = await rect(m, ".modal-panel");
  check("sideways: the task modal keeps clear of both notches", panel.left >= 59 && panel.right <= 932 - 59, JSON.stringify(panel));
  check("sideways: no control of the task modal hides under a notch", (await intruders(m, insets, ".modal-overlay")).length === 0, JSON.stringify((await intruders(m, insets, ".modal-overlay")).slice(0, 6)));
  await m.screenshot({ path: `${SP}/sa576-landscape-task.png` });
  check("no page errors sideways", errors.length === 0, errors.join(" | "));
  await ctx.close();
}

// --- 帯の無い画面(Android・PC・これまでの e2e)は、何も変わらない ---
{
  const { ctx, page: m } = await open({ width: 390, height: 844 }, null);
  await m.goto(`${B}/todo`);
  await m.locator(".tabbar").waitFor();
  await settle(m);
  const inner = await rect(m, ".content-inner");
  const add = await rect(m, ".add-fab");
  const bar = await rect(m, ".tabbar");
  check("without a band the content spans the screen", inner.left === 0 && inner.right === 390, JSON.stringify(inner));
  check("without a band the add button stays 16px from the left", add.left === 16 && add.bottom === 844 - 52 - 16, JSON.stringify(add));
  check("without a band the tab bar is 52px tall", bar.top === 844 - 52 && bar.bottom === 844, JSON.stringify(bar));
  await ctx.close();
}

await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
