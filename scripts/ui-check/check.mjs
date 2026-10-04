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
    "composing",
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

async function newContext(kind) {
  const ctx = await browser.newContext(
    kind === "mobile"
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }
      : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }
  );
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

  // ベル: 外側タップは閉じるだけで、下の行を開かない
  await home.locator(".attention-bell .bell-btn").tap();
  await home.waitForTimeout(300);
  check("mobile bell: 開くと背景がある", (await home.locator(".bell-backdrop").count()) === 1);
  await home.touchscreen.tap(200, 780);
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
  }
  await sheetPage.close();

  // 検収
  const review = await open(ctx, "/review", "mobile review");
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
  }
  await proc.close();

  // 統計: 横に長いグラフは右端(今日)から見せる
  const stats = await open(ctx, "/stats", "mobile stats");
  const sc = await stats.locator(".chart-wrap").first().evaluate((e) => ({ sl: e.scrollLeft, sw: e.scrollWidth, cw: e.clientWidth }));
  check("mobile stats: グラフが右端から見える", sc.sw <= sc.cw || sc.sl + sc.cw >= sc.sw - 2, JSON.stringify(sc));
  await shot(stats, "stats");
  await stats.close();

  // タイムライン: 6時から見せる
  const tl = await open(ctx, "/timeline", "mobile timeline");
  const top = await tl.locator(".timeline-scroll").evaluate((e) => e.scrollTop);
  check("mobile timeline: 朝6時付近から見える", top > 100, `scrollTop=${top}`);
  await tl.close();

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
