import { chromium } from "playwright-core";
// #1365: ホームと一覧の行の優先度チップで、P0〜P3 となしの全部から選べる(前は「P1 を付ける・外す」だけだった)。
// 確かめる事: 選択肢が詳細と同じ5つ・P0/P3/なしを選ぶとタスクの優先度が変わる・選んでもタスクの窓が開かない・
// 一覧(/todo)の行でも同じ・スマホの幅では行のチップは表示だけ(選べない)。scripts/e2e/run.sh から起動する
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

const req = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "e2e:seed" }, body: data ? JSON.stringify(data) : undefined })).json();
const prio = async (id) => (await req("GET", `/api/tasks/${id}`)).task.priority;
const d = new Date();
const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const task = (await req("POST", "/api/tasks", { title: "PR1365 優先度を選ぶ行", status: "todo", scheduledDate: today, assigneeType: "human" })).task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

// PC: ホーム(ホライズン)と一覧の行
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`PC: ${String(e)}`));

  await p.goto(`${B}/`);
  const row = p.locator(".horizon-group .row", { hasText: "PR1365 優先度を選ぶ行" }).first();
  await row.waitFor({ timeout: 15_000 });
  await row.hover();
  const sel = row.locator(".prio-chip select");
  const labels = (await sel.locator("option").allTextContents()).map((s) => s.trim());
  check("home row: the picker offers none and P0–P3", JSON.stringify(labels) === JSON.stringify(["P: なし", "P0 緊急", "P1 高", "P2 中", "P3 低"]), JSON.stringify(labels));

  for (const [value, want] of [["0", 0], ["3", 3], ["2", 2], ["", null]]) {
    await sel.selectOption(value);
    let got;
    for (let i = 0; i < 20; i++) {
      got = await prio(task.id);
      if (got === want) break;
      await p.waitForTimeout(200);
    }
    check(`home row: choosing ${value === "" ? "none" : `P${value}`} sets the priority`, got === want, String(got));
  }
  await p.waitForTimeout(800);
  check("home row: the chip shows P– again after none", ((await row.locator(".prio-chip").textContent()) ?? "").startsWith("P–"));

  // 押しても、行の動き(タスクの窓を開く)に渡さない
  await row.hover();
  await sel.click();
  await p.keyboard.press("Escape");
  await p.waitForTimeout(500);
  check("home row: clicking the chip does not open the task window", (await p.locator(".task-modal").count()) === 0);
  await p.screenshot({ path: `${SP}/pr1365-home-PC.png` });

  // 一覧(/todo)の行も同じチップ
  await p.goto(`${B}/todo`);
  const lrow = p.locator(".row", { hasText: "PR1365 優先度を選ぶ行" }).first();
  await lrow.waitFor({ timeout: 15_000 });
  await lrow.hover();
  await lrow.locator(".prio-chip select").selectOption("1");
  let got;
  for (let i = 0; i < 20; i++) {
    got = await prio(task.id);
    if (got === 1) break;
    await p.waitForTimeout(200);
  }
  check("list row: choosing P1 sets the priority", got === 1, String(got));
  await ctx.close();
}

// スマホ: 行のチップは表示だけ(押し間違いで変わらない。優先度は詳細で変える)
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await p.goto(`${B}/`);
  const row = p.locator(".horizon-group .row", { hasText: "PR1365 優先度を選ぶ行" }).first();
  await row.waitFor({ timeout: 15_000 });
  check("phone row: the chip has no picker", (await row.locator(".prio-chip select").count()) === 0);
  check("phone: no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await ctx.close();
}

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
