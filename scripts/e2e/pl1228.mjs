import { chromium } from "playwright-core";
// #1228: 1か月の下書き。開いているタスクを、テーマの枠の空きへ、約1か月先まで点線で並べる。scripts/e2e/run.sh から起動する
// - 日のタイムラインに、その日の下書きを点線で出す。押すとタスクを開く。「下書きを確定」で時刻に置く
// - 週の格子にも点線で出す(読むだけ)。入らない物は、未スケジュールの上に訳つきで出す
// - スマホの幅で、横にはみ出さない
// 今日の枠は、時計で空きが変わるので、予定で埋めておく(明日から確かめる)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = (m, path, body) => fetch(`${B}${path}`, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const add = async (body) => (await (await req("POST", "/api/tasks", { status: "todo", assigneeType: "human", ...body })).json()).task;
const get = async (t) => (await (await req("GET", `/api/tasks/${t.id}`)).json()).task;
const pad = (n) => String(n).padStart(2, "0");
const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const plan = async () => (await (await req("GET", `/api/plan?today=${day(0)}&now=${nowHM()}`)).json());

// 種の Todo・作業中は片付ける(下書きの候補を、この台本の物だけにする)
for (const status of ["todo", "doing", "waiting"]) {
  const seeded = (await (await req("GET", `/api/tasks?status=${status}`)).json()).tasks ?? [];
  for (const t of seeded) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
}

// テーマの枠: その他 5:00〜6:00、ロボット 6:00〜8:00(毎日)
const EVERY = [0, 1, 2, 3, 4, 5, 6];
const put = await req("PUT", "/api/frames", {
  categories: [
    { id: "pl-robot", name: "PLロボ" },
    { id: "pl-other", name: "PLその他" },
  ],
  restId: "pl-other",
  rules: [{ kind: "plan", value: "計画1228", categoryId: "pl-robot" }],
  slots: [
    { id: "po", categoryId: "pl-other", days: EVERY, start: "05:00", end: "06:00" },
    { id: "pr", categoryId: "pl-robot", days: EVERY, start: "06:00", end: "08:00" },
  ],
});
check("frame slots are saved", put.status === 200, String(put.status));

const T0 = day(0);
const D1 = day(1);
const D2 = day(2);
// 決まった予定。今日の枠は全部埋める。明日は 6:00〜7:00
await add({ title: "PL 今日の用事", timeBlockStart: `${T0}T05:00:00`, timeBlockEnd: `${T0}T08:00:00` });
const fixed = await add({ title: "PL 明日の用事", timeBlockStart: `${D1}T06:00:00`, timeBlockEnd: `${D1}T07:00:00` });
const S = await add({ title: "PL 予定日の物", scheduledDate: D1, estimateMin: 60 });
const X = await add({ title: "PL 予定日が埋まる", scheduledDate: D1, estimateMin: 30 });
const U = await add({ title: "PL 期限の物", dueDate: D2, estimateMin: 60 });
const G = await add({ title: "【計画1228】段1", estimateMin: 60 });
const H = await add({ title: "【計画1228】段2", estimateMin: 90 });
const L = await add({ title: "PL 長すぎる", estimateMin: 120 });
check("the seed is filed", [fixed, S, X, U, G, H, L].every((t) => t?.id));

// 受け口が組んだ下書き(画面の前に、決まりどおりかを確かめる)
const p0 = await plan();
const at = (d) => `${d.date} ${Math.floor(d.startMin / 60)}:${pad(d.startMin % 60)}-${Math.floor(d.endMin / 60)}:${pad(d.endMin % 60)} ${d.title} ${d.why}`;
check(
  "the plan follows the rules (scheduled day, before due, then the plan order; fixed blocks are kept)",
  JSON.stringify(p0.drafts.map(at)) ===
    JSON.stringify([
      `${D1} 5:00-6:00 PL 予定日の物 scheduled`,
      `${D1} 7:00-8:00 【計画1228】段1 plan`,
      `${D2} 5:00-6:00 PL 期限の物 due`,
      `${D2} 6:00-7:30 【計画1228】段2 plan`,
    ]),
  JSON.stringify(p0.drafts.map(at))
);
check(
  "the ones that do not fit come with a reason",
  JSON.stringify(p0.unplaced.map((u) => [u.title, u.reason])) === JSON.stringify([["PL 予定日が埋まる", "date_full"], ["PL 長すぎる", "too_long"]]),
  JSON.stringify(p0.unplaced.map((u) => [u.title, u.reason]))
);
check("drafts do not change the tasks", (await get(S)).timeBlockStart === null && (await get(G)).timeBlockStart === null);

