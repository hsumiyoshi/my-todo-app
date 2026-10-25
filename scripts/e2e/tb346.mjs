import { chromium } from "playwright-core";
// #346: タイムラインの「空きに詰める」。scripts/e2e/run.sh から起動する
// - 選んだ範囲の空きに、締切の近い物 → その日の予定 → 優先度の順で、見積もりの長さで下書きを並べる。置いてある予定は避ける
// - 下書きを押すと外れて次の候補が詰まる。「確定」でまとめて置き、「取り消す」で全件戻る
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = (m, path, body) => fetch(`${B}${path}`, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const add = async (body) => (await (await req("POST", "/api/tasks", { status: "todo", ...body })).json()).task;
const get = async (t) => (await (await req("GET", `/api/tasks/${t.id}`)).json()).task;

// 明日を組む。候補を数えられるよう、種の Todo を片付けてから入れる
const seeded = (await (await req("GET", "/api/tasks?status=todo")).json()).tasks ?? [];
for (const t of seeded) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
const T = day(1);
const near = await add({ title: "TB 締切が近い", dueDate: day(2), estimateMin: 30 });
const sched = await add({ title: "TB 明日の予定", scheduledDate: T, estimateMin: 45, priority: 2 });
const p1 = await add({ title: "TB 優先度1", estimateMin: 60, priority: 1 });
const long = await add({ title: "TB 長すぎる", estimateMin: 240 });
await add({ title: "TB 置いてある", timeBlockStart: `${T}T10:00:00`, timeBlockEnd: `${T}T10:30:00` });
await add({ title: "TB AI担当", assigneeType: "ai" });
await add({ title: "TB 寝かせた", status: "backlog" });
await add({ title: "TB 今日の予定", scheduledDate: day(0) });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/timeline`);
await p.waitForTimeout(1200);
await p.getByRole("button", { name: "次の日" }).click();
await p.waitForTimeout(1000);
await p.getByRole("button", { name: "空きに詰める" }).click();
const [from, to] = [p.locator(".fill-range input").nth(0), p.locator(".fill-range input").nth(1)];
check("other days start at 9:00 for 2 hours", (await from.inputValue()) === "09:00" && (await to.inputValue()) === "11:00", `${await from.inputValue()}–${await to.inputValue()}`);
await to.fill("13:00");
await p.waitForTimeout(300);
const drafts = async () => p.locator(".time-block.draft").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
let shown = await drafts();
check(
  "near deadline first, then that day's plan, then priority; around the placed block; too long is skipped",
  JSON.stringify(shown) ===
    JSON.stringify([
      "下書き 9:00–9:30 TB 締切が近い。押すと外す",
      "下書き 10:30–11:15 TB 明日の予定。押すと外す",
      "下書き 11:15–12:15 TB 優先度1。押すと外す",
    ]),
  JSON.stringify(shown)
);
check("the summary counts the drafts", ((await p.locator(".fill-sum").textContent()) ?? "").includes("3件・計135分"));

// 押すと外れ、次の候補が詰まる
await p.locator(".time-block.draft", { hasText: "TB 明日の予定" }).click();
await p.waitForTimeout(300);
shown = await drafts();
check(
  "a removed draft leaves and the next one moves up",
  JSON.stringify(shown) === JSON.stringify(["下書き 9:00–9:30 TB 締切が近い。押すと外す", "下書き 10:30–11:30 TB 優先度1。押すと外す"]),
  JSON.stringify(shown)
);

await p.getByRole("button", { name: "確定(2件)" }).click();
await p.waitForTimeout(400);
check("confirming closes the drafts", (await p.locator(".time-block.draft").count()) === 0 && (await p.locator(".fill-bar").count()) === 0);
const toast = p.locator(".app-toast", { hasText: "2件を 9:00–11:30 に置きました" });
check("one toast for all placed", (await toast.count()) === 1, (await p.locator(".app-toast").allTextContents()).join(" | "));
await p.waitForTimeout(2500);
let [a, c, b] = await Promise.all([get(near), get(p1), get(sched)]);
check("placed at the drafted times", a.timeBlockStart === `${T}T09:00:00` && a.timeBlockEnd === `${T}T09:30:00` && c.timeBlockStart === `${T}T10:30:00` && c.timeBlockEnd === `${T}T11:30:00`, `${a.timeBlockStart} ${c.timeBlockStart}–${c.timeBlockEnd}`);
check("placing sets the day too", a.scheduledDate === T && c.scheduledDate === T, `${a.scheduledDate} ${c.scheduledDate}`);
check("the removed one stays unplaced", b.timeBlockStart === null);
check("too long one stays unplaced", (await get(long)).timeBlockStart === null);

// 取り消すと全件戻る
await toast.getByRole("button", { name: "取り消す" }).click();
await p.waitForTimeout(2500);
[a, c] = await Promise.all([get(near), get(p1)]);
check("undo takes all of them back", a.timeBlockStart === null && c.timeBlockStart === null && a.scheduledDate === null && c.scheduledDate === null, `${a.timeBlockStart} ${c.timeBlockStart} ${a.scheduledDate} ${c.scheduledDate}`);
check("undo restores the estimates", a.estimateMin === 30 && c.estimateMin === 60, `${a.estimateMin} ${c.estimateMin}`);

// やめると下書きは消え、何も置かない
await p.getByRole("button", { name: "空きに詰める" }).click();
await p.waitForTimeout(300);
check("drafts come back on reopening", (await p.locator(".time-block.draft").count()) > 0);
await p.getByRole("button", { name: "やめる" }).click();
check("cancel clears the drafts", (await p.locator(".time-block.draft").count()) === 0);

// 過ぎた日は組まない
await p.getByRole("button", { name: "前の日" }).click();
await p.waitForTimeout(600);
await p.getByRole("button", { name: "前の日" }).click();
await p.waitForTimeout(800);
check("no fill on past days", (await p.getByRole("button", { name: "空きに詰める" }).count()) === 0);

// スマホ: 今日は今から。欄が画面の幅に収まる
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await phone.newPage();
m.on("pageerror", (e) => errors.push(String(e)));
await m.goto(`${B}/timeline`);
await m.waitForTimeout(1200);
await m.getByRole("button", { name: "空きに詰める" }).click();
await m.waitForTimeout(300);
const now = new Date();
const expect = Math.min(Math.ceil((now.getHours() * 60 + now.getMinutes()) / 15) * 15, 24 * 60 - 15);
const hhmm = (v) => `${String(Math.floor(v / 60) % 24).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
const got = await m.locator(".fill-range input").first().inputValue();
check("today starts from now (rounded up to 15 minutes)", got === hhmm(expect), `${got} vs ${hhmm(expect)}`);
check("the fill bar fits the phone width", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
