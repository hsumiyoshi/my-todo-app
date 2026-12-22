import { chromium } from "playwright-core";
// #1624: 今日(日の表示)のタイムラインでも、週と同じに、空いた所を押して新しいタスクを足せる。
// PC の日の表示・右の列の今日のタイムラインは、その場に書く欄を開く。押した15分の枠の頭から1時間で、予定日はその日。
// 週の表示はこれまでどおり。スマホの日の表示は、その時刻を入れた追加の画面を開く。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const PX = 0.8; // 日の表示・週の表示・右の列は、どれも1分 0.8px

// 時計を今日の 8:00(日本時間)に止める
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const NOW = new Date(`${today}T08:00:00+09:00`);
const at = (hhmm) => `${today}T${hhmm}:00`;

const ai = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:nb1624" }, body: data ? JSON.stringify(data) : undefined })).json();
/** 題名で今日のタスクを探す(送信待ちの列が送り終わるまで待つ) */
const findTask = async (title) => {
  for (let i = 0; i < 40; i++) {
    const r = await ai("GET", `/api/tasks?view=calendar&from=${today}&to=${today}`);
    const t = (r.tasks ?? []).find((x) => x.title === title);
    if (t) return t;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  return null;
};
const fieldsOf = (t) => (t ? `${t.status} ${t.scheduledDate} ${(t.timeBlockStart ?? "").slice(11, 16)}–${(t.timeBlockEnd ?? "").slice(11, 16)}` : "none");

const existing = (await ai("POST", "/api/tasks", { title: "NB1624 置いてある予定", status: "todo", assigneeType: "human", steps: ["資料を開く"], timeBlockStart: at("09:00"), timeBlockEnd: at("10:00") })).task;
check("setup: one placed task", !!existing?.id);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const pc = async (path) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  await p.clock.setFixedTime(NOW);
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}${path}`);
  return { ctx, p };
};
try {
  // 1. PC の日の表示: 空いた所を押すと、その場に書く欄が開き、Enter で足せる
  {
    const { ctx, p } = await pc("/timeline");
    const body = p.locator(".timeline-body");
    await body.waitFor({ timeout: 15_000 });
    await p.locator(".time-block", { hasText: "NB1624 置いてある予定" }).waitFor({ timeout: 10_000 });
    // 9:00 が上に来るように送る
    await p.locator(".timeline-scroll").evaluate((el) => (el.scrollTop = 9 * 60 * 0.8));
    await p.waitForTimeout(200);
    const bb = await body.boundingBox();
    const x = bb.x + bb.width * 0.6;
    // 10:20 を押す → 10:15 の枠の頭から1時間
    await p.mouse.click(x, bb.y + (10 * 60 + 20) * PX);
    const form = body.locator(".cal-draft");
    const opened = await form.waitFor({ timeout: 3_000 }).then(() => true, () => false);
    check("day pc: clicking an empty spot opens a box to write a new task", opened);
    check("day pc: the box shows the time 10:15–11:15", ((await form.locator(".cal-block-time").textContent().catch(() => "")) ?? "") === "10:15–11:15");
    const fb = await form.boundingBox().catch(() => null);
    check("day pc: the box sits at the clicked time", !!fb && Math.abs(fb.y - (bb.y + (10 * 60 + 15) * PX)) <= 3, JSON.stringify(fb));
    check("day pc: the box starts right of the hour labels", !!fb && fb.x >= bb.x + 40, JSON.stringify(fb));
    await p.screenshot({ path: `${SP}/nb1624-day-pc.png` });
    // 欄の中を押しても、開き直さない(時刻が変わらない)
    await form.locator("input").click();
    check("day pc: clicking inside the box keeps it at 10:15", ((await form.locator(".cal-block-time").textContent()) ?? "") === "10:15–11:15");
    await p.keyboard.type("NB1624 日から足す");
    await p.keyboard.press("Enter");
    const t = await findTask("NB1624 日から足す");
    check("day pc: Enter adds a todo with that day and 10:15–11:15", fieldsOf(t) === `todo ${today} 10:15–11:15`, fieldsOf(t));
    check("day pc: the box closes after adding", await form.waitFor({ state: "detached", timeout: 3_000 }).then(() => true, () => false));
    check("day pc: the new task shows as a block", await p.locator(".time-block", { hasText: "NB1624 日から足す" }).waitFor({ timeout: 5_000 }).then(() => true, () => false));
    // 何も書かずに Esc で閉じる
    await p.mouse.click(x, bb.y + 13 * 60 * PX);
    await form.waitFor({ timeout: 3_000 });
    await p.keyboard.press("Escape");
    check("day pc: Esc closes an empty box", await form.waitFor({ state: "detached", timeout: 3_000 }).then(() => true, () => false));
    // 送っている間に Enter をもう一度押しても、1件だけ足す
    await p.route("**/api/tasks", async (r) => {
      if (r.request().method() === "POST") await new Promise((ok) => setTimeout(ok, 700));
      await r.continue();
    });
    await p.mouse.click(x, bb.y + (17 * 60 + 5) * PX);
    await form.waitFor({ timeout: 3_000 });
    await p.keyboard.type("NB1624 続けて押す");
    await p.keyboard.press("Enter");
    await p.waitForTimeout(100);
    await p.keyboard.press("Enter");
    await form.waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
    await p.waitForTimeout(1_200);
    await p.unroute("**/api/tasks");
    const twice = ((await ai("GET", `/api/tasks?view=calendar&from=${today}&to=${today}`)).tasks ?? []).filter((v) => v.title === "NB1624 続けて押す").length;
    check("day pc: pressing Enter twice while sending adds one task", twice === 1, `${twice}`);
    // 「空きに詰める」の範囲を決めている間は、書く欄を開かない。閉じると、また開ける
    await p.getByRole("button", { name: "空きに詰める", exact: true }).click();
    await p.locator(".fill-bar").waitFor({ timeout: 3_000 });
    // 範囲の欄が開くと格子が下がるので、毎回送ってから測る。押した所が格子の空いた所だった事も確かめる
    const clickAt = async (min) => {
      await p.locator(".timeline-scroll").evaluate((el, top) => (el.scrollTop = top), (min - 60) * PX);
      await p.waitForTimeout(200);
      const b = await body.boundingBox();
      const pt = [b.x + b.width * 0.8, b.y + min * PX];
      const hit = await p.evaluate(([px, py]) => {
        const el = document.elementFromPoint(px, py);
        return !!el?.closest(".timeline-body") && !el.closest(".time-block");
      }, pt);
      await p.mouse.click(pt[0], pt[1]);
      await p.waitForTimeout(300);
      return hit;
    };
    const hitFill = await clickAt(19 * 60 + 5);
    check("day pc: no box while choosing the range to fill", hitFill && (await form.count()) === 0, `hit=${hitFill}`);
    await p.locator(".fill-bar").getByRole("button", { name: "やめる" }).click();
    const hitAfter = await clickAt(19 * 60 + 5);
    check("day pc: the box opens again after closing the range", hitAfter && (await form.count()) === 1, `hit=${hitAfter}`);
    await p.keyboard.press("Escape");
    // 置いてある予定を押すと、これまでどおりタスクが開き、書く欄は開かない
    await p.locator(".time-block", { hasText: "NB1624 置いてある予定" }).click({ position: { x: 20, y: 8 } });
    check("day pc: clicking a block still opens the task", await p.locator(".task-modal").waitFor({ timeout: 5_000 }).then(() => true, () => false));
    check("day pc: clicking a block does not open the box", (await form.count()) === 0);
    await ctx.close();
  }

  // 2. PC の右の列の今日のタイムライン: 同じく、その場に書く欄が開く
  {
    const { ctx, p } = await pc("/");
    const rail = p.locator("aside.today-rail");
    const grid = rail.locator(".rail-grid");
    await rail.locator(".rail-block", { hasText: "NB1624 置いてある予定" }).waitFor({ timeout: 15_000 });
    await rail.locator(".rail-scroll").evaluate((el) => (el.scrollTop = 13 * 60 * 0.8));
    await p.waitForTimeout(200);
    const gb = await grid.boundingBox();
    await p.mouse.click(gb.x + gb.width * 0.6, gb.y + (15 * 60 + 5) * PX);
    const form = rail.locator(".cal-draft");
    const opened = await form.waitFor({ timeout: 3_000 }).then(() => true, () => false);
    check("rail: clicking an empty spot opens a box", opened);
    check("rail: the box shows 15:00–16:00", ((await form.locator(".cal-block-time").textContent().catch(() => "")) ?? "") === "15:00–16:00");
    const fb = await form.boundingBox().catch(() => null);
    check("rail: the box stays inside the column", !!fb && fb.x >= gb.x && fb.x + fb.width <= gb.x + gb.width + 1, JSON.stringify({ fb, gb }));
    await p.screenshot({ path: `${SP}/nb1624-rail.png` });
    await p.keyboard.type("NB1624 右の列から足す");
    await p.keyboard.press("Enter");
    const t = await findTask("NB1624 右の列から足す");
    check("rail: Enter adds a todo with today and 15:00–16:00", fieldsOf(t) === `todo ${today} 15:00–16:00`, fieldsOf(t));
    check("rail: the new task shows in the column", await rail.locator(".rail-block", { hasText: "NB1624 右の列から足す" }).waitFor({ timeout: 5_000 }).then(() => true, () => false));
    await ctx.close();
  }

  // 3. 週の表示は、これまでどおり(同じ欄に揃えた後も、足せる)
  {
    const { ctx, p } = await pc("/timeline?mode=week");
    await p.locator(".cal-week-scroll").waitFor({ timeout: 15_000 });
    const col = p.locator(`.cal-day-col[data-day="${today}"]`);
    await col.waitFor({ timeout: 10_000 });
    await p.locator(".cal-week-scroll").evaluate((el) => (el.scrollTop = 11 * 60 * 0.8));
    await p.waitForTimeout(200);
    const cb = await col.boundingBox();
    await p.mouse.click(cb.x + cb.width / 2, cb.y + (13 * 60 + 10) * PX);
    const form = col.locator(".cal-draft");
    check("week: clicking an empty spot still opens the box", await form.waitFor({ timeout: 3_000 }).then(() => true, () => false));
    check("week: the box shows 13:00–14:00", ((await form.locator(".cal-block-time").textContent().catch(() => "")) ?? "") === "13:00–14:00");
    await p.keyboard.type("NB1624 週から足す");
    await p.keyboard.press("Enter");
    const t = await findTask("NB1624 週から足す");
    check("week: Enter adds a todo with that day and 13:00–14:00", fieldsOf(t) === `todo ${today} 13:00–14:00`, fieldsOf(t));
    await ctx.close();
  }

  // 4. スマホの日の表示: 空いた所を押すと、その時刻を入れた追加の画面が開き、足せる
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const m = await ctx.newPage();
    await m.clock.setFixedTime(NOW);
    m.on("pageerror", (e) => errors.push(String(e)));
    await m.goto(`${B}/timeline`);
    const body = m.locator(".timeline-body");
    await body.waitFor({ timeout: 15_000 });
    await m.locator(".time-block", { hasText: "NB1624 置いてある予定" }).waitFor({ timeout: 10_000 });
    await m.locator(".timeline-scroll").evaluate((el) => (el.scrollTop = 9 * 60 * 0.8));
    await m.waitForTimeout(300);
    const bb = await body.boundingBox();
    // 前の組で足した 10:15–11:15 の下の空いた所(11:37 → 11:30 の枠)
    await m.touchscreen.tap(bb.x + bb.width * 0.7, bb.y + (11 * 60 + 37) * PX);
    const modal = m.locator(".mqa-modal");
    check("phone day: tapping an empty spot opens the add screen", await modal.waitFor({ timeout: 3_000 }).then(() => true, () => false));
    const when = (await modal.locator('[aria-label="いつ"]').textContent().catch(() => "")) ?? "";
    check("phone day: the add screen has the tapped time 11:30–12:30", when.includes("11:30–12:30"), when);
    check("phone day: no inline box on the phone", (await body.locator(".cal-draft").count()) === 0);
    await m.screenshot({ path: `${SP}/nb1624-phone.png` });
    await modal.locator(".mqa-input").fill("NB1624 スマホから足す");
    await modal.locator(".mqa-input").press("Enter");
    const t = await findTask("NB1624 スマホから足す");
    check("phone day: adding gives the task that day and 11:30–12:30", fieldsOf(t) === `todo ${today} 11:30–12:30`, fieldsOf(t));
    // 下からの今日の欄は、見るだけのまま(空いた所を押しても、書く欄も追加の画面も開かない)
    await m.goto(`${B}/`);
    await m.locator("button.today-strip").click({ timeout: 10_000 });
    const sheet = m.locator(".rail-scroll");
    await sheet.waitFor({ timeout: 5_000 });
    await sheet.evaluate((el) => (el.scrollTop = 17 * 60 * 0.8));
    await m.waitForTimeout(300);
    const sg = await m.locator(".rail-grid").boundingBox();
    const spt = [sg.x + sg.width * 0.7, sg.y + (19 * 60 + 5) * PX];
    const hitSheet = await m.evaluate(([px, py]) => !!document.elementFromPoint(px, py)?.closest(".rail-grid"), spt);
    await m.touchscreen.tap(spt[0], spt[1]);
    await m.waitForTimeout(500);
    check("phone sheet: stays view-only", hitSheet && (await m.locator(".cal-draft").count()) === 0 && (await m.locator(".mqa-modal").count()) === 0);
    check("phone day: no horizontal overflow", (await m.evaluate(() => document.documentElement.scrollWidth)) <= 390);
    await ctx.close();
  }
} finally {
  await browser.close();
}

// 時計を止めると、サーバーの描いた日付と食い違い、React が #418 を出す。時計を止めたテストだけの事なので、除いて数える
const real = errors.filter((e) => !/Minified React error #418/.test(e));
check("no page errors", real.length === 0, real.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