// --- PC: 日のタイムライン ---
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/timeline`);
await p.waitForTimeout(1500);
check("today has no drafts (the frames are full)", (await p.locator(".time-block.plan-draft").count()) === 0);
check("no confirm button on a day without drafts", (await p.getByRole("button", { name: /下書きを確定/ }).count()) === 0);

// 1か月に入らない物は、未スケジュールの上に訳つきで出す
const miss = p.locator(".unscheduled-tray .plan-miss");
check("the tray shows the ones that do not fit", ((await miss.locator(".plan-miss-head").textContent()) ?? "").includes("1か月に入らない物(2)"));
const missRows = await miss.locator(".plan-miss-row").allTextContents();
check(
  "each has a short reason",
  missRows.length === 2 && missRows[0].includes("PL 予定日が埋まる") && missRows[0].includes("その日の枠に空きが無い") && missRows[1].includes("PL 長すぎる") && missRows[1].includes("長すぎて枠に入らない"),
  JSON.stringify(missRows)
);
await miss.locator(".plan-miss-head").click();
check("the section folds", (await miss.locator(".plan-miss-row").count()) === 0);
await miss.locator(".plan-miss-head").click();

await p.getByRole("button", { name: "次の日" }).click();
await p.waitForTimeout(1200);
const drafts = async (page = p) => page.locator(".time-block.plan-draft").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
let shown = await drafts();
check(
  "tomorrow shows that day's drafts as dotted blocks with the reason",
  JSON.stringify(shown) === JSON.stringify(["下書き 5:00–6:00 PL 予定日の物(予定日)", "下書き 7:00–8:00 【計画1228】段1(計画)"]),
  JSON.stringify(shown)
);
check("the draft shows a small tag", ((await p.locator(".time-block.plan-draft").first().textContent()) ?? "").includes("下書き・予定日"));
const style = await p.locator(".time-block.plan-draft").first().evaluate((e) => getComputedStyle(e).borderTopStyle);
check("drafts are dotted", style === "dotted", style);

// 押すとタスクを開く
await p.locator(".time-block.plan-draft", { hasText: "PL 予定日の物" }).click();
await p.locator(".modal-panel").waitFor({ timeout: 10_000 });
const values = await p.locator(".modal-panel input, .modal-panel textarea").evaluateAll((els) => els.map((e) => e.value));
check("clicking a draft opens its task", values.includes("PL 予定日の物"), JSON.stringify(values.slice(0, 3)));
await p.locator(".modal-close").first().click();
await p.locator(".modal-panel").waitFor({ state: "detached" });
check("opening does not place it", (await get(S)).timeBlockStart === null);

// 「空きに詰める」を開いている間は、1か月の下書きを出さない
await p.getByRole("button", { name: "空きに詰める" }).click();
await p.waitForTimeout(300);
check("plan drafts hide while fill mode is open", (await p.locator(".time-block.plan-draft").count()) === 0 && (await p.getByRole("button", { name: /下書きを確定/ }).count()) === 0);
await p.getByRole("button", { name: "やめる" }).click();
await p.waitForTimeout(300);
check("they come back after closing fill mode", (await p.locator(".time-block.plan-draft").count()) === 2);

// 確定すると、その日の下書きが時刻になる
await p.getByRole("button", { name: "下書きを確定(2件)" }).click();
await p.waitForTimeout(400);
const toast = p.locator(".app-toast", { hasText: "2件を 5:00–8:00 に置きました" });
check("one toast for the confirmed drafts", (await toast.count()) === 1, (await p.locator(".app-toast").allTextContents()).join(" | "));
await p.waitForTimeout(2500);
const [s1, g1] = await Promise.all([get(S), get(G)]);
check(
  "the tasks got the drafted time blocks",
  s1.timeBlockStart === `${D1}T05:00:00` && s1.timeBlockEnd === `${D1}T06:00:00` && g1.timeBlockStart === `${D1}T07:00:00` && g1.timeBlockEnd === `${D1}T08:00:00`,
  `${s1.timeBlockStart}–${s1.timeBlockEnd} ${g1.timeBlockStart}–${g1.timeBlockEnd}`
);
check("the other drafts are untouched", (await get(U)).timeBlockStart === null && (await get(H)).timeBlockStart === null);
check("no drafts left on that day", (await p.locator(".time-block.plan-draft").count()) === 0 && (await p.getByRole("button", { name: /下書きを確定/ }).count()) === 0);
check("the placed blocks are shown", (await p.locator(".time-block:not(.plan-draft)", { hasText: "PL 予定日の物" }).count()) === 1);
const p1 = await plan();
check("the plan keeps the other days", JSON.stringify(p1.drafts.map(at)) === JSON.stringify(p0.drafts.slice(2).map(at)), JSON.stringify(p1.drafts.map(at)));

// --- PC: 週の格子 ---
await p.goto(`${B}/timeline?mode=week`);
await p.waitForTimeout(1500);
if ((await p.locator(`.cal-day-col[data-day="${D2}"]`).count()) === 0) {
  await p.getByRole("button", { name: "次の週" }).click();
  await p.waitForTimeout(1500);
}
const week = await p.locator(`.cal-day-col[data-day="${D2}"] .cal-block.plan-draft`).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
check(
  "the week shows the drafts per day",
  JSON.stringify(week) === JSON.stringify(["下書き 5:00–6:00 PL 期限の物(期限 " + `${Number(D2.slice(5, 7))}/${Number(D2.slice(8, 10))})`, "下書き 6:00–7:30 【計画1228】段2(計画)"]),
  JSON.stringify(week)
);
check("the confirmed ones are blocks, not drafts", (await p.locator(`.cal-day-col[data-day="${D1}"] .cal-block.plan-draft`).count()) === 0);
check("week drafts are not draggable", (await p.locator(".cal-block.plan-draft[draggable=true]").count()) === 0);
check("no page errors (PC)", errors.length === 0, errors.join(" | "));

// --- スマホ ---
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await phone.newPage();
m.on("pageerror", (e) => errors.push(String(e)));
await m.goto(`${B}/timeline?mode=day`);
await m.waitForTimeout(1500);
await m.getByRole("button", { name: /置く物を選ぶ/ }).first().click();
await m.waitForTimeout(400);
const sheetMiss = m.locator(".tray-sheet .plan-miss");
check("the phone sheet shows the ones that do not fit", ((await sheetMiss.locator(".plan-miss-head").textContent()) ?? "").includes("1か月に入らない物(2)"));
check("the sheet fits the phone width", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await m.locator(".tray-sheet-x").click();
await m.goto(`${B}/timeline?mode=week`);
await m.waitForTimeout(1500);
// スマホの週はスワイプでめくるので、今の週に出ている日の分だけ数える
const cols = await m.locator(".cal-day-col[data-day]").evaluateAll((els) => els.map((e) => e.getAttribute("data-day")));
const expected = p1.drafts.filter((d) => cols.includes(d.date)).length;
const phoneDrafts = await m.locator(".cal-block.plan-draft").count();
check("the phone week shows the drafts of the days in view", cols.length === 7 && phoneDrafts === expected, `${phoneDrafts} vs ${expected}`);
const inside = await m.locator(".cal-block.plan-draft").evaluateAll((els) => els.every((e) => e.getBoundingClientRect().right <= window.innerWidth));
check("phone week drafts stay inside the screen", inside);
check("the phone week has no horizontal overflow", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
// 週の日付を押すと、その日のタイムライン。下書きと「下書きを確定」が、画面の幅に収まる(金・土は、あさってが次の週なので確かめない)
if (cols.includes(D2)) {
  await m.locator(".cal-day-head").nth(cols.indexOf(D2)).click();
  await m.waitForTimeout(1500);
  check("the phone day shows that day's drafts", (await m.locator(".time-block.plan-draft").count()) === 2, String(await m.locator(".time-block.plan-draft").count()));
  const btn = m.getByRole("button", { name: "下書きを確定(2件)" });
  check("the phone day has the confirm button", (await btn.count()) === 1);
  const box = await btn.boundingBox();
  check("the confirm button is inside the screen", !!box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
  check("the phone day has no horizontal overflow", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
} else {
  console.log("SKIP the phone day check (the day after tomorrow is in the next week)");
}
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
