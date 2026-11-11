import { chromium } from "playwright-core";
// #472: タイムラインの日の画面で、「終日」の行の札を時間の格子へ運ぶと、その日の時間枠になる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const minutes = (t) => Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16));

/** ログインした画面と、タスクを作る・読む API */
async function open(options) {
  const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...options });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const api = async (method, path, data) =>
    (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, api, p, errors };
}

// マウスの端末: 終日の札を時間の格子へドラッグする
{
  const { api, p, errors } = await open({ viewport: { width: 1280, height: 900 } });
  const task = (await api("POST", "/api/tasks", { title: "TL472 マウスで運ぶ", status: "todo", assigneeType: "human", scheduledDate: today, estimateMin: 30 })).task;
  await p.goto(`${B}/timeline?mode=day`);
  const row = p.getByRole("group", { name: "この日の時刻なしの予定" });
  const chip = row.locator(".cal-chip", { hasText: "TL472 マウスで運ぶ" });
  await chip.waitFor({ timeout: 10_000 });
  check("the all-day chip can be dragged with a mouse", (await chip.getAttribute("draggable")) === "true");
  // 見えている格子の縦の真ん中へ落とす。targetPosition は格子の左上からの位置なので、見えている所へ合わせる
  const scroller = await p.locator(".timeline-scroll").boundingBox();
  const body = await p.locator(".timeline-body").boundingBox();
  await chip.dragTo(p.locator(".timeline-body"), { targetPosition: { x: 200, y: scroller.y + scroller.height / 2 - body.y } });
  await p.locator(".time-block", { hasText: "TL472 マウスで運ぶ" }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("dropping the chip on the hours puts a time block there", (await p.locator(".time-block", { hasText: "TL472 マウスで運ぶ" }).count()) === 1);
  check("the chip leaves the all-day row", (await chip.count()) === 0);
  await p.waitForTimeout(1500);
  const saved = (await api("GET", `/api/tasks/${task.id}`)).task;
  check(
    "the block is on that day and as long as the estimate",
    saved.timeBlockStart?.startsWith(today) && saved.timeBlockEnd && minutes(saved.timeBlockEnd) - minutes(saved.timeBlockStart) === 30,
    `${saved.timeBlockStart} ${saved.timeBlockEnd}`
  );
  // 押すと開くのは今までどおり
  await api("POST", "/api/tasks", { title: "TL472 押して開く", status: "todo", assigneeType: "human", scheduledDate: today });
  await p.reload();
  await row.locator(".cal-chip", { hasText: "TL472 押して開く" }).click();
  await p.locator(".modal-panel").waitFor({ timeout: 10_000 });
  const values = await p.locator(".modal-panel input, .modal-panel textarea").evaluateAll((els) => els.map((e) => e.value));
  check("clicking a chip still opens the task", values.includes("TL472 押して開く"), JSON.stringify(values.slice(0, 3)));
  await p.screenshot({ path: `${SP}/tl472-mouse.png` });
  check("no page errors with a mouse", errors.length === 0, errors.join(" | "));
}

// 指の端末: 終日の札を長押しし、時刻を押して置く
{
  const { ctx, api, p, errors } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const task = (await api("POST", "/api/tasks", { title: "TL472 指で置く", status: "todo", assigneeType: "human", dueDate: today, estimateMin: 45 })).task;
  await p.goto(`${B}/timeline?mode=day`);
  const chip = p.getByRole("group", { name: "この日が締切の物" }).locator(".cal-chip", { hasText: "TL472 指で置く" });
  await chip.waitFor({ timeout: 10_000 });
  const bb = await chip.boundingBox();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: bb.x + 20, y: bb.y + bb.height / 2 }] });
  await p.waitForTimeout(650);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await p.locator(".place-banner").waitFor({ timeout: 5_000 }).catch(() => {});
  const banner = (await p.locator(".place-banner").textContent().catch(() => "")) ?? "";
  check("a long press on the chip waits for a time, with the estimate as its length", banner.includes("TL472 指で置く") && banner.includes("45分"), banner);
  check("the long press does not open the task", (await p.locator(".modal-panel").count()) === 0);
  const scroller = await p.locator(".timeline-scroll").boundingBox();
  // 押す時刻は、もう置いてある枠(マウスの端末で置いた物)を避けて選ぶ。枠の上を押すと、置かずにその枠を押してしまう
  // (16時台に流すと、見えている格子の真ん中に先の枠が来て、この項目が落ちた)。45分の枠が入る空きを、真ん中に近い順に探す
  const taken = await p.locator(".time-block").evaluateAll((els) => els.map((e) => [e.getBoundingClientRect().top, e.getBoundingClientRect().bottom]));
  const mid = scroller.y + scroller.height / 2;
  const tapY = [0, -70, 70, -120, 120, -170].map((d) => mid + d).find((y) => !taken.some(([top, bottom]) => y + 44 >= top && y - 8 <= bottom)) ?? mid;
  await p.touchscreen.tap(scroller.x + scroller.width / 2, tapY);
  await p.locator(".time-block", { hasText: "TL472 指で置く" }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("tapping a time places the chip there", (await p.locator(".time-block", { hasText: "TL472 指で置く" }).count()) === 1);
  await p.waitForTimeout(1500);
  const saved = (await api("GET", `/api/tasks/${task.id}`)).task;
  check(
    "the due-only task gets a 45-minute block on that day",
    saved.timeBlockStart?.startsWith(today) && saved.timeBlockEnd && minutes(saved.timeBlockEnd) - minutes(saved.timeBlockStart) === 45,
    `${saved.timeBlockStart} ${saved.timeBlockEnd}`
  );
  await p.screenshot({ path: `${SP}/tl472-touch.png` });
  check("no page errors on a phone", errors.length === 0, errors.join(" | "));
}

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
