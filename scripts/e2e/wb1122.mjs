import { chromium } from "playwright-core";
// #1122 の A: おかえりのまとめ。12時間以上あけて開くと、ホームの一番上に1枚だけ出す。
// 前の利用(20時間前)を画面の行き来の記録に置いてから開く。閉じると、開き直しても出ない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const H = 3_600_000;
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const shift = (days) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const ai = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:wb1122" }, body: data ? JSON.stringify(data) : undefined })).json();
const due = (await ai("POST", "/api/tasks", { title: "WB1122 過ぎた締切", status: "todo", assigneeType: "human", steps: ["書類を出す"], dueDate: shift(-30) })).task;
check("setup: a task 30 days overdue (sorts before the seed data)", !!due?.id);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 1. まだ前の利用が無い: 出さない
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  // 人間の側(ログインの合鍵)で送る
  const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const human = (path, init = {}) => fetch(`${B}${path}`, { ...init, headers: { Cookie: cookie, "content-type": "application/json", ...(init.headers ?? {}) } });
  const before = await human("/api/welcome-back");
  check("no previous visit: no card", (await before.json()).card === null);

  // 2. 20時間前に使っていた事にする(画面の行き来の記録)
  const now = Date.now();
  const sid = "wbprev01";
  const posted = await human("/api/page-log", {
    method: "POST",
    body: JSON.stringify({
      entries: [
        { at: new Date(now - 21 * H).toISOString(), kind: "view", path: "/", sid, device: "phone", app: true },
        { at: new Date(now - 20 * H).toISOString(), kind: "modal", path: "/tasks/:id", sid, device: "phone", app: true },
      ],
    }),
  });
  check("setup: the old visit was recorded", posted.ok, String(posted.status));

  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  const card = p.locator("section.welcome-back");
  check("the card shows at the top of home", await card.waitFor({ timeout: 10_000 }).then(() => true, () => false));
  const since = (await card.locator(".welcome-since").textContent()) ?? "";
  check("it says when you last opened (20 hours ago)", since.includes("20時間前"), since);
  check("it lists the overdue deadline", (await card.locator(".welcome-task", { hasText: "WB1122 過ぎた締切" }).count()) === 1);
  check("it shows your turn", ((await card.textContent()) ?? "").includes("あなたの番"));
  const order = await p.evaluate(() => {
    const w = document.querySelector("section.welcome-back");
    const q = document.querySelector(".quick-add-wrap");
    return !!w && !!q && !!(w.compareDocumentPosition(q) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  check("the card comes before the add box", order);
  const fits = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  check("phone: no sideways scroll", fits);
  await p.screenshot({ path: `${SP}/wb1122-phone.png` });

  // 3. 押すとタスクが開く
  await card.locator(".welcome-task", { hasText: "WB1122 過ぎた締切" }).click();
  check("clicking a task opens it", await p.locator(".task-modal").waitFor({ timeout: 5_000 }).then(() => true, () => false));
  await p.keyboard.press("Escape");
  await p.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});

  // 4. 閉じると、開き直しても出ない
  await card.locator(".welcome-close").click();
  check("閉じる hides the card", (await card.count()) === 0);
  await p.waitForTimeout(500);
  await p.reload();
  await p.locator(".view-title").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(1000);
  check("after a reload, the card stays closed", (await p.locator("section.welcome-back").count()) === 0);
  await ctx.close();

  // 5. AI の鍵では読めない
  const res = await fetch(`${B}/api/welcome-back`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:wb1122" } });
  check("ai: an AI key cannot read it (403)", res.status === 403, String(res.status));
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
