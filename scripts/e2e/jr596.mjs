import { chromium } from "playwright-core";
// #596: 定期の仕事の記録(/api/job-runs・MCP の record_job_run / list_job_runs・AI 画面の上の欄)。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const MAIL = "claude-code:mail";
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, ...(actor ? { "X-Actor-Id": actor } : {}), "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  const body = res.content[0].text;
  return res.isError ? { error: body } : JSON.parse(body);
};
const asAi = (method, path, data, actor = MAIL) =>
  fetch(`${B}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(actor ? { "X-Actor-Id": actor } : {}), "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
const TIME = /^\d{1,2}:\d{2}$/;

// --- 受け口(記録が無い時) ---
const empty = await (await asAi("GET", "/api/job-runs")).json();
check("no runs are recorded at the start", Array.isArray(empty.runs) && empty.runs.length === 0, JSON.stringify(empty));
check("reading without a key is refused", (await fetch(`${B}/api/job-runs`)).status === 401);
check("writing without a key is refused", (await fetch(`${B}/api/job-runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status === 401);

// --- スマホ ---
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await ctx.newPage();
const errors = [];
m.on("pageerror", (e) => errors.push(String(e)));
const settle = (page = m) => page.waitForTimeout(700);
const open = async (page = m) => {
  await page.goto(`${B}/ai`);
  await page.locator(".ai-page .page-header").waitFor();
  await settle(page);
};

await open();
check("phone: the chip is hidden while nothing is recorded", (await m.locator(".job-chip").count()) === 0);
check("phone: the panel is not drawn while nothing is recorded", (await m.locator("#job-runs-panel").count()) === 0);

const first = await asAi("POST", "/api/job-runs", { job: "メールの取り込み", summary: "12通を見て、0件を起票" });
const firstBody = await first.json();
check("an AI key records a run", first.status === 201 && firstBody.run?.actor === `ai:${MAIL}` && firstBody.run?.ok === true, JSON.stringify(firstBody));
check("the database stamps the time", Math.abs(Date.parse(firstBody.run?.at) - Date.now()) < 60_000, firstBody.run?.at);
check("a run without a summary is refused", (await asAi("POST", "/api/job-runs", { job: "メールの取り込み" })).status === 400);
check("a key without a name cannot record", (await asAi("POST", "/api/job-runs", { job: "j", summary: "s" }, null)).status === 400);

await open();
const chip = m.locator(".job-chip");
check("phone: the chip appears after the first run", (await chip.count()) === 1);
const chipTime = (await m.locator(".job-chip-time").textContent()) ?? "";
check("phone: the chip shows the time of the last run", TIME.test(chipTime), chipTime);
check("phone: the chip names what it is", ((await chip.textContent()) ?? "").startsWith("定期の仕事"), await chip.textContent());
check("phone: the chip is closed at first", (await chip.getAttribute("aria-expanded")) === "false");
check("phone: the chip is not red when the last run was fine", !(await chip.getAttribute("class")).includes("bad"));
const chipBox = await chip.boundingBox();
const titleBox = await m.locator(".ai-page .page-header .view-title").boundingBox();
check("phone: the chip is at least 44px tall", chipBox.height >= 44, JSON.stringify(chipBox));
check("phone: the chip sits right of the title without overlap", titleBox.x + titleBox.width <= chipBox.x + 1, JSON.stringify({ titleBox, chipBox }));
check("phone: the chip stays inside the screen", chipBox.x >= 0 && chipBox.x + chipBox.width <= 390, JSON.stringify(chipBox));
const scrollW = () => m.evaluate(() => document.documentElement.scrollWidth);
check("phone: the header does not widen the page", (await scrollW()) <= 390, String(await scrollW()));

