import { chromium } from "playwright-core";
// #1512: ホームの一覧で「今日やる」の旗を続けて押すと、上の「今日やる」の欄が伸び、押した行が下の欄から消える。
// その間に一覧が上下にずれ、指の下に別の行が来ていた。直した後は、押した所に次の行が来る。
// スマホは iPhone の Safari と同じく、上の物が伸びた時に画面の位置を合わせる働き(scroll anchoring)を切って試す。PC は Chrome のまま。
// 確かめる事: 同じ所を3回押すと、並んだ3件に旗が付く(スマホは指・PC はマウス)・押すたびに、指の下の旗が次の行の旗になる・
// 上の欄が伸びた分だけ画面が動いた(直さないとずれる場面を試している)・人間が指で動かしたら、合わせるのをやめる
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const now = new Date();
const TODAY = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

const api = (path, init = {}) =>
  fetch(`${B}${path}`, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e", "Content-Type": "application/json", ...(init.headers ?? {}) } }).then((r) => r.json());
const taskOf = async (id) => (await api(`/api/tasks/${id}`)).task;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** 画面の (x, y) の下にある、ホームの一覧の行の id */
const rowAt = (page, x, y) => page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest("[data-hold-row]")?.getAttribute("data-hold-row") ?? null, [x, y]);
/** 行を動かしている箱の、流した量 */
const scrollOf = (page, id) =>
  page.evaluate((rid) => {
    const row = document.querySelector(`[data-hold-row="${rid}"]`);
    for (let p = row?.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const oy = getComputedStyle(p).overflowY;
      if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p.scrollTop;
    }
    return window.scrollY;
  }, id);
const flagCenter = async (page, id) => {
  const box = await page.locator(`[data-hold-row="${id}"] .today-flag`).boundingBox();
  return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
};
const todayHeight = (page) => page.evaluate(() => document.querySelector("section.today-group")?.getBoundingClientRect().height ?? 0);

/**
 * safari: iPhone の Safari のように、上の物が伸びた時に画面の位置を合わせる働き(scroll anchoring)を切る。
 * Chromium は自分で合わせるので、切らないと直す前でもずれない(人間はスマホでずれた)
 */
