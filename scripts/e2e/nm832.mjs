import { chromium, devices } from "playwright-core";
import Database from "better-sqlite3";
// #832: 名指しが外れた依頼を、人間が自分の担当にしたら、AI の画面の「あなたの番」から外す。
// 「自分で続ける」に移り、やりとりは事業AI の列に残る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const DB = process.env.E2E_DB ?? "";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const BIZ = "claude-code:haruki";
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const human = async (method, path, data) =>
  (await fetch(B + path, { method, headers: { "content-type": "application/json", cookie: COOKIE, origin: B }, body: data ? JSON.stringify(data) : undefined })).json();

// 人間が事業AI に頼み、事業AI が答えただけで、24時間後に名指しが外れた形を作る(外す処理と同じ記録を書く)
const { task } = await human("POST", "/api/tasks", { title: "NM832 部品を注文する", status: "todo", assigneeType: "ai", assigneeId: BIZ });
await human("POST", `/api/tasks/${task.id}/comments`, { text: "どうつなぐの?" });
// start_session で人間のコメントを受け取ってから答える(#879。読まずに書くと断る。start_session が返した物は読んだとする)
await mcp(BIZ, "start_session", {});
await mcp(BIZ, "add_comment", { id: task.id, text: "線でつなぎます" });
{
  const db = new Database(DB);
  const now = new Date().toISOString();
  db.prepare("UPDATE tasks SET assignee_id = NULL, updated_by = 'system', updated_at = ? WHERE id = ?").run(now, task.id);
  db.prepare("INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (?, 'system', 'release', ?, ?)").run(
    task.id,
    JSON.stringify({ reason: "ai_unstarted", releasedAssignee: BIZ, releasedClaim: null }),
    now
  );
  db.close();
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const mineOf = async (col) => Number((await col.locator(".ai-col-title .ai-mine-count").textContent().catch(() => "0")) || 0);

// 広い画面: 事業AI の列
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(e.message));
await p.goto(`${B}/ai`);
const col = p.locator('section.ai-col[aria-label="事業AI"]');
const th = col.locator(`#ai-thread-${task.id}`);
await th.waitFor();
check("before: the released request is in your turn", (await th.getAttribute("class")).includes("phase-released"), await th.getAttribute("class"));
check("before: it says nobody picked it up", ((await th.locator(".ai-turn").textContent()) ?? "").includes("名指しが外れ、誰も拾っていません"));
const before = await mineOf(col);
check("before: your turn counts it", before >= 1, String(before));

// 人間が担当を自分に戻す(担当の欄と同じ送り方)
await human("PATCH", `/api/tasks/${task.id}`, { assigneeType: "human" });
await p.reload();
await col.waitFor();
const after = await mineOf(col);
check("after: your turn no longer counts it", after === before - 1, `${before} -> ${after}`);
check(
  "after: it is not shown as released",
  (await col.locator(`#ai-thread-${task.id}.phase-released`).count()) === 0
);
const yours = col.locator(".ai-jump-item.yours");
check("after: it is under 自分で続ける", (await yours.count()) === 1 && Number(await yours.locator(".ai-jump-n").textContent()) >= 1);
await yours.click();
const row = p.locator(".ai-jump-list, [id^=ai-jump-list-]").getByText("NM832 部品を注文する");
check("after: the 自分で続ける list names the task", (await row.count()) >= 1);
// 一覧の行は、タスクの画面(モーダル)を開く(#1094)。閉じてから、たたんだ「自分で続ける」の欄を開いて見る
await row.first().click();
const modal = p.locator(".task-modal");
await modal.waitFor({ timeout: 10_000 });
check("after: the row opens the task modal", (await modal.textContent()).includes("NM832 部品を注文する"));
await modal.locator(".modal-close").click();
await modal.waitFor({ state: "detached", timeout: 5_000 });
await col.locator("button.ai-section-toggle", { hasText: "自分で続ける" }).click();
const moved = col.locator(`#ai-thread-${task.id}`);
await moved.waitFor();
check("after: the thread is still in the 事業AI column, marked as yours", (await moved.getAttribute("class")).includes("phase-yours"), await moved.getAttribute("class"));
await p.screenshot({ path: `${SP}/nm832-desktop.png` });

// スマホ: 事業AI のタブの数にも入らない
const phone = await browser.newContext({ ...devices["iPhone 13"] });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await phone.newPage();
m.on("pageerror", (e) => errors.push(e.message));
await m.goto(`${B}/ai`);
const tab = m.getByRole("tab", { name: /^事業AI/ });
await tab.waitFor();
await tab.click();
const tabCount = Number((await tab.locator(".ai-mine-count").textContent().catch(() => "0")) || 0);
check("phone: the 事業AI tab count matches the column", tabCount === after, `${tabCount} vs ${after}`);
check("phone: the task is not in your turn", (await m.locator(`#ai-thread-${task.id}.phase-released`).count()) === 0);
await m.screenshot({ path: `${SP}/nm832-phone.png` });

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
if (fail) {
  console.log(`FAILED ${fail}`);
  process.exit(1);
}
console.log("ALL PASS");
