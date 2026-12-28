import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1784: AI の画面の行に、「今日やる」の旗が付いている印を出す。
// 確かめる事: 旗のある物だけに出る・番号が同じ・前の日の旗と自動の旗を見分ける・分類の一覧と「あとで」にも出る・
// 旗を付け外しすると、開いたままの画面の印も変わる・スマホで題名の幅が変わらず、はみ出さない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
const AI = "claude-code:sign1784";
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const db = new Database(process.env.E2E_DB ?? "");
db.pragma("busy_timeout = 5000");
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b, ai) => {
  const r = await fetch(B + p, {
    method: m,
    headers: ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": AI } : { Cookie: COOKIE, "content-type": "application/json" },
    body: b ? JSON.stringify(b) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const made = [];
/** 人間が頼み、AI が質問で返したタスク(「あなたの番」に出る) */
const mk = async (title) => {
  const r = await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI });
  const t = r.json.task;
  made.push(t);
  const q = await req("POST", "/api/questions", { taskId: t.id, text: `「${title}」は、どちらにしますか`, options: ["はい", "いいえ"], purpose: "印の確かめのため" }, true);
  if (q.status >= 300) throw new Error(JSON.stringify(q));
  return t;
};
const flag = (id, on) => req("PATCH", `/api/tasks/${id}`, { today: on });
const numbered = await mk("番号の付いた、題名が少し長めの頼み事を1つ置いておく");
const plain = await mk("旗だけの頼み事");
const none = await mk("旗の無い頼み事");
const old = await mk("きのう旗を付けた頼み事");
const auto = await mk("自動の旗の頼み事");
await flag(numbered.id, true);
await req("PATCH", `/api/tasks/${numbered.id}`, { todayNo: "toggle" });
await flag(plain.id, true);
await flag(old.id, true);
await flag(auto.id, true);
const no = db.prepare("SELECT today_no n FROM tasks WHERE id = ?").get(numbered.id).n;
db.prepare("UPDATE tasks SET today_on = '2020-01-01' WHERE id = ?").run(old.id);
db.prepare("UPDATE tasks SET today_by = 'auto' WHERE id = ?").run(auto.id);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/opt/pw-browsers/chromium" });
const open = async (opts) => {
  const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...opts });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  await ctx.addInitScript((id) => localStorage.setItem("todo:ai-tab", id), AI);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/ai`);
  await p.locator(`#ai-thread-${none.id}`).waitFor();
  return p;
};
const sign = (p, t) => p.locator(`#ai-thread-${t.id} .ai-thread-meta .today-sign`);

const pc = await open({ viewport: { width: 1280, height: 900 } });
check("旗と番号のある物に、同じ番号の印が出る", (await sign(pc, numbered).getAttribute("aria-label")) === `今日やるの${no}番`, await sign(pc, numbered).textContent());
check("旗だけの物に、番号の無い印が出る", (await sign(pc, plain).getAttribute("aria-label")) === "今日やる" && (await sign(pc, plain).locator(".rail-today-no").count()) === 0);
check("旗の無い物に、印は出ない", (await sign(pc, none).count()) === 0);
check("前の日の旗には、印を出さない", (await sign(pc, old).count()) === 0);
check("自動の旗は、点線の印で見分けられる", (await sign(pc, auto).evaluate((e) => getComputedStyle(e).borderStyle)) === "dashed" && (await sign(pc, plain).evaluate((e) => getComputedStyle(e).borderStyle)) === "solid");
const flagColor = async () => {
  const h = await pc.context().newPage();
  await h.goto(`${B}/tasks/${plain.id}`);
  const c = await h.locator(".today-flag.on").first().evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e).borderColor, getComputedStyle(e).backgroundColor].join("|"));
  await h.close();
  return c;
};
check("印の色は、旗のボタンと同じ", (await sign(pc, plain).evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e).borderColor, getComputedStyle(e).backgroundColor].join("|"))) === (await flagColor()));

