import { chromium } from "playwright-core";
// #1370: タスクの窓(モーダル)の中で完了にしたら、保存できた後に窓を閉じる。
// 確かめる事: 完了にすると窓が閉じ、台帳も完了になる・「完了にしました」の知らせから取り消せる・
// 完了以外(Doing)では閉じない・保存に失敗した時は閉じずにエラーを出す・スマホの幅でも閉じる。scripts/e2e/run.sh から起動する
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
const statusOf = async (id) => (await req("GET", `/api/tasks/${id}`)).task.status;
const waitStatus = async (id, want) => {
  let got;
  for (let i = 0; i < 30; i++) {
    got = await statusOf(id);
    if (got === want) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  return got;
};
const d = new Date();
const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const newTask = async (title) => (await req("POST", "/api/tasks", { title, status: "todo", scheduledDate: today, assigneeType: "human" })).task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

/** ホームの行を押して窓を開き、状態を選ぶ */
async function openAndPick(p, title, label) {
  await p.goto(`${B}/`);
  const row = p.locator(".horizon-group .row", { hasText: title }).first();
  await row.waitFor({ timeout: 15_000 });
  await row.locator(".row-title").click();
  const modal = p.locator(".task-modal");
  await modal.waitFor({ timeout: 10_000 });
  await modal.locator(".status-picker .meta-chip").first().click();
  await p.locator(".status-grid-item", { hasText: label }).first().click();
  return modal;
}
const closed = (p) =>
  p
    .locator(".task-modal")
    .waitFor({ state: "detached", timeout: 6_000 })
    .then(() => true, () => false);

for (const [label, opts] of [
  ["PC", { viewport: { width: 1280, height: 900 } }],
  ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
]) {
  const ctx = await browser.newContext(opts);
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${label}: ${String(e)}`));

  // 1. 完了にすると、保存できた後に窓が閉じる。知らせから取り消せる
  const a = await newTask(`DC1370 ${label} 完了で閉じる`);
  await openAndPick(p, a.title, "Done");
  check(`${label}: choosing Done closes the window`, await closed(p));
  check(`${label}: the task is saved as done`, (await waitStatus(a.id, "done")) === "done");
  const toast = p.locator(".app-toast", { hasText: "を完了にしました" });
  check(`${label}: a "completed" toast is shown`, await toast.waitFor({ timeout: 5_000 }).then(() => true, () => false));
  await p.screenshot({ path: `${SP}/dc1370-closed-${label}.png` });
  await toast.locator("button", { hasText: "取り消す" }).click();
  check(`${label}: undo from the toast puts it back to Todo`, (await waitStatus(a.id, "todo")) === "todo");

  // 2. 完了以外(Doing)では閉じない
  const b = await newTask(`DC1370 ${label} Doing では閉じない`);
  const modalB = await openAndPick(p, b.title, "Doing");
  check(`${label}: the Doing change is saved`, (await waitStatus(b.id, "doing")) === "doing");
  await p.waitForTimeout(1500);
  check(`${label}: choosing Doing keeps the window open`, await modalB.isVisible());
  await p.keyboard.press("Escape");
  await p.waitForTimeout(500);

  // 3. 保存に失敗した時は、閉じずにエラーを出す(台帳の答えを 400 に差し替える)
  const c = await newTask(`DC1370 ${label} 失敗では閉じない`);
  await p.route(`**/api/tasks/${c.id}`, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "テストで断りました" }) })
      : route.continue()
  );
  const modalC = await openAndPick(p, c.title, "Done");
  const err = modalC.locator(".save-state.error");
  check(`${label}: a failed save shows an error`, await err.waitFor({ timeout: 6_000 }).then(() => true, () => false), (await err.textContent().catch(() => "")) ?? "");
  await p.waitForTimeout(1000);
  check(`${label}: a failed save keeps the window open`, await modalC.isVisible());
  check(`${label}: the task stays Todo when the save fails`, (await statusOf(c.id)) === "todo");
  await p.screenshot({ path: `${SP}/dc1370-failed-${label}.png` });
  await p.unroute(`**/api/tasks/${c.id}`);
  await ctx.close();
}

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
