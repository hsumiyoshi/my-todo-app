// 見た目の番兵チェックと、主要6画面の画素比較。
// CSS の書き換えで「ルールが黙って効かなくなる」事故(v60 の ＋ボタン崩れ)を、人が気づく前に止める。
//
// 使い方(seed.mjs で台帳を入れたサーバーに対して実行する):
//   UI_CHECK_BASE=http://127.0.0.1:4024 UI_CHECK_PASSWORD=... node scripts/ui-check/check.mjs
//   … --update を付けると、今回のスクショを基準画像として保存する
//
// 画素比較は「同じ日に、同じ台帳で、変更の前後を比べる」用途に限る。
// 台帳の日付は投入日からの相対なので、日をまたぐと基準画像を撮り直す必要がある。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import { chromium } from "playwright-core";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, "../..");
const BASE = process.env.UI_CHECK_BASE ?? "http://127.0.0.1:3000";
const PASSWORD = process.env.UI_CHECK_PASSWORD ?? "";
const CHROMIUM = process.env.CHROMIUM_PATH ?? (fs.existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
const UPDATE = process.argv.includes("--update");
/** 画素比較で許す差分の割合。相対時刻(「3分前」など)の揺れを吸収する */
const TOLERANCE = Number(process.env.UI_CHECK_TOLERANCE ?? 0.004);
const OUT = path.join(DIR, "out");
const BASELINE = path.join(DIR, "baseline");
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(BASELINE, { recursive: true });

let failures = 0;
const check = (name, ok, info = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${info ? ` ${info}` : ""}`);
};

/* ===== 1. CSS の構造: 壊れたセレクタ・ルール内のルール ===== */

const cssText = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");
const cssRoot = postcss.parse(cssText);
const broken = [];
const cssClasses = new Set();
cssRoot.walkRules((r) => {
  if (/[@{}]/.test(r.selector) || r.selector.trim().endsWith(",") || r.parent.type === "rule") {
    broken.push(`${r.source.start.line}: ${r.selector.slice(0, 50).replace(/\n/g, " ")}`);
  }
  for (const m of r.selector.matchAll(/\.([a-zA-Z][\w-]*)/g)) cssClasses.add(m[1]);
});
check("css: セレクタとネストが壊れていない", broken.length === 0, broken.join(" | "));

/**
 * CSS を持たない(または意図的に持たない)クラス。JS のフックや状態名として使うもの。
 * ここに無いクラスが DOM に現れたら、CSS の書き換えでルールが消えた疑いがある
 */
const NO_STYLE_OK = new Set(
  (process.env.UI_CHECK_NO_STYLE_OK ?? "").split(",").filter(Boolean).concat([
    "row-wrap",
    "sheet-push",
    "brand-name",
    "stats-link",
    "nav-tag",
    "attention-bell",
    "timeline-main",
    "current",
    "on",
    "active",
    "open",
    "collapsed",
    "struck",
    "error",
    "question",
    "reminder",
    "review",
    "primary",
    "danger",
    "small",
    "today",
    "overdue",
    "tomorrow",
    "anytime",
    "week",
    "nextweek",
    "later",
    "waiting",
  ])
);

async function unknownClasses(page) {
  const classes = await page.evaluate(() => {
    const set = new Set();
    for (const el of document.querySelectorAll("body [class]")) {
      if (el.closest("svg")) continue;
      for (const c of el.classList) set.add(c);
    }
    return [...set];
  });
  return classes.filter((c) => !cssClasses.has(c) && !NO_STYLE_OK.has(c) && !c.startsWith("__"));
}

/* ===== 2. 画面ごとの番兵 ===== */

const browser = await chromium.launch({ executablePath: CHROMIUM });

const CONTEXTS = {
  mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
  small: { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  laptop: { viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1 },
};

async function newContext(kind, extra = {}) {
  const ctx = await browser.newContext({ ...CONTEXTS[kind], ...extra });
  const res = await ctx.request.post(`${BASE}/api/login`, { data: { password: PASSWORD } });
  if (!res.ok()) throw new Error(`login failed: ${res.status()}`);
  return ctx;
}

/** 開いたページの共通チェック: 横スクロールが出ていない・ハイドレーション不一致がない・未定義クラスがない */
async function open(ctx, url, label) {
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error" && /hydrat|#418|#423|#425/i.test(m.text())) errors.push(m.text().slice(0, 120));
  });
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 120)));
  await page.goto(`${BASE}${url}`);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(700);
  const { sw, iw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  check(`${label}: 横スクロールが出ない`, sw <= iw, `scrollWidth=${sw} innerWidth=${iw}`);
  check(`${label}: ハイドレーション・実行時エラーがない`, errors.length === 0, errors.join(" | "));
  const unknown = await unknownClasses(page);
  check(`${label}: DOM のクラスが CSS に定義されている`, unknown.length === 0, unknown.join(" "));
  return page;
}

const style = (loc, props) =>
  loc.evaluate((el, ps) => {
    const c = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { ...Object.fromEntries(ps.map((p) => [p, c.getPropertyValue(p)])), top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  }, props);

/**
 * 要素の文字色の実効コントラスト(祖先の opacity を掛け、ページの背景と混ぜた色で測る)。
 * 色だけ見ると、控えめ表示の opacity で赤が薄まっても気づけない(7回目)
 */
const effectiveContrast = (loc) =>
  loc.evaluateAll((els) => {
    const rgb = (s) => (s.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]) => {
      const f = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const bgOf = (el) => {
      for (let e = el; e; e = e.parentElement) {
        const c = rgb(getComputedStyle(e).backgroundColor);
        if (c.length >= 3 && (c[3] === undefined || c[3] > 0.5)) return c.slice(0, 3);
      }
      return [255, 255, 255];
    };
    return els.map((el) => {
      let alpha = 1;
      for (let e = el; e; e = e.parentElement) alpha *= Number(getComputedStyle(e).opacity);
      const fg = rgb(getComputedStyle(el).color);
      const bg = bgOf(el);
      const mixed = [0, 1, 2].map((i) => fg[i] * alpha + bg[i] * (1 - alpha));
      const [a, b] = [lum(mixed), lum(bg)].sort((x, y) => y - x);
      return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100;
    });
  });

/** 2つの矩形が重なるか */
const overlaps = (a, b) => !!a && !!b && !(a.y + a.height <= b.y || b.y + b.height <= a.y || a.x + a.width <= b.x || b.x + b.width <= a.x);

/** CDP のタッチで長押しする(Playwright の tap は長押しを作れない) */
async function longPress(page, loc, ms = 650) {
  const box = await loc.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(ms);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(300);
}

const shots = [];
async function shot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled", caret: "hide" });
  shots.push(name);
}

// ---- モバイル ----
{
  const ctx = await newContext("mobile");

  // ホーム: 右下の＋ボタン・インライン入力の非表示・グループ見出しの高さ
  const home = await open(ctx, "/", "mobile home");
  const fab = await style(home.locator(".add-fab"), ["position", "display", "width", "border-radius"]);
  check(
    "mobile home: ＋ボタンが右下に固定された丸",
    fab.position === "fixed" && fab.display !== "none" && fab.width === "56px" && fab["border-radius"] === "50%" && fab.right > 390 - 40 && fab.bottom > 844 - 120,
    JSON.stringify(fab)
  );
  check("mobile home: 上部の入力欄は隠れている", !(await home.locator(".quick-add-wrap").first().isVisible().catch(() => false)));
  const head = await home.locator("button.horizon-head").first().boundingBox();
  check("mobile home: グループ見出しが指で押せる高さ", head && head.height >= 40, `h=${head?.height}`);
  await shot(home, "home");

  // 行の先頭: ○ と #番号 だけにして、タイトルを左に寄せる(優先度・コピーで書き出しがずれない)
  const lead = await home.locator(".horizon-group .row .row-title").evaluateAll((els) =>
    els.map((e) => Math.round(e.getBoundingClientRect().left - e.closest(".row").getBoundingClientRect().left))
  );
  check("mobile home: タイトルの書き出しが行頭から100px以内で揃う", lead.length > 0 && Math.max(...lead) <= 100 && Math.max(...lead) - Math.min(...lead) <= 2, JSON.stringify([...new Set(lead)]));

  // 締切超過の赤: 担当(人間/AI)に関係なく同じ色。控えめ表示が意味の色を上書きしない(6回目で混入)
  const overdueColors = await home
    .locator(".horizon-group .row.overdue-row .row-title")
    .evaluateAll((els) => [...new Set(els.map((e) => getComputedStyle(e).color))]);
  check("mobile home: 締切超過のタイトルは全行同じ色(AI行も赤)", overdueColors.length === 1, JSON.stringify(overdueColors));
  const contrasts = await effectiveContrast(home.locator(".horizon-group .row.overdue-row .row-title"));
  check("mobile home: 締切超過のタイトルは薄めても実効コントラスト3.0以上", contrasts.length > 0 && Math.min(...contrasts) >= 3, JSON.stringify(contrasts));
  // 小さな意味の文字(優先度・持ち越しの予定・停滞の見出し)も3.0以上(P1 が 2.0 だった。8回目)
  for (const [sel, label] of [
    [".horizon-group .prio-chip", "優先度"],
    [".horizon-group .meta-date.carried", "持ち越しの予定"],
    [".radar-label", "停滞の見出し"],
  ]) {
    const cs = await effectiveContrast(home.locator(sel));
    check(`mobile home: ${label}の実効コントラスト3.0以上`, cs.length > 0 && Math.min(...cs) >= 3, JSON.stringify([...new Set(cs)]));
  }
  // 行頭の ○ と #番号 の縦位置: 中心が3px以内で揃う(○だけ上下にずれて見えた。7回目)
  const leadGap = await home.locator(".horizon-group .row").evaluateAll((rows) =>
    rows
      .map((r) => {
        const a = r.querySelector(".status-btn")?.getBoundingClientRect();
        const b = r.querySelector(".task-id")?.getBoundingClientRect();
        return a && b ? Math.round(Math.abs(a.top + a.height / 2 - (b.top + b.height / 2))) : null;
      })
      .filter((x) => x !== null)
  );
  check("mobile home: 行頭の ○ と #番号 の中心が3px以内", leadGap.length > 0 && Math.max(...leadGap) <= 3, JSON.stringify([...new Set(leadGap)]));
  // 親の番号(↳ #12)は行末で割らない
  const parentLines = await home.locator(".parent-ref").evaluateAll((els) => els.map((e) => e.getClientRects().length));
  check("mobile home: 親の番号(↳ #n)が1行に収まる", parentLines.every((n) => n === 1), JSON.stringify(parentLines));

  // トーストと質問の箱: 取り消しトーストが出ている時に箱を開いても、選択肢に重ならない
  await home.evaluate(() =>
    window.dispatchEvent(new CustomEvent("todo:toast", { detail: { text: "番兵", action: { label: "取り消す", run: () => {} } } }))
  );
  await home.locator(".attention-bell .bell-btn").tap();
  await home.waitForTimeout(700);
  const tb = await home.locator(".app-toasts").boundingBox();
  const pb = await home.locator(".attention-pop").boundingBox();
  check("mobile bell: トーストが質問の箱に重ならない", tb && pb && (tb.y + tb.height <= pb.y || tb.y >= pb.y + pb.height), JSON.stringify({ tb, pb }));
  // キーボード表示中は箱がその上に上がる
  await home.evaluate(() => document.documentElement.style.setProperty("--kb-inset", "300px"));
  await home.waitForTimeout(200);
  const pk = await home.locator(".attention-pop").boundingBox();
  check("mobile bell: キーボード表示中は箱が持ち上がる", pk && pk.y + pk.height <= 844 - 300, JSON.stringify(pk));
  await home.evaluate(() => document.documentElement.style.removeProperty("--kb-inset"));
  await home.touchscreen.tap(200, 70);
  await home.waitForTimeout(400);

  // ベル: 画面下に出し、外側タップは閉じるだけで下の行を開かない
  await home.locator(".attention-bell .bell-btn").tap();
  await home.waitForTimeout(300);
  check("mobile bell: 開くと背景がある", (await home.locator(".bell-backdrop").count()) === 1);
  const pop = await home.locator(".attention-pop").boundingBox();
  check("mobile bell: 質問の箱が画面下に付く", pop && pop.y + pop.height >= 844 - 20, JSON.stringify(pop));
  await home.touchscreen.tap(200, 70);
  await home.waitForTimeout(400);
  check(
    "mobile bell: 外側タップで閉じ、行のモーダルは開かない",
    (await home.locator(".bell-backdrop").count()) === 0 && (await home.locator(".modal-panel").count()) === 0
  );

  // 追加モーダル: 画面下端に出る
  await home.locator(".add-fab").tap();
  await home.waitForSelector(".mqa-modal");
  const mb = await home.locator(".mqa-modal").boundingBox();
  check("mobile add: モーダルが下端に付く", Math.abs(mb.y + mb.height - 844) <= 1, JSON.stringify(mb));
  // 開くアニメーションとボタンの状態(入力の有無で変わる)が落ち着くのを待つ
  await home.waitForTimeout(500);
  await shot(home, "add-modal");
  await home.keyboard.press("Escape");
  await home.waitForTimeout(300);
  if (await home.locator(".mqa-modal").count()) await home.locator(".mqa-overlay").click({ position: { x: 10, y: 10 } });
  await home.close();

  // 長押しシート: 画面下に固定。デスクトップのポップオーバーとは別物
  const sheetPage = await open(ctx, "/", "mobile sheet");
  await longPress(sheetPage, sheetPage.locator(".horizon-group .status-btn").first());
  const sheet = sheetPage.locator(".status-sheet");
  check("mobile sheet: 長押しでシートが開く", (await sheet.count()) === 1);
  if (await sheet.count()) {
    const st = await style(sheet, ["position"]);
    // シートは左右と下に8px余白を取る浮いたカード
    check("mobile sheet: 画面下に固定", st.position === "fixed" && st.bottom >= 844 - 16, JSON.stringify(st));
    await shot(sheetPage, "sheet");
    // 取り消しトーストはシートに重ならず、シートより手前に出る(押せる)
    await sheetPage.evaluate(() =>
      window.dispatchEvent(new CustomEvent("todo:toast", { detail: { text: "番兵", action: { label: "取り消す", run: () => {} } } }))
    );
    await sheetPage.waitForTimeout(500);
    const tb = await sheetPage.locator(".app-toasts").boundingBox();
    const sb = await sheet.boundingBox();
    const onTop = await sheetPage.evaluate(() => {
      const r = document.querySelector(".app-toasts")?.getBoundingClientRect();
      if (!r) return false;
      return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".app-toasts");
    });
    check("mobile sheet: トーストがシートに重ならず押せる", !overlaps(tb, sb) && onTop, JSON.stringify({ tb, sb, onTop }));
    // 待ちは「誰を待つ?」を聞いてから移す。空のままでは移さない
    await sheet.locator(".status-more-item", { hasText: "待ちにする" }).tap();
    await sheetPage.waitForTimeout(300);
    const who = sheet.locator(".status-sheet-who input");
    check("mobile sheet: 他者待ちを選ぶと待ち相手の入力欄が出る", (await who.count()) === 1);
    if (await who.count()) {
      check("mobile sheet: 待ち相手が空なら「移す」は押せない", await sheet.locator(".status-sheet-who button[type=submit]").isDisabled());
      const lb = await style(sheet.locator(".status-sheet-who-label"), ["text-align"]);
      check("mobile sheet: 入力欄の見出しは左寄せ", lb["text-align"] === "left" || lb["text-align"] === "start", JSON.stringify(lb));
    }
  }
  await sheetPage.close();

  // タスク詳細のコメント入力: 画面下に固定せず、フォーカスで見える位置へスクロールする。
  // 固定表示は iOS でキーボードの高さの計測がずれ、浮いた入力補助バーにも隠れた(v67)
  const detail = await open(ctx, "/", "mobile detail");
  await detail.locator(".horizon-group .row .row-title").first().tap();
  await detail.waitForSelector(".modal-panel .comment-box textarea");
  const ta = detail.locator(".modal-panel .comment-box textarea");
  await ta.focus();
  await detail.waitForTimeout(900);
  const composer = await detail.evaluate(() => {
    const box = document.querySelector(".modal-panel .comment-box");
    const r = box.querySelector("textarea").getBoundingClientRect();
    return { position: getComputedStyle(box).position, top: Math.round(r.top), bottom: Math.round(r.bottom), ih: innerHeight };
  });
  // 見える範囲の中ほど(上から25〜60%)に来れば、iOS の浮いた入力補助バー(^ ∨ ✓)にも隠れない。
  // 入力中は下に余白を足すので、ページの最後の方の欄でも中ほどまで送れる
  const mid = (composer.top + composer.bottom) / 2;
  check(
    "mobile detail: コメント入力欄は固定せず、フォーカスで画面の中ほどへ来る",
    composer.position !== "fixed" && mid >= composer.ih * 0.25 && mid <= composer.ih * 0.6,
    JSON.stringify(composer)
  );
  await detail.close();

  // 検収: 承認ボタンの文字も読める濃さ(緑の文字だけで2.9だった。8回目)
  const review = await open(ctx, "/review", "mobile review");
  const ap = await effectiveContrast(review.locator(".btn.approve"));
  check("mobile review: 承認ボタンの実効コントラスト3.0以上", ap.length > 0 && Math.min(...ap) >= 3, JSON.stringify([...new Set(ap)]));
  await shot(review, "review");
  await review.close();

  // 週次レビュー(手順2): 判断バーが画面下に固定
  const weekly = await open(ctx, "/weekly?step=1", "mobile weekly");
  const bar = weekly.locator(".weekly-card .weekly-actions");
  if (await bar.count()) {
    const st = await style(bar, ["position"]);
    check("mobile weekly: 判断バーが画面下に固定", st.position === "fixed" && st.bottom <= 844, JSON.stringify(st));
  }
  await shot(weekly, "weekly");
  await weekly.close();

  // Inbox整理: トーストが判断バーを隠さない
  const proc = await open(ctx, "/process", "mobile process");
  const pbar = proc.locator(".process-actions");
  if (await pbar.count()) {
    await proc.evaluate(() =>
      window.dispatchEvent(new CustomEvent("todo:toast", { detail: { text: "番兵チェックのトースト" } }))
    );
    await proc.waitForTimeout(300);
    const t = await style(proc.locator(".app-toasts"), ["position"]);
    const b = await style(pbar, ["position"]);
    check("mobile process: トーストが判断バーより上に出る", t.bottom <= b.top, `toast.bottom=${t.bottom} bar.top=${b.top}`);
    // 失敗のトーストは画面上部に出す(判断バー・質問の箱と競らない)
    await proc.evaluate(() =>
      window.dispatchEvent(new CustomEvent("todo:toast", { detail: { text: "番兵の失敗", tone: "error" } }))
    );
    await proc.waitForTimeout(300);
    const et = await proc.locator(".app-toasts.top").boundingBox();
    check("mobile process: 失敗のトーストは画面上部に出る", et && et.y < 844 / 3, JSON.stringify(et));
  }
  await proc.close();

  // 統計: 横に長いグラフは右端(今日)から見せる
  const stats = await open(ctx, "/stats", "mobile stats");
  const sc = await stats.locator(".chart-wrap").first().evaluate((e) => ({ sl: e.scrollLeft, sw: e.scrollWidth, cw: e.clientWidth }));
  check("mobile stats: グラフが右端から見える", sc.sw <= sc.cw || sc.sl + sc.cw >= sc.sw - 2, JSON.stringify(sc));
  // 凡例と縦軸は横スクロールの外にあり、画面内に見える(右端へ寄せた時に左へ流れていた。8回目)
  const legend = await stats.locator(".viz-legend").first().boundingBox();
  const axis = await stats.locator(".chart-axis").first().boundingBox();
  check("mobile stats: 凡例と縦軸が画面内に見える", legend && axis && legend.x >= 0 && axis.x >= 0 && legend.x + legend.width <= 390, JSON.stringify({ legend, axis }));
  await shot(stats, "stats");
  await stats.close();

  // 一覧(/todo)も行の先頭はホームと同じ
  const todo = await open(ctx, "/todo", "mobile todo");
  const lead2 = await todo.locator(".row .row-title").evaluateAll((els) =>
    els.map((e) => Math.round(e.getBoundingClientRect().left - e.closest(".row").getBoundingClientRect().left))
  );
  check("mobile todo: タイトルの書き出しが行頭から100px以内", lead2.length > 0 && Math.max(...lead2) <= 100, JSON.stringify([...new Set(lead2)]));
  await todo.close();

  // メニューシート: 主要画面が開いた瞬間に全部見える
  const nav = await open(ctx, "/", "mobile nav");
  await nav.locator(".view-fab, .status-fab").first().tap();
  await nav.waitForTimeout(400);
  const statsItem = await nav.locator(".sheet .sheet-item", { hasText: "統計" }).boundingBox();
  check("mobile nav: 「統計」がスクロールなしで見える", statsItem && statsItem.y + statsItem.height <= 844, JSON.stringify(statsItem));
  // 項目名の書き出しが揃う(「検索」だけ中央に寄っていた。7回目)
  const labelLefts = await nav.locator(".sheet .sheet-item .sheet-label").evaluateAll((els) =>
    els.map((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      return Math.round(range.getBoundingClientRect().left - e.closest(".sheet-item").getBoundingClientRect().left);
    })
  );
  check("mobile nav: シートの項目名の書き出しが揃う", labelLefts.length > 0 && Math.max(...labelLefts) - Math.min(...labelLefts) <= 2, JSON.stringify([...new Set(labelLefts)]));
  await nav.close();

  // タイムライン: 6時から見せる
  const tl = await open(ctx, "/timeline", "mobile timeline");
  const top = await tl.locator(".timeline-scroll").evaluate((e) => e.scrollTop);
  check("mobile timeline: 朝6時付近から見える", top > 100, `scrollTop=${top}`);
  await tl.close();

  await ctx.close();
}

// ---- 小さい画面(375x667): Inbox整理の入力中は判断バーが入力欄を隠さない ----
{
  const ctx = await newContext("small");
  const proc = await open(ctx, "/process", "small process");
  // 受け入れ条件の欄は「AIへ」を押した時だけ出る(8回目)。入力欄の位置を見るために開く
  check("small process: 条件付きの入力欄は最初は出ない", (await proc.locator(".process-fields").count()) === 0);
  await proc.locator(".process-actions .btn", { hasText: "AIへ" }).tap();
  await proc.waitForTimeout(300);
  const ta = proc.locator(".process-fields textarea");
  check("small process: 「AIへ」で受け入れ条件の欄が出る", (await ta.count()) === 1);
  if (await ta.count()) {
    await ta.tap();
    await proc.waitForTimeout(400);
    const bar = await proc.locator(".process-actions").boundingBox();
    const field = await ta.boundingBox();
    check("small process: 入力中は判断バーが1段になる", bar && bar.height <= 70, JSON.stringify(bar));
    check("small process: 判断バーが入力欄に重ならない", bar && field && (bar.y >= field.y + field.height || bar.y + bar.height <= field.y), JSON.stringify({ bar, field }));
    // キーボード(300px)が出ても、最下段の入力欄はバーより上に出せる(本文の下余白が足りる)
    await proc.evaluate(() => document.documentElement.style.setProperty("--kb-inset", "300px"));
    await proc.locator(".process-title").focus();
    await proc.waitForTimeout(200);
    await ta.focus();
    await proc.waitForTimeout(900);
    const bar2 = await proc.locator(".process-actions").boundingBox();
    const field2 = await ta.boundingBox();
    check("small process: キーボード表示中も入力欄がバーより上に出る", bar2 && field2 && field2.y + field2.height <= bar2.y, JSON.stringify({ bar2, field2 }));
    await proc.evaluate(() => document.documentElement.style.removeProperty("--kb-inset"));
    // 長いタイトルは折り返して全文が見える(横にはみ出さない)
    const title = await proc.locator(".process-title").evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, tag: e.tagName }));
    check("small process: タイトルの全文が横にはみ出さない", title.sw <= title.cw + 1, JSON.stringify(title));
  }
  // メニューシート: 375x667 でも全項目がスクロールなしで収まる
  const nav = await open(ctx, "/", "small nav");
  await nav.locator(".status-fab").tap();
  await nav.waitForTimeout(400);
  const sh = await nav.locator(".sheet").evaluate((e) => ({ sh: e.scrollHeight, ch: e.clientHeight }));
  check("small nav: メニューシートが1画面に収まる", sh.sh <= sh.ch + 1, JSON.stringify(sh));
  // 週次の手順帯は1段
  const wk = await open(ctx, "/weekly?step=1", "small weekly");
  const stepTops = await wk.locator(".weekly-steps li").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  const titleLines = await wk.locator(".weekly-steps li.current .weekly-step-title").evaluate((e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight || "16")));
  check("small weekly: 手順帯が1段で、今の手順名も1行", new Set(stepTops).size === 1 && titleLines <= 1, JSON.stringify({ stepTops, titleLines }));
  await ctx.close();
}

// ---- ダークモード: 未定義クラス・横スクロール・画素比較 ----
{
  const ctx = await newContext("mobile", { colorScheme: "dark" });
  const home = await open(ctx, "/", "dark home");
  await shot(home, "dark-home");
  await ctx.close();
}

// ---- ノートPC幅(1024px): 長いタイトルで行が割れない ----
{
  const ctx = await newContext("laptop");
  const home = await open(ctx, "/", "laptop home");
  const tall = await home.locator(".horizon-group .row").evaluateAll((rows) =>
    rows
      .filter((r) => (r.querySelector(".row-title")?.textContent ?? "").length >= 40)
      .map((r) => Math.round(r.getBoundingClientRect().height))
  );
  check("laptop home: 長いタイトルの行が2段以内(高さ64px以下)", tall.every((h) => h <= 64), JSON.stringify(tall));
  // 週次の手順帯: 1024px でも1段(折り返して2段になっていた。7回目)
  const wk = await open(ctx, "/weekly?step=1", "laptop weekly");
  const tops = await wk.locator(".weekly-steps li").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  check("laptop weekly: 手順帯が1段", tops.length > 0 && new Set(tops).size === 1, JSON.stringify(tops));
  await ctx.close();
}

// ---- 取り消しの整合: 予定変更を取り消したら、取り消しも記録する(📅) ----
{
  const ctx = await newContext("desktop");
  // ctx.request は画面のクッキーを送らないことがあり、以前は 401 の空応答で常に合格していた。
  // ログインの応答からクッキーを取り、API へ明示して送る
  const login = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const api = async (p) => {
    const r = await fetch(`${BASE}${p}`, { headers: { cookie } });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`);
  await page.waitForTimeout(800);
  const row = page.locator(".horizon-group .row.overdue-row").first();
  check("undo: 台帳に締切超過の行がある(番兵の前提)", (await row.count()) > 0);
  if (await row.count()) {
    const seq = Number((await row.locator(".task-id").textContent())?.replace("#", ""));
    await row.hover();
    await row.locator(".resched button", { hasText: "明日" }).click();
    await page.waitForTimeout(500);
    await page.locator(".app-toast .ghost-btn", { hasText: "取り消す" }).click();
    await page.waitForTimeout(1500);
    const list = await api(`/api/tasks?view=horizon`);
    const task = (list.json?.tasks ?? []).find((t) => t.seq === seq);
    const detail = task ? await api(`/api/tasks/${task.id}`) : null;
    check("undo: 対象のタスクを API で読める(空の応答で合格にしない)", list.status === 200 && !!task && detail?.status === 200, `list=${list.status} seq=${seq} found=${!!task}`);
    // 8回目以降: 変更と取り消しの両方を台帳が記録する。最新の📅記録が取り消しなら、履歴と実際の締切が食い違わない
    const notes = (detail?.json?.activity ?? [])
      .filter((a) => a.action === "comment" && String(a.detail).includes("📅"))
      .map((a) => JSON.parse(a.detail).text);
    check("undo: 予定変更を取り消すと、最新の📅記録は取り消し", (notes[0] ?? "").includes("取り消した"), `seq=${seq} notes=${JSON.stringify(notes)}`);
  }
  await ctx.close();
}