await chip.tap();
await settle();
const panel = m.locator("#job-runs-panel");
check("phone: tapping the chip opens the list", (await panel.count()) === 1 && (await chip.getAttribute("aria-expanded")) === "true");
check("phone: the list has one run", (await m.locator(".job-run").count()) === 1);
check("phone: the run shows its time", TIME.test((await m.locator(".job-run-time").first().textContent()) ?? ""));
check("phone: the run shows its job", (await m.locator(".job-run-name").first().textContent()) === "メールの取り込み");
check("phone: the run shows its result", (await m.locator(".job-run-summary").first().textContent()) === "12通を見て、0件を起票");
const headerBox = await m.locator(".ai-page .page-header").boundingBox();
const panelBox = await panel.boundingBox();
check("phone: the list opens right under the header", panelBox.y >= headerBox.y + headerBox.height - 1, JSON.stringify({ headerBox, panelBox }));
await m.screenshot({ path: `${SP}/jr596-phone-open.png` });
await chip.tap();
await settle();
check("phone: tapping again closes the list", (await panel.count()) === 0 && (await chip.getAttribute("aria-expanded")) === "false");

// --- 止まった回・長い結果・別の仕事 ---
const LONG = "あ".repeat(120);
await asAi("POST", "/api/job-runs", { job: "朝のまとめ", summary: LONG }, "claude-code:voice");
const stopped = await asAi("POST", "/api/job-runs", { job: "メールの取り込み", summary: "Gmail の道具が無い", ok: false });
check("a stopped run is recorded with ok=false", stopped.status === 201 && (await stopped.json()).run?.ok === false);
await open();
check("phone: the chip turns red when the last run of a job stopped", (await chip.getAttribute("class")).includes("bad"));
check("phone: the label tells that a run stopped", ((await chip.getAttribute("aria-label")) ?? "").includes("止まった回があります"), await chip.getAttribute("aria-label"));
await chip.tap();
await settle();
check("phone: the list shows three runs, newest first", JSON.stringify(await m.locator(".job-run-name").allTextContents()) === JSON.stringify(["メールの取り込み", "朝のまとめ", "メールの取り込み"]));
check("phone: the stopped run is marked", ((await m.locator(".job-run").first().textContent()) ?? "").includes("止まった: Gmail の道具が無い"));
check("phone: only the stopped run is red", (await m.locator(".job-run.bad").count()) === 1);
check("phone: a long result wraps inside the screen", (await scrollW()) <= 390, String(await scrollW()));
const longBox = await m.locator(".job-run-summary").nth(1).boundingBox();
check("phone: the long result stays inside the list", longBox.x >= panelBox.x && longBox.x + longBox.width <= 390, JSON.stringify(longBox));
await m.screenshot({ path: `${SP}/jr596-phone-stopped.png` });

await asAi("POST", "/api/job-runs", { job: "メールの取り込み", summary: "3通を見て、1件を起票" });
await open();
check("phone: the chip is no longer red once the job runs again", !(await chip.getAttribute("class")).includes("bad"));

// --- MCP ---
const rec = await mcp(MAIL, "record_job_run", { job: "メールの取り込み", summary: "5通を見て、0件を起票" });
check("mcp: record_job_run records a run", rec.ok === true && rec.run?.actor === `ai:${MAIL}`, JSON.stringify(rec));
const anon = await mcp(null, "record_job_run", { job: "j", summary: "s" });
check("mcp: a session without a name cannot record", typeof anon.error === "string" && anon.error.includes("X-Actor-Id"), JSON.stringify(anon));
const tooLong = await mcp(MAIL, "record_job_run", { job: "j", summary: "あ".repeat(121) });
check("mcp: a result over 120 characters is refused", typeof tooLong.error === "string" && tooLong.error.includes("120文字まで"), JSON.stringify(tooLong));
const listed = await mcp("claude-code:app-dev", "list_job_runs", { limit: 2 });
check("mcp: list_job_runs reads newest first", JSON.stringify(listed.runs?.map((r) => r.summary)) === JSON.stringify(["5通を見て、0件を起票", "3通を見て、1件を起票"]), JSON.stringify(listed));
const byJob = await mcp("claude-code:app-dev", "list_job_runs", { job: "朝のまとめ" });
check("mcp: list_job_runs filters by job", byJob.runs?.length === 1 && byJob.runs[0].actor === "ai:claude-code:voice", JSON.stringify(byJob));