// 分類の一覧(1行ずつ)
const col = pc.locator(".ai-col", { has: pc.locator(`#ai-thread-${none.id}`) });
await col.locator(".ai-jump-item.mine").click();
const row = (t) => col.locator(".ai-jump-list .ai-jump-row", { hasText: `#${t.seq}` });
check("分類の一覧の行にも、旗のある物だけに出る", (await row(numbered).locator(".today-sign").count()) === 1 && (await row(none).locator(".today-sign").count()) === 0);
check("一覧の行では、言葉を出さない(題名を狭めない)", !((await row(plain).locator(".today-sign").textContent()) ?? "").includes("今日やる"));
await col.locator(".ai-jump-item.mine").click();

// 付け外し(ほかの画面から変えても、開いたままの画面に出る)
await pc.locator(`#ai-thread-${none.id} .ai-thread-head`).click();
await pc.locator(".today-flag.labeled").first().click();
await sign(pc, none).waitFor({ timeout: 10_000 }).catch(() => {});
check("タスクの窓で旗を付けると、後ろの行にも印が出る", (await sign(pc, none).count()) === 1);
await pc.waitForTimeout(1700);
await pc.locator(".today-flag.labeled").first().click();
await sign(pc, none).waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
check("外すと、印も消える", (await sign(pc, none).count()) === 0);
await pc.keyboard.press("Escape");
await flag(plain.id, false);
await sign(pc, plain).waitFor({ state: "detached", timeout: 20_000 }).catch(() => {});
check("ほかの端末で外しても、読み直しで消える", (await sign(pc, plain).count()) === 0);
await flag(plain.id, true);

// 「あとで」にしまった行
await req("POST", `/api/tasks/${plain.id}/aside`, {});
await pc.reload();
await pc.locator(`#ai-thread-${none.id}`).waitFor();
const asideBtn = col.locator(".ai-section-toggle", { hasText: "あとで" });
if ((await asideBtn.getAttribute("aria-expanded")) !== "true") await asideBtn.click();
check("「あとで」の行にも、印が出る", (await col.locator(".ai-aside-row", { hasText: `#${plain.seq}` }).locator(".today-sign").count()) === 1);
await req("DELETE", `/api/tasks/${plain.id}/aside`, {});
await pc.screenshot({ path: `${SP}/ts1784-pc.png` });

for (const width of [390, 340]) {
  const ph = await open({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await sign(ph, numbered).waitFor();
  const w = (t) => ph.locator(`#ai-thread-${t.id} .ai-thread-head`).evaluate((e) => Math.round(e.getBoundingClientRect().width));
  check(`幅${width}: 印があっても、題名の幅は変わらない`, (await w(numbered)) === (await w(none)), `${await w(numbered)} / ${await w(none)}`);
  check(`幅${width}: 横にはみ出さない`, await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const fits = await sign(ph, numbered).evaluate((e) => e.getBoundingClientRect().right <= innerWidth && e.scrollWidth <= e.clientWidth + 1);
  check(`幅${width}: 印が切れない`, fits);
  if (width === 390) {
    await sign(ph, numbered).scrollIntoViewIfNeeded();
    await ph.screenshot({ path: `${SP}/ts1784-phone.png` });
    await ph.locator(".ai-jump-item.mine").tap();
    await ph.locator(".ai-jump-list").waitFor();
    const tw = await ph.locator(".ai-jump-list .ai-jump-row", { hasText: `#${numbered.seq}` }).locator(".ai-jump-title").evaluate((e) => Math.round(e.getBoundingClientRect().width));
    check("スマホの一覧でも、題名の幅が残る(120px 以上)", tw >= 120, `${tw}px`);
    await ph.screenshot({ path: `${SP}/ts1784-phone-list.png` });
  }
  await ph.context().close();
}

for (const t of made) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
check("画面のエラーが無い", errors.length === 0, errors.join(" / "));
await browser.close();
db.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
