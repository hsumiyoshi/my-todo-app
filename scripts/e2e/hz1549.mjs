import { chromium } from "playwright-core";
// #1549: ホライズンで「明日」を押すと、画面が明日の欄の位置まで飛んでいた(人間がスマホで続けて押せなかった)。
// 直した後は、押した所に留まり、指の下の行が次の行になる。動いた行の行き先は、知らせで分かる。
// スマホは iPhone の Safari と同じく、画面の位置を合わせる働き(scroll anchoring)を切って試す。
// 飛んだ訳: 今日やるの旗(#1512)を押すと、2.5秒ほど次の行を指の下に置き続ける。その間に次の行の「明日」を押すと、
// その行が明日の欄へ移り、画面が追いかけて明日の欄まで飛んでいた。直した後は、次に触れた所で置き続けるのをやめる。
// 確かめる事: 長押しのシートの「明日」を同じ所で3回押すと、並んだ3件の予定日が明日になる・押すたびに、指の下が次の行になる・
// 画面が明日の欄へ飛ばない・知らせに行き先の「明日」が出る・旗を押してすぐ次の行の「明日」を押しても飛ばない・
// 明日の欄より下(日付なし)の行を明日へ上げても、指の下が次の行になる(上の欄が伸びても)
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
const day = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const TODAY = day(0);
const TOMORROW = day(1);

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
const centerOf = async (page, sel) => {
  const box = await page.locator(sel).boundingBox();
  return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

/** 長押しのシートを開いて「明日」を押す(指で押す画面だけにある形) */
async function longPressTomorrow(page, id) {
  const btn = page.locator(`[data-hold-row="${id}"] .status-btn`);
  await btn.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true });
  await sleep(700);
  await btn.dispatchEvent("pointerup", { pointerType: "touch", isPrimary: true });
  const sheet = page.locator(".popover.status-sheet");
  await sheet.waitFor({ timeout: 3000 });
  await sleep(600);
  await sheet.locator(".status-sheet-dates button", { hasText: "明日" }).click();
}

/** from: 押す行の欄(today=今日 / anytime=日付なし)。flagFirst: 1件目は旗を押してから、指の下に来た次の行の「明日」を押す */
async function run(label, { safari, from = "today", flagFirst = false }) {
  const tag = `HZ1549${label}`;
  const made = [];
  // 押す欄に8件、明日の欄に8件(明日の欄を長くして、飛ぶと分かるようにする)
  for (let i = 0; i < 8; i++) made.push((await api("/api/tasks", { method: "POST", body: JSON.stringify({ title: `${tag} 元${i + 1}`, status: "todo", assigneeType: "human", ...(from === "today" ? { scheduledDate: TODAY } : {}) }) })).task);
  for (let i = 0; i < 8; i++) made.push((await api("/api/tasks", { method: "POST", body: JSON.stringify({ title: `${tag} 明日${i + 1}`, status: "todo", assigneeType: "human", scheduledDate: TOMORROW }) })).task);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  if (safari) await p.addInitScript(() => document.addEventListener("DOMContentLoaded", () => {
    const st = document.createElement("style");
    st.textContent = "html, body, * { overflow-anchor: none !important; }";
    document.head.appendChild(st);
  }));
  try {
    await p.goto(`${B}/`);
    const today = made.slice(0, 8);
    const first = today[0];
    await p.locator(`[data-hold-row="${first.id}"]`).waitFor({ timeout: 15_000 });
    // 今日の3件目を画面の真ん中あたりに置く
    const third = today[2];
    await p.locator(`[data-hold-row="${third.id}"]`).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await sleep(500);
    const at = await centerOf(p, `[data-hold-row="${third.id}"] .status-btn`);
    let s0 = await scrollOf(p, third.id);
    const under0 = await rowAt(p, at.x, at.y);
    check(`${label}: 押す前、指の下は3件目`, under0 === third.id, String(under0));
    // 1行の高さ。上の欄(明日)が伸びた分だけ画面を合わせるのは、飛んだ事に数えない(旗を押すと行が欄から消えるので、先に測る)
    // 伸びるのは明日の欄なので、明日の行の高さと比べる(欄で行の高さが違う)
    const rowH = Math.max(
      (await p.locator(`[data-hold-row="${third.id}"]`).boundingBox())?.height ?? 0,
      (await p.locator(`[data-hold-row="${made[8].id}"]`).boundingBox())?.height ?? 0
    );
    let base = 2;
    if (flagFirst) {
      // 旗を押す(#1512)。指の下に次の行が残ったら、すぐ(置き続けている間に)その行の「明日」を押す
      await p.locator(`[data-hold-row="${third.id}"] .today-flag`).click();
      await sleep(900);
      check(`${label}: 旗の後、指の下は次の行(#1512)`, (await rowAt(p, at.x, at.y)) === today[3].id);
      s0 = await scrollOf(p, today[3].id);
      base = 3;
    }
    let sPrev = s0;
    const pressed = [];
    for (let k = 0; k < 3; k++) {
      const id = await rowAt(p, at.x, at.y);
      if (!id) break;
      pressed.push(id);
      await longPressTomorrow(p, id);
      await sleep(flagFirst && k === 0 ? 1200 : 2500);
      const s = await scrollOf(p, pressed[0]);
      const under = await rowAt(p, at.x, at.y);
      const expected = today[base + k + 1]?.id;
      check(`${label}: ${k + 1}回目の後、指の下が次の行`, under === expected, `${under} / ${expected} scroll ${s0}→${s}`);
      check(`${label}: ${k + 1}回目の後、画面は明日の欄へ飛ばない(動いても1行まで)`, Math.abs(s - sPrev) <= rowH + 10, `${sPrev}→${s} (1行 ${Math.round(rowH)})`);
      check(`${label}: ${k + 1}回目の後、明日へ移した行は指の下に無い`, under !== id);
      sPrev = s;
      if (k === 0) {
        const toast = p.locator(".app-toast", { hasText: "移しました" });
        check(`${label}: 知らせに行き先の「明日」`, ((await toast.first().textContent().catch(() => "")) ?? "").includes("「明日」へ"), await toast.first().textContent().catch(() => ""));
      }
    }
    check(`${label}: 押したのは並んだ3件`, JSON.stringify(pressed) === JSON.stringify(today.slice(base, base + 3).map((t) => t.id)), JSON.stringify(pressed));
    for (const id of pressed) check(`${label}: 予定日が明日になった`, (await taskOf(id))?.scheduledDate === TOMORROW);
    await p.screenshot({ path: `${SP}/hz1549-${label}.png` });
  } finally {
    await ctx.close();
    for (const t of made) await api(`/api/tasks/${t.id}`, { method: "DELETE" });
  }
}

await run("safari", { safari: true });
await run("chrome", { safari: false });
await run("safari-flag", { safari: true, flagFirst: true });
await run("chrome-flag", { safari: false, flagFirst: true });
await run("safari-anytime", { safari: true, from: "anytime" });
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
