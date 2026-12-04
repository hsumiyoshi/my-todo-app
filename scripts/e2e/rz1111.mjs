import { chromium } from "playwright-core";
// #1111: 週タイムラインで、予定の下端を引いて長さを変える(前は週に引く所が無く、変えられなかった)。
// マウスはすぐ引ける。指は 200ms 止めてから引ける(格子を送るつもりの指では変えない)。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const PX = 0.8; // 週の格子は1分 0.8px

const ai = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:rz1111" }, body: data ? JSON.stringify(data) : undefined })).json();
const make = async (title, from, to) =>
  (
    await ai("POST", "/api/tasks", {
      title,
      status: "todo",
      assigneeType: "human",
      steps: ["資料を開く"],
      scheduledDate: today,
      timeBlockStart: `${today}T${from}:00`,
      timeBlockEnd: `${today}T${to}:00`,
    })
  ).task;
const endOf = async (task) => ((await ai("GET", `/api/tasks/${task.id}`)).task?.timeBlockEnd ?? "").slice(11, 16);
/** 送信待ちの列が送り終わるまで待つ(画面は先に変わる) */
const waitEnd = async (task, want) => {
  for (let i = 0; i < 40; i++) {
    const e = await endOf(task);
    if (e === want) return e;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  return endOf(task);
};

const pc = await make("RZ1111 パソコンで伸ばす", "10:00", "11:00");
const phone = await make("RZ1111 指で伸ばす", "14:00", "15:00");
check("setup: two blocked tasks", !!pc?.id && !!phone?.id);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 1. マウス
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/timeline?mode=week`);
  const block = p.locator(`.cal-day-col[data-day="${today}"] .cal-block`, { hasText: "RZ1111 パソコンで伸ばす" });
  await block.waitFor({ timeout: 15_000 });
  await block.scrollIntoViewIfNeeded();
  const handle = block.locator(".cal-block-resize");
  check("mouse: the block has a bottom handle", (await handle.count()) === 1);
  const h0 = (await block.boundingBox()).height;

  const pull = async (dyMin, label) => {
    const hb = await handle.boundingBox();
    const x = hb.x + hb.width / 2;
    const y = hb.y + hb.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x, y + (dyMin * PX) / 2, { steps: 4 });
    await p.mouse.move(x, y + dyMin * PX, { steps: 4 });
    const shown = (await block.locator(".cal-block-time").textContent().catch(() => "")) ?? "";
    const cls = (await block.getAttribute("class")) ?? "";
    await p.mouse.up();
    return { shown, resizing: cls.includes("resizing"), label };
  };

  // 1a. 1時間伸ばす(11:00 → 12:00)
  const a = await pull(60, "longer");
  check("mouse: while pulling, the block shows start–end", a.shown === "10:00–12:00" && a.resizing, JSON.stringify(a));
  check("mouse: release saves the new end (12:00)", (await waitEnd(pc, "12:00")) === "12:00");
  const h1 = (await block.boundingBox()).height;
  check("mouse: the block is drawn 1 hour taller", Math.abs(h1 - h0 - 60 * PX) <= 2, `${h0} → ${h1}`);
  check("mouse: releasing does not open the task window or a new-task box", (await p.locator(".task-modal").count()) === 0 && (await p.locator(".cal-draft").count()) === 0);
  check("mouse: the start stays 10:00", ((await ai("GET", `/api/tasks/${pc.id}`)).task?.timeBlockStart ?? "").slice(11, 16) === "10:00");
  await p.screenshot({ path: `${SP}/rz1111-pc.png` });

  // 1b. 縮める(12:00 → 10:45)
  await pull(-75, "shorter");
  check("mouse: pulling up shortens (10:45)", (await waitEnd(pc, "10:45")) === "10:45");

  // 1c. 始まりより上へ引いても、15分は残す
  await pull(-120, "past start");
  check("mouse: never shorter than 15 minutes (10:15)", (await waitEnd(pc, "10:15")) === "10:15");

  // 1d. 取り消せる(トーストの「取り消す」)
  const undo = p.locator(".app-toast button", { hasText: "取り消す" }).last();
  const canUndo = await undo.waitFor({ timeout: 5_000 }).then(() => true, () => false);
  check("mouse: the change offers 取り消す", canUndo);
  if (canUndo) {
    await undo.click();
    check("mouse: 取り消す puts the end back (10:45)", (await waitEnd(pc, "10:45")) === "10:45");
  }

  // 1e. 予定を押すと、これまでどおり窓が開く(下端の帯が、押す邪魔をしない)
  await p.screenshot({ path: `${SP}/rz1111-before-click.png` });
  await block.click({ position: { x: 10, y: 4 } });
  check("mouse: clicking the block still opens the task", await p.locator(".task-modal").waitFor({ timeout: 5_000 }).then(() => true, () => false));
  await ctx.close();

  // 2. 指(スマホ)
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await mctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await mctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.goto(`${B}/timeline?mode=week`);
  const mblock = m.locator(`.cal-day-col[data-day="${today}"] .cal-block`, { hasText: "RZ1111 指で伸ばす" });
  await mblock.waitFor({ timeout: 15_000 });
  await mblock.scrollIntoViewIfNeeded();
  const cdp = await mctx.newCDPSession(m);
  const touch = async (dyMin, holdMs) => {
    const hb = await mblock.locator(".cal-block-resize").boundingBox();
    const x = hb.x + hb.width / 2;
    const y = hb.y + hb.height / 2;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    if (holdMs) await m.waitForTimeout(holdMs);
    for (let i = 1; i <= 6; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (dyMin * PX * i) / 6 }] });
      await m.waitForTimeout(16);
    }
    const shown = (await mblock.locator(".cal-block-time").textContent().catch(() => "")) ?? "";
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await m.waitForTimeout(400);
    return shown;
  };
  const mh = (await mblock.locator(".cal-block-resize").boundingBox()).height;
  check("finger: the handle is tall enough to hold (>= 8px)", mh >= 8, String(mh));

  // 2a. 止めずに動かした指(格子を送るつもり)では、長さを変えない
  await touch(45, 0);
  check("finger: moving without holding does not change the length", (await endOf(phone)) === "15:00");
  check("finger: a quick touch does not start placing mode", (await m.locator(".place-banner").count()) === 0);

  // 2b. 200ms より長く止めてから引くと、伸びる(15:00 → 15:30)
  const shown = await touch(30, 320);
  check("finger: while pulling, the block shows start–end", shown === "14:00–15:30", shown);
  check("finger: release saves the new end (15:30)", (await waitEnd(phone, "15:30")) === "15:30");
  check("finger: holding the handle does not start placing mode", (await m.locator(".place-banner").count()) === 0);
  check("finger: the week did not change", (await m.locator(`.cal-day-col[data-day="${today}"]`).count()) === 1);
  await m.screenshot({ path: `${SP}/rz1111-phone.png` });
  await mctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
