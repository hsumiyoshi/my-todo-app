import { chromium } from "playwright-core";
// #1478: 今日やりたい事と、今日の準備。今日やるの行の「✎ 今日やりたい事」で1行書き、「AI に準備を頼む」か「メモだけ」。
// 一言の下に準備の様子(頼んだ → AIが準備中 → 準備できた)。タスクの窓の上にも一言と準備した物。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const call = async (method, path, data, ai) => {
  const headers = ai ? { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ai, "content-type": "application/json" } : { Cookie: cookie, "content-type": "application/json" };
  const r = await fetch(`${B}${path}`, { method, headers, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const AI = "claude-code:haruki";

const made = [];
try {
  const A = (await call("POST", "/api/tasks", { title: "TD1478 見積の比較表", status: "todo", project: "company" })).json.task;
  const M = (await call("POST", "/api/tasks", { title: "TD1478 振り返りを書く", status: "todo" })).json.task;
  made.push(A, M);
  for (const t of [A, M]) await call("PATCH", `/api/tasks/${t.id}`, { today: true });

  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  const rowA = p.locator(".today-row", { hasText: A.title });
  const rowM = p.locator(".today-row", { hasText: M.title });
  await rowA.waitFor({ timeout: 15_000 });

  // 1. 「✎ 今日やりたい事」で1行の欄。メモだけは頼まない
  await rowM.getByRole("button", { name: "✎ 今日やりたい事" }).click();
  check("1. 持ち場の無いタスクは、頼む AI を選べる", (await rowM.getByRole("combobox", { name: "準備を頼む AI" }).count()) === 1);
  await rowM.getByRole("textbox", { name: "今日やりたい事" }).fill("止まった3件を見る");
  await rowM.getByRole("button", { name: "メモだけ" }).click();
  await rowM.locator(".today-wish").waitFor({ timeout: 10_000 });
  check("1. メモだけ: 一言が出て、準備の行は無い", ((await rowM.locator(".today-wish").textContent()) ?? "").includes("止まった3件を見る") && (await rowM.locator(".today-prep").count()) === 0);
  const kidsM = (await call("GET", `/api/tasks/${M.id}`)).json;
  check("1. メモだけでは子タスクを作らない", (kidsM.children ?? []).length === 0, JSON.stringify((kidsM.children ?? []).map((c) => c.title)));

  // 2. 「AI に準備を頼む」(Enter でも頼む)。一言の下に「準備: 頼んだ」
  await rowA.getByRole("button", { name: "✎ 今日やりたい事" }).click();
  check("2. 持ち場のあるタスクは、AI を選ばない(持ち場の AI が拾う)", (await rowA.getByRole("combobox", { name: "準備を頼む AI" }).count()) === 0);
  const input = rowA.getByRole("textbox", { name: "今日やりたい事" });
  await input.fill("前回の3社と並べて差を見たい");
  await input.press("Enter");
  await rowA.locator(".today-prep").waitFor({ timeout: 10_000 });
  const prepText = (await rowA.locator(".today-prep").textContent()) ?? "";
  check("2. 一言の下に「準備: 頼んだ」", ((await rowA.locator(".today-wish").textContent()) ?? "").includes("前回の3社と並べて差を見たい") && prepText.includes("準備: 頼んだ"), prepText);
  const today = (await call("GET", "/api/today")).json;
  const prep = today.tasks.find((t) => t.id === A.id)?.todayPrep;
  check("2. 子タスク「準備: 題名」ができる", !!prep && prep.state === "asked", JSON.stringify(prep));
  const child = (await call("GET", `/api/tasks/${prep.id}`)).json.task;
  check("2. 子タスクは AI の担当・持ち場を受け継ぐ・締切は今日", child.title === `準備: ${A.title}` && child.assigneeType === "ai" && child.project === "company" && child.dueDate === today.date, JSON.stringify([child.title, child.assigneeType, child.project, child.dueDate]));
  made.push(child);

  // 3. AI が着手すると「AIが準備中」、報告すると「準備できた」。日中、一言の下の1行で進み具合が分かる
  await call("POST", `/api/tasks/${child.id}/claim`, {}, AI);
  await p.reload();
  await rowA.locator(".today-prep").waitFor({ timeout: 10_000 });
  check("3. AI が着手すると「AIが準備中」", ((await rowA.locator(".today-prep").textContent()) ?? "").includes("AIが準備中"), await rowA.locator(".today-prep").textContent());
  const report = "何の話か: 見積の比較表の準備です。前回の3社の見積を1枚の表にしました。差の大きい3項目に印を付けました。\nあなたの分は、ありません。";
  const done = await call("PATCH", `/api/tasks/${child.id}`, { status: "done", report }, AI);
  check("3. AI が報告できる", done.status === 200, JSON.stringify(done.json).slice(0, 120));
  await p.reload();
  await rowA.locator(".today-prep.ready").waitFor({ timeout: 10_000 });
  check("3. 報告すると「準備できた」と「報告を見る」", ((await rowA.locator(".today-prep").textContent()) ?? "").includes("準備できた") && (await rowA.getByRole("button", { name: /報告を見る/ }).count()) === 1);
  await p.screenshot({ path: `${SP}/td1478-home.png` });

  // 4. タスクの窓の上に、一言と準備した物
  await rowA.locator(".today-row-main").click();
  const box = p.locator(".today-wish-box");
  await box.waitFor({ timeout: 10_000 });
  const boxText = (await box.textContent()) ?? "";
  check("4. タスクの窓の上に、一言と準備した物", boxText.includes("前回の3社と並べて差を見たい") && boxText.includes("準備できた") && boxText.includes("差の大きい3項目"), boxText.slice(0, 160));
  await p.keyboard.press("Escape");

  // 5. 一言を押すと書き直せる。準備が開いている時に頼み直すと、子タスクは増やさずコメントで渡す
  await rowM.locator(".today-wish-text").click();
  const inM = rowM.getByRole("textbox", { name: "今日やりたい事" });
  check("5. 一言を押すと、書いた文のまま欄が開く", (await inM.inputValue()) === "止まった3件を見る");
  await rowM.getByRole("button", { name: "やめる" }).click();

  // 6. スマホの幅: 欄を開いても横にはみ出さない
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.setViewportSize({ width: 390, height: 844 });
  await m.goto(`${B}/`);
  const mRow = m.locator(".today-row", { hasText: M.title });
  await mRow.waitFor({ timeout: 15_000 });
  await mRow.locator(".today-wish-text").click();
  await mRow.getByRole("textbox", { name: "今日やりたい事" }).waitFor();
  const over = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("6. スマホ: 欄を開いても横にはみ出さない", !over);
  await m.screenshot({ path: `${SP}/td1478-phone.png` });
  await m.close();
} finally {
  for (const t of made.reverse()) await call("DELETE", `/api/tasks/${t.id}`);
}
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
