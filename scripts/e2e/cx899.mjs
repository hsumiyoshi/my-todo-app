import { chromium } from "playwright-core";
// #899: タスクの詳細を下へ送ると、右上の × と「前へ/次へ」が上へ消え、閉じられなかった。
// 送っても右上に留まり、押せる事を、PC の2列とスマホの1列で確かめる。初めの位置は前と同じ。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const post = async (p, b) => (await fetch(B + p, { method: "POST", headers: H, body: JSON.stringify(b) })).json();

// 説明の長いタスク(左の欄が窓より高くなる)と、並びの次のタスク
const long = Array.from({ length: 60 }, (_, i) => `- CX899 説明の${i + 1}行目`).join("\n");
const a = (await post("/api/tasks", { title: "CX899 長いタスク", status: "todo", description: long })).task;
const b = (await post("/api/tasks", { title: "CX899 次のタスク", status: "todo" })).task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, extra = {}) => {
  const ctx = await browser.newContext({ viewport: vp, ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/todo");
  await p.waitForTimeout(800);
  await p.evaluate(([id, queue]) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id, queue } })), [a.id, [a.id, b.id]]);
  await p.locator(".task-modal .modal-head").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(500);
  return { ctx, p };
};
/** × と「次へ」の位置と、その真ん中を押すと、その物に当たるか */
const tools = (p) =>
  p.evaluate(() => {
    const hit = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), hit: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el };
    };
    return { close: hit(document.querySelector(".task-modal .modal-close")), next: hit(document.querySelector('.task-modal [aria-label="次のタスクへ"]')) };
  });
const scrollDown = (p) => p.evaluate(() => {
  const o = document.querySelector(".modal-overlay");
  o.scrollTop = o.scrollHeight;
  return o.scrollTop;
});

try {
  for (const [name, vp, extra] of [
    ["PC", { width: 1280, height: 900 }, {}],
    ["PC1列", { width: 1000, height: 800 }, {}],
    ["スマホ", { width: 390, height: 844 }, { isMobile: true, hasTouch: true }],
  ]) {
    const { ctx, p } = await open(vp, extra);
    const before = await tools(p);
    const panel = await p.locator(".task-modal").boundingBox();
    // 初めの位置は前と同じ: × は枠の右上(枠の線を入れて、上から13px・右から15px。スマホは線が無く、上から14px・右から14px)
    const top = name === "スマホ" ? 14 : 13;
    check(`1 ${name}: × は前と同じ所`, Math.abs(before.close.y - (panel.y + top)) <= 2 && Math.abs(panel.x + panel.width - (before.close.x + before.close.w) - (name === "スマホ" ? 14 : 15)) <= 2, JSON.stringify({ close: before.close, panel }));
    check(`1 ${name}: × と次へは押せる`, before.close.hit && before.next.hit, JSON.stringify(before));
    const scrolled = await scrollDown(p);
    await p.waitForTimeout(300);
    const after = await tools(p);
    check(`2 ${name}: 下へ送れる(説明が長い)`, scrolled > 200, String(scrolled));
    check(`2 ${name}: 送っても × は窓の中・押せる`, after.close.y >= 0 && after.close.y + after.close.h <= vp.height && after.close.hit, JSON.stringify(after.close));
    check(`2 ${name}: 送っても「次へ」は窓の中・押せる`, after.next.y >= 0 && after.next.hit, JSON.stringify(after.next));
    if (name === "PC") check("2 PC: 2列では、送っても × は動かない", Math.abs(after.close.y - before.close.y) <= 1, `${before.close.y} → ${after.close.y}`);
    if (name === "スマホ") {
      // #906 の A5: 送ると、留めた行の左から下の欄が透けて重なった。行の左の端(前へより左)を指す所が、地の帯になる
      const band = await p.evaluate(() => {
        const nav = document.querySelector(".task-modal .modal-nav").getBoundingClientRect();
        const el = document.elementFromPoint(30, nav.y + nav.height / 2);
        const sheet = document.querySelector(".task-modal");
        return { inTools: !!el?.closest(".modal-tools") || el === sheet, tag: el?.tagName, cls: String(el?.className ?? "").slice(0, 60) };
      });
      check("2 スマホ: 送っても、留めた行の左は地の帯で、下の欄が透けない", band.inTools, JSON.stringify(band));
    }
    await p.screenshot({ path: `${SP}/cx899-${name === "スマホ" ? "phone" : name === "PC" ? "pc" : "pc1"}.png` });
    // 送った後に「次へ」で移れ、× で閉じられる
    await p.locator('.task-modal [aria-label="次のタスクへ"]').click();
    await p.waitForFunction(() => document.querySelector(".task-modal .title-input")?.value === "CX899 次のタスク", null, { timeout: 10_000 }).catch(() => {});
    const moved = await p.locator(".task-modal .title-input").inputValue().catch(() => "");
    check(`3 ${name}: 送った後に「次へ」で移れる`, moved === "CX899 次のタスク" && (await p.locator(".modal-nav-at").textContent()) === "2 / 2", moved);
    await p.locator(".task-modal .modal-close").click();
    await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
    check(`3 ${name}: × で閉じる`, (await p.locator(".modal-overlay").count()) === 0);
    const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`3 ${name}: 横にはみ出さない`, wide <= 0, String(wide));
    await ctx.close();
  }
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