async function run(label, ctxOpts, press, { safari = false } = {}) {
  // 種: 今日が予定日の、人間の分の Todo を8件(この組だけの言葉で見分ける)
  const tag = `HD1512${label}`;
  const made = [];
  for (let i = 0; i < 8; i++) made.push((await api("/api/tasks", { method: "POST", body: JSON.stringify({ title: `${tag} 行${i + 1}`, status: "todo", assigneeType: "human", scheduledDate: TODAY }) })).task);
  const ctx = await browser.newContext(ctxOpts);
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  if (safari) await p.addInitScript(() => document.addEventListener("DOMContentLoaded", () => {
    const st = document.createElement("style");
    st.textContent = "html, body, * { overflow-anchor: none !important; }";
    document.head.appendChild(st);
  }));
  await p.goto(`${B}/`);
  await p.locator(`[data-hold-row="${made[0].id}"]`).waitFor({ timeout: 15000 });
  check(`${label} 0. 画面の位置を合わせる働き: ${safari ? "切った(Safari と同じ)" : "そのまま(Chrome)"}`, (await p.evaluate(() => getComputedStyle(document.documentElement).overflowAnchor)) === (safari ? "none" : "auto"));
  // 画面の並びの順で、種の行を拾う
  const order = await p.evaluate((t) => Array.from(document.querySelectorAll("[data-hold-row]")).filter((r) => r.textContent?.includes(t)).map((r) => r.getAttribute("data-hold-row")), tag);
  check(`${label} 0. 種の8行が一覧に並ぶ`, order.length === 8, JSON.stringify(order.length));
  // 1行目の旗を、画面の真ん中あたりに置く
  await p.locator(`[data-hold-row="${order[0]}"]`).scrollIntoViewIfNeeded();
  await p.evaluate((rid) => {
    const r = document.querySelector(`[data-hold-row="${rid}"]`);
    r.scrollIntoView({ block: "center" });
  }, order[0]);
  await sleep(300);
  const at = await flagCenter(p, order[0]);
  check(`${label} 0. 旗が画面に見える`, !!at && at.y > 80 && at.y < (ctxOpts.viewport.height - 80), JSON.stringify(at));
  await p.screenshot({ path: `${SP}/hd1512-${label}-before.png` });
  let moved = 0;
  for (let i = 0; i < 3; i++) {
    const before = await scrollOf(p, order[i]);
    const h0 = await todayHeight(p);
    check(`${label} ${i + 1}. 押す前、指の下は${i + 1}行目`, (await rowAt(p, at.x, at.y)) === order[i]);
    await press(p, at.x, at.y);
    // 旗が付き、上の「今日やる」に上がり、下の欄から消えるまで待つ。描き直しが落ち着くまで待つ
    await p.waitForFunction((rid) => !document.querySelector(`[data-hold-row="${rid}"]`), order[i], { timeout: 10000 });
    await p.locator("section.today-group", { hasText: `${tag} 行` }).waitFor({ timeout: 10000 });
    await sleep(3000);
    const t = await taskOf(order[i]);
    check(`${label} ${i + 1}. ${i + 1}行目に旗が付いた`, !!t.todayOn, JSON.stringify(t.todayOn));
    const under = await rowAt(p, at.x, at.y);
    const next = await flagCenter(p, order[i + 1]);
    check(`${label} ${i + 1}. 押した後、指の下は${i + 2}行目`, under === order[i + 1], `${under} / ${order[i + 1]}`);
    check(`${label} ${i + 1}. ${i + 2}行目の旗は、押した所から2px以内`, !!next && Math.abs(next.y - at.y) <= 2, JSON.stringify(next));
    const after = await scrollOf(p, order[i + 1]);
    const h1 = await todayHeight(p);
    if (Math.abs(after - before) > 5) moved++;
    console.log(`  ${label} ${i + 1}: 今日やるの欄 ${Math.round(h0)}→${Math.round(h1)}px、画面を ${Math.round(after - before)}px 動かした`);
  }
  check(`${label} 4. 上の欄が伸びた分、画面を動かした(直さないと、ずれる場面を試している)`, moved >= 1, String(moved));
  const flags = await Promise.all(order.slice(0, 4).map(async (id) => !!(await taskOf(id)).todayOn));
  check(`${label} 4. 旗が付いたのは、並んだ1〜3行目だけ`, JSON.stringify(flags) === JSON.stringify([true, true, true, false]), JSON.stringify(flags));
  await p.screenshot({ path: `${SP}/hd1512-${label}-after.png` });
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`${label} 4. 横に動かない`, wide <= 0, String(wide));
  return { ctx, p, order, at };
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // スマホ: 指で同じ所を3回押す
  const phone = await run("phone", { viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true }, (p, x, y) => p.touchscreen.tap(x, y), { safari: true });

  // 5. 人間が指で動かしたら、合わせるのをやめる(押した直後に引いた分が、戻されない)
  const { p, order, at } = phone;
  const before = await scrollOf(p, order[3]);
  await p.touchscreen.tap(at.x, at.y);
  // 指で引く(touchmove)。合わせる仕組みは、ここでやめる
  await p.evaluate(() => window.dispatchEvent(new TouchEvent("touchmove", { bubbles: true })));
  const s = await scrollOf(p, order[3]);
  await p.evaluate(
    ([rid, top]) => {
      const row = document.querySelector(`[data-hold-row="${rid}"]`);
      for (let q = row?.parentElement; q && q !== document.body && q !== document.documentElement; q = q.parentElement) {
        const oy = getComputedStyle(q).overflowY;
        if ((oy === "auto" || oy === "scroll") && q.scrollHeight > q.clientHeight) return void (q.scrollTop = top);
      }
      window.scrollTo(0, top);
    },
    [order[4], s + 200]
  );
  await sleep(3000);
  const kept = await scrollOf(p, order[4]);
  const fifth = await flagCenter(p, order[4]);
  // 戻されると、5行目の旗は押した所(差 2px 以内)に来る。戻されなければ、引いた 200px から1行分を引いた所に残る。
  // 前は 100px で分けていたが、行が 100px を超えて高くなり(103px)、戻されていないのに落ちた(#1549 で直した)
  check("phone 5. 指で引いた後は、押した所へ戻さない(5行目の旗は押した所から50px より離れたまま)", !!fifth && Math.abs(fifth.y - at.y) > 50, `${before} → ${s} → ${kept} ${JSON.stringify(fifth)}`);
  await phone.ctx.close();

  // PC: マウスで同じ所を3回押す
  const pc = await run("pc", { viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" }, (p, x, y) => p.mouse.click(x, y));
  await pc.ctx.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
