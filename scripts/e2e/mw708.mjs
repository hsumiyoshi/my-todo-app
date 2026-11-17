import { chromium } from "playwright-core";
// #708: 広い窓では、タスクのモーダルを 1600px まで広げ、増えた幅を右の欄(コメント)に回す。左の欄は 680px まで。
// 1140px で止めていた時は、広い窓でも右の欄が約 400px で、AI の報告の表が1字ずつ折り返した。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };

const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const t = (await req("POST", "/api/tasks", { title: "MW708 モーダルの幅を確かめる", status: "todo", scheduledDate: today, description: "左の欄の説明。".repeat(30) })).json.task;
const table = ["## ページの中身", "", "| 段 | 書いた事 |", "|---|---|", "| 見出し | 小さな力を、大きな動きに。(英語で Small effort, big motion.) |", "| ABOUT | 「Kassha(カッシャ)」は、日本の個人事業です。 |", "| CONTACT | contact@example.com(押すとメールが開く) |"].join("\n");
await req("POST", `/api/tasks/${t.id}/comments`, { text: table }, "claude-code:haruki");

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
const open = async (width, height) => {
  const ctx = await browser.newContext({ viewport: { width, height } });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  await p.locator(".row", { hasText: "MW708 モーダルの幅を確かめる" }).first().click();
  await p.locator(".task-modal .detail-side .comment-body table, .task-modal .detail-side table").first().waitFor({ timeout: 10_000 });
  await p.waitForTimeout(300);
  const box = async (sel) => p.locator(sel).first().boundingBox();
  return { ctx, p, panel: await box(".modal-panel.task-modal"), main: await box(".task-modal .detail-main"), side: await box(".task-modal .detail-side"), cell: await box(".task-modal .detail-side table td") };
};

// 広い窓(1920px): モーダルは 1600px。右の欄が広く、左の欄は 680px まで
{
  const { ctx, p, panel, main, side, cell } = await open(1920, 1080);
  check("wide: the modal grows to 1600px", !!panel && Math.abs(panel.width - 1600) <= 2, JSON.stringify(panel));
  check("wide: the left column stays at 680px or less", !!main && main.width <= 682, JSON.stringify(main));
  check("wide: the comment column gets the extra width", !!side && side.width >= 820, JSON.stringify(side));
  check("wide: a table cell's first word stays on one line", !!cell && cell.height <= 32, JSON.stringify(cell));
  await p.screenshot({ path: `${SP}/mw708-1920.png` });
  await ctx.close();
}
// 1280px: 窓の幅から 64px を引いた幅。右の欄は前(約 430px)より広い
{
  const { ctx, p, panel, main, side } = await open(1280, 800);
  check("1280: the modal fits the window with margins", !!panel && panel.width <= 1216 + 1 && panel.x >= 31, JSON.stringify(panel));
  check("1280: the comment column is wider than before", !!side && side.width >= 470, JSON.stringify(side));
  check("1280: the comments sit right of the description", !!main && !!side && side.x >= main.x + main.width - 2, JSON.stringify({ main, side }));
  await p.screenshot({ path: `${SP}/mw708-1280.png` });
  await ctx.close();
}
// 2列の下限(1180px): 右の欄は 360px より細くならず、横にはみ出さない
{
  const { ctx, p, panel, side } = await open(1180, 800);
  check("1180: the comment column keeps 360px", !!side && side.width >= 360, JSON.stringify(side));
  check("1180: the modal stays inside the window", !!panel && panel.x >= 0 && panel.x + panel.width <= 1180, JSON.stringify(panel));
  check("1180: no horizontal page scroll", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 1180);
  await ctx.close();
}

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