// ---- デスクトップ ----
{
  const ctx = await newContext("desktop");
  const home = await open(ctx, "/", "desktop home");
  check("desktop home: ＋ボタンは出さない", !(await home.locator(".add-fab").isVisible().catch(() => false)));
  await home.locator(".horizon-group .status-btn").first().click();
  await home.waitForTimeout(200);
  check(
    "desktop home: 丸ボタンは小さなポップオーバー(シートと背景を出さない)",
    (await home.locator(".popover").count()) === 1 && (await home.locator(".status-sheet-backdrop").count()) === 0
  );
  await home.keyboard.press("Escape");
  await home.close();
  for (const [url, label] of [
    ["/review", "desktop review"],
    ["/weekly", "desktop weekly"],
    ["/stats", "desktop stats"],
    ["/process", "desktop process"],
    ["/timeline", "desktop timeline"],
    ["/login", "desktop login"],
  ]) {
    const p = await open(ctx, url, label);
    await p.close();
  }
  await ctx.close();
}

/* ===== 3. 主要6画面の画素比較 ===== */

const cmpPage = await (await browser.newContext()).newPage();
async function diff(name) {
  const cur = path.join(OUT, `${name}.png`);
  const base = path.join(BASELINE, `${name}.png`);
  if (UPDATE || !fs.existsSync(base)) {
    fs.copyFileSync(cur, base);
    console.log(`BASE ${name}: 基準画像を保存した`);
    return;
  }
  const res = await cmpPage.evaluate(
    async ([a, b]) => {
      const load = (src) =>
        new Promise((ok, ng) => {
          const img = new Image();
          img.onload = () => ok(img);
          img.onerror = ng;
          img.src = `data:image/png;base64,${src}`;
        });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      if (ia.width !== ib.width || ia.height !== ib.height) {
        return { size: `${ia.width}x${ia.height} → ${ib.width}x${ib.height}` };
      }
      const c = document.createElement("canvas");
      c.width = ia.width;
      c.height = ia.height;
      const x = c.getContext("2d");
      x.drawImage(ia, 0, 0);
      const da = x.getImageData(0, 0, c.width, c.height).data;
      x.clearRect(0, 0, c.width, c.height);
      x.drawImage(ib, 0, 0);
      const db = x.getImageData(0, 0, c.width, c.height).data;
      const out = x.createImageData(c.width, c.height);
      let changed = 0;
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
        if (d > 48) {
          changed++;
          out.data[i] = 230;
          out.data[i + 3] = 255;
        } else {
          const g = (db[i] + db[i + 1] + db[i + 2]) / 3;
          out.data[i] = out.data[i + 1] = out.data[i + 2] = g;
          out.data[i + 3] = 50;
        }
      }
      x.putImageData(out, 0, 0);
      return { ratio: changed / (c.width * c.height), png: c.toDataURL("image/png").split(",")[1] };
    },
    [fs.readFileSync(base).toString("base64"), fs.readFileSync(cur).toString("base64")]
  );
  if (res.size) {
    check(`pixel ${name}: 画面サイズが基準と同じ`, false, res.size);
    return;
  }
  fs.writeFileSync(path.join(OUT, `${name}.diff.png`), Buffer.from(res.png, "base64"));
  check(`pixel ${name}: 基準との差分が許容内`, res.ratio <= TOLERANCE, `${(res.ratio * 100).toFixed(2)}% (diff: out/${name}.diff.png)`);
}
for (const name of shots) await diff(name);

await browser.close();
console.log(failures ? `FAILED ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
