import { chromium } from "playwright-core";
// #1123: 右の列の今日のタイムラインで、マウスで予定を運んで時刻を変える(日のタイムラインと同じ事を、右の列でも)。
// 運ぶ・下端を引いて長さを変える・時刻の無い札を格子へ運んで時刻を付ける。押すだけなら、これまでどおり開く。
// スマホの下からの欄は、見るだけのまま。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const PX = 0.8; // 右の列は1分 0.8px

// 時計を今日の 8:00(日本時間)に止める。列は 7:00 が上に来るように送られ、10:00〜16:00 が見える
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const NOW = new Date(`${today}T08:00:00+09:00`);
const at = (hhmm) => `${today}T${hhmm}:00`;

const ai = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:rd1123" }, body: data ? JSON.stringify(data) : undefined })).json();
const add = async (title, extra) => (await ai("POST", "/api/tasks", { title, status: "todo", assigneeType: "human", steps: ["資料を開く"], ...extra })).task;
const blockOf = async (task) => {
  const t = (await ai("GET", `/api/tasks/${task.id}`)).task ?? {};
  return `${(t.timeBlockStart ?? "").slice(11, 16)}–${(t.timeBlockEnd ?? "").slice(11, 16)}`;
};
/** 送信待ちの列が送り終わるまで待つ(画面は先に変わる) */
const waitBlock = async (task, want) => {
  for (let i = 0; i < 40; i++) {
    const b = await blockOf(task);
    if (b === want) return b;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  return blockOf(task);
};

const mover = await add("RD1123 運ぶ予定", { timeBlockStart: at("10:00"), timeBlockEnd: at("11:00") });
const chipTask = await add("RD1123 時刻の無い予定", { scheduledDate: today, estimateMin: 30 });
const outside = await add("RD1123 外で離す締切", { dueDate: today });
check("setup: three tasks", !!mover?.id && !!chipTask?.id && !!outside?.id);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  await p.clock.setFixedTime(NOW);
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  const rail = p.locator("aside.today-rail");
  const block = rail.locator(".rail-block", { hasText: "RD1123 運ぶ予定" });
  await block.waitFor({ timeout: 15_000 });
  const grid = rail.locator(".rail-grid");
  const yOf = async (min) => (await grid.boundingBox()).y + min * PX;

  // 1. 運ぶ: 上端から20分下を掴み、90分下へ運ぶ(10:00 → 11:30。長さは60分のまま)
  const bb = await block.boundingBox();
  const x = bb.x + bb.width / 2;
  const y = bb.y + 20 * PX;
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x, y + 45 * PX, { steps: 4 });
  await p.mouse.move(x, y + 90 * PX, { steps: 4 });
  const shown = (await block.locator(".rail-time").textContent()) ?? "";
  const moving = ((await block.getAttribute("class")) ?? "").includes("moving");
  await p.screenshot({ path: `${SP}/rd1123-move.png` });
  await p.mouse.up();
  check("move: while dragging, the block shows start–end", shown === "11:30–12:30" && moving, `${shown} ${moving}`);
  check("move: release saves 11:30–12:30 (length kept)", (await waitBlock(mover, "11:30–12:30")) === "11:30–12:30");
  check("move: releasing does not open the task", (await p.locator(".task-modal").count()) === 0);
  const top = (await block.boundingBox()).y;
  check("move: the block is drawn at 11:30", Math.abs(top - (await yOf(11 * 60 + 30))) <= 2, `${top}`);

  // 2. 下端を引いて、長さを変える(12:30 → 13:00)
  await block.hover();
  const handle = block.locator(".rail-block-resize");
  check("resize: the block has a bottom handle", (await handle.count()) === 1);
  const hb = await handle.boundingBox();
  await p.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await p.mouse.down();
  await p.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + 15 * PX, { steps: 3 });
  await p.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + 30 * PX, { steps: 3 });
  const shownR = (await block.locator(".rail-time").textContent()) ?? "";
  await p.mouse.up();
  check("resize: while pulling, the block shows start–end", shownR === "11:30–13:00", shownR);
  check("resize: release saves 11:30–13:00 (start kept)", (await waitBlock(mover, "11:30–13:00")) === "11:30–13:00");
  check("resize: releasing does not open the task", (await p.locator(".task-modal").count()) === 0);

  // 3. 押すだけなら、これまでどおり開く
  await block.click({ position: { x: 10, y: 6 } });
  check("click: a plain click still opens the task", await p.locator(".task-modal").waitFor({ timeout: 5_000 }).then(() => true, () => false));
  await p.keyboard.press("Escape");
  await p.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});

  // 4. 時刻の無い札を格子へ運ぶ(15:00 に置く。長さは見積もりの30分)
  const chip = rail.locator(".rail-chip", { hasText: "RD1123 時刻の無い予定" });
  const cb = await chip.boundingBox();
  const sb = await rail.locator(".rail-scroll").boundingBox();
  const gx = sb.x + sb.width / 2;
  const gy = (await yOf(15 * 60)) + 2;
  await p.mouse.move(cb.x + 20, cb.y + cb.height / 2);
  await p.mouse.down();
  await p.mouse.move(gx, cb.y + 40, { steps: 3 });
  await p.mouse.move(gx, gy, { steps: 6 });
  const drop = rail.locator(".rail-drop");
  const dropText = (await drop.count()) ? ((await drop.textContent()) ?? "") : "";
  await p.screenshot({ path: `${SP}/rd1123-place.png` });
  await p.mouse.up();
  check("place: while over the grid, a preview shows 15:00–15:30", dropText.includes("15:00–15:30"), dropText);
  check("place: release gives the task 15:00–15:30", (await waitBlock(chipTask, "15:00–15:30")) === "15:00–15:30");
  check("place: the task now shows as a block", await rail.locator(".rail-block", { hasText: "RD1123 時刻の無い予定" }).waitFor({ timeout: 5_000 }).then(() => true, () => false));
  check("place: releasing does not open the task", (await p.locator(".task-modal").count()) === 0);

  // 5. 取り消せる(トーストの「取り消す」)
  const undo = p.locator(".app-toast button", { hasText: "取り消す" }).last();
  const canUndo = await undo.waitFor({ timeout: 5_000 }).then(() => true, () => false);
  check("undo: the change offers 取り消す", canUndo);
  if (canUndo) {
    await undo.click();
    check("undo: 取り消す takes the time off again", (await waitBlock(chipTask, "–")) === "–");
  }

  // 6. 格子の外で離したら、何も変えない
  const ob = await rail.locator(".rail-chip", { hasText: "RD1123 外で離す締切" }).boundingBox();
  await p.mouse.move(ob.x + 20, ob.y + ob.height / 2);
  await p.mouse.down();
  await p.mouse.move(600, ob.y + 40, { steps: 4 });
  await p.mouse.move(500, 400, { steps: 4 });
  check("outside: no preview while outside the grid", (await rail.locator(".rail-drop").count()) === 0);
  await p.mouse.up();
  await p.waitForTimeout(600);
  check("outside: releasing outside the grid changes nothing", (await blockOf(outside)) === "–");
  await ctx.close();

  // 7. スマホの下からの欄は、見るだけのまま
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await mctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await mctx.newPage();
  await m.clock.setFixedTime(NOW);
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.goto(`${B}/`);
  await m.locator(".today-strip").click();
  await m.locator(".today-sheet .rail-block", { hasText: "RD1123 運ぶ予定" }).waitFor({ timeout: 10_000 });
  check("phone: the sheet has no drag handle", (await m.locator(".today-sheet .rail-block-resize").count()) === 0);
  await mctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
