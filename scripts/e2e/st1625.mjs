import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1625 の3つ目の段: 統計の画面に、AI の報告への返し方を、選択肢を付ける前と後で並べる。
// 確かめる事: 前と後の2列・割合・待った時間・手の止まった話・私用の話は人間の画面だけ・スマホで横に動かない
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
const AI = "claude-code:haruki";
const db = new Database(process.env.E2E_DB ?? "");
db.pragma("busy_timeout = 5000");
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const add = async (title, project) =>
  (await (await fetch(`${B}/api/tasks`, { method: "POST", headers: { Cookie: COOKIE, "content-type": "application/json" }, body: JSON.stringify({ title, project, status: "todo", assigneeType: "ai", assigneeId: AI }) })).json()).task;

// 見本のデータの報告と判断が混ざらないように、数える物だけにする
db.exec("DELETE FROM activity_log WHERE action = 'review'; DELETE FROM activity_log WHERE action = 'comment'; DELETE FROM aside_log; DELETE FROM questions");
const NOW = Date.now();
const at = (days, min = 0) => new Date(NOW + days * 86_400_000 + min * 60_000).toISOString();
const log = (id, when, actor, action, detail) => db.prepare("INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)").run(id, actor, action, JSON.stringify(detail), when);
const D = [{ ask: "見出し", options: ["短い方", "長い方"], pick: null, why: null }];
const TAPPED = "1ア\n\n【記号の意味】\n1. 見出し → ア「短い方」で進める";
const one = async (title, days, waitMin, result, reason, project = "company", decisions = true) => {
  const t = await add(title, project);
  log(t.id, at(days), `ai:${AI}`, "comment", { kind: "report", text: "報告", ...(decisions ? { decisions: D } : {}) });
  log(t.id, at(days, waitMin), "human", "review", { result, reason });
};
await one("【展示会】前の1", -6, 120, "reject", "直して", "company", false);
await one("【展示会】前の2", -6, 90, "reject", "直して", "company", false);
await one("前の3", -6, 10, "approve", null, "company", false);
await one("【展示会】後の1", -3, 5, "reject", TAPPED);
await one("【展示会】後の2", -2, 15, "reject", "直して");
await one("【私の話】後の3", -2, 25, "reject", "直して", "private");
await one("後の4", -2, 20, "approve", null);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  for (const [name, viewport] of [["pc", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport, timezoneId: "Asia/Tokyo" });
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${name}: ${String(e)}`));
    await p.goto(`${B}/stats`);
    const card = p.locator('[data-part="replies"]');
    await card.locator(".reply-stats").first().waitFor({ timeout: 15_000 });
    const row = async (label) => (await card.locator("tr", { hasText: label }).first().locator("td").allTextContents()).join(" | ");
    if (name === "pc") {
      check("1. 前と後の列が出る", (await card.locator(".reply-stats").first().locator("thead th").count()) === 3);
      check("1. 報告の数", (await row("AI の報告")) === "3 | 4", await row("AI の報告"));
      check("1. 押して返した", (await row("押して返した")) === "0(0%) | 1(25%)", await row("押して返した"));
      check("1. 文を打って返した", (await row("文を打って返した")) === "2(67%) | 2(50%)", await row("文を打って返した"));
      check("1. 返すまでの時間", (await row("真ん中の値")) === "1.5時間 | 18分", await row("真ん中の値"));
      check("1. 1時間を越えた", (await row("1時間を越えた")) === "2(67%) | 0(0%)", await row("1時間を越えた"));
      check("1. 数えていない所は、0 と書かない", (await row("「あとで」にした回数")) === "— | 0", await row("「あとで」にした回数"));
      const topics = await card.locator('[aria-label="手が止まった話"] tbody th').allTextContents();
      check("1. 手の止まった話が並ぶ", topics.length === 2 && topics.includes("展示会") && topics.includes("私の話"), topics.join(","));
      const ai = await (await fetch(`${B}/api/stats`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI } })).json();
      check("1. AI には、私用の話を渡さない", ai.replies.now.reports === 3 && !JSON.stringify(ai.replies).includes("私の話"), JSON.stringify(ai.replies.topics));
    } else {
      check("2. スマホで横に動かない", (await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
      const cut = await card.evaluate((el) => [...el.querySelectorAll(".reply-stats")].some((t) => t.getBoundingClientRect().right > el.getBoundingClientRect().right + 0.5));
      check("2. 表が枠からはみ出さない", !cut);
    }
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: `${SP}/st1625-${name}.png` });
    await ctx.close();
  }
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