// --- 名指しの無い委任の差し戻しに、前に報告したAIと持ち場が付く ---
const made = await (await asAi("POST", "/api/tasks", { clientId: "gmail-jr596e2e0001", title: "メール: 書類を返送する", status: "todo", assigneeType: "ai", assigneeId: "", project: "private", tags: ["メール"] })).json();
check("the mail AI files a task for any AI", made.task?.assigneeType === "ai" && made.task?.assigneeId === null && made.task?.status === "todo", JSON.stringify(made.task));
await mcp("claude-code:private", "update_task", { id: made.task.id, status: "doing" });
await mcp("claude-code:private", "complete_task", { purpose: "画面の流れを試すため", id: made.task.id, report: "何の話か: テストの報告です。先に読んで整理した。あなたの分は、ありません" });
const human = (method, path, data) =>
  m.evaluate(async ([method, path, data]) => {
    const r = await fetch(path, { method, headers: data ? { "content-type": "application/json" } : {}, body: data ? JSON.stringify(data) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [method, path, data]);
const rejected = await human("POST", `/api/review/${made.task.id}`, { action: "reject", reason: "結果を待つ" });
check("the human asks to continue", rejected.status === 200, JSON.stringify(rejected));
const dev = await mcp("claude-code:app-dev", "start_session", {});
const hit = dev.rejected?.find((r) => r.task?.id === made.task.id);
check("the follow-up reaches another AI too, with who reported and whose area it is", hit?.reportedBy === "ai:claude-code:private" && hit?.task?.project === "private" && hit?.task?.assigneeId === null && hit?.task?.assigneeType === "ai", JSON.stringify(hit));

// --- PC ---
const pcCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await pcCtx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await pcCtx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await open(p);
const pcChip = p.locator(".job-chip");
check("pc: the chip is in the header", (await pcChip.count()) === 1 && TIME.test((await p.locator(".job-chip-time").textContent()) ?? ""));
const pcChipBox = await pcChip.boundingBox();
const pcBell = await p.locator(".ai-page .page-header .bell-btn").first().boundingBox();
check("pc: the chip sits left of the bell without overlap", pcChipBox.x + pcChipBox.width <= pcBell.x + 1, JSON.stringify({ pcChipBox, pcBell }));
const before = await p.locator(".ai-page .page-header").boundingBox();
await pcChip.click();
await settle(p);
const pcPanel = await p.locator("#job-runs-panel").boundingBox();
check("pc: the list opens under the header", pcPanel && pcPanel.y >= before.y + before.height - 1, JSON.stringify(pcPanel));
check("pc: the list shows every run", (await p.locator(".job-run").count()) === 5, String(await p.locator(".job-run").count()));
const cols = await p.locator(".ai-cols, .ai-page .empty").first().boundingBox();
check("pc: the conversations stay below the list", cols && cols.y >= pcPanel.y + pcPanel.height - 1, JSON.stringify({ cols, pcPanel }));
const row = await p.locator(".job-run").first().evaluate((el) => [...el.children].map((c) => Math.round(c.getBoundingClientRect().top)));
check("pc: time, job and result sit on one line", Math.max(...row) - Math.min(...row) <= 4, JSON.stringify(row));
await p.screenshot({ path: `${SP}/jr596-pc-open.png` });
await p.keyboard.press("Tab");
await pcChip.focus();
await p.keyboard.press("Enter");
await settle(p);
check("pc: the keyboard closes the list", (await p.locator("#job-runs-panel").count()) === 0);

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
