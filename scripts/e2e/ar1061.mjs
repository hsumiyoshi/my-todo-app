import { chromium } from "playwright-core";
// #1061: タスクを頼む時に、AI のモデルと effort を決める。scripts/e2e/run.sh から起動する
// - AI の画面の頼む欄で選ぶと、タスクに残り、AI の start_session に aiRun として届く
// - タスクの一覧に「Sonnet・high」のように出る
// - 詳細でも変えられ、指定なしに戻せる。人間の担当のタスクには出さない
// - AI の鍵では変えられない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json", origin: B });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const AI = "claude-code:haruki";
const startSession = async () => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "start_session", arguments: { peek: true } } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(JSON.parse(line.slice(5)).result.content[0].text);
};
const findTask = async (title) => {
  const list = (await req("GET", "/api/tasks?status=todo")).json?.tasks ?? [];
  return list.find((t) => t.title === title);
};
// 頼む欄の列に出すため、事業AI の依頼を1つ作っておく
await req("POST", "/api/tasks", { title: "AR1061 前からある依頼", status: "todo", assigneeType: "ai", assigneeId: AI });
const mine = (await req("POST", "/api/tasks", { title: "AR1061 自分のタスク", status: "todo" })).json.task;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));

  // 1. AI の画面の頼む欄で、モデルと effort を選んで頼む
  await p.goto(B + "/ai");
  const col = p.locator('section.ai-col[aria-label="事業AI"]');
  await col.waitFor({ timeout: 15_000 });
  const ask = col.locator(".ai-ask").first();
  await ask.locator("textarea").fill("AR1061 見積もりを作る");
  const model = ask.getByLabel("この依頼で使う AI のモデル");
  const effort = ask.getByLabel("この依頼で使う effort");
  check("1 書くと、モデルと effort の選びが出る(初めは指定なし)", (await model.inputValue()) === "" && (await effort.inputValue()) === "");
  await model.selectOption("sonnet");
  await effort.selectOption("high");
  await p.screenshot({ path: `${SP}/ar1061-ask.png` });
  await ask.getByRole("button", { name: "頼む", exact: true }).click();
  const toast = p.locator(".app-toast", { hasText: "事業AIに頼みました(Sonnet・high)" });
  await toast.first().waitFor({ timeout: 8000 }).catch(() => {});
  check("1 知らせに、選んだ設定が出る", (await toast.count()) >= 1);
  const t = await findTask("AR1061 見積もりを作る");
  check("1 タスクに残る", t?.aiModel === "sonnet" && t?.aiEffort === "high", JSON.stringify([t?.aiModel, t?.aiEffort]));
  await ask.locator("textarea").fill("AR1061 次の依頼");
  check("1 頼んだ後は、指定なしに戻る(次の依頼に黙って引き継がない)", (await model.inputValue()) === "" && (await effort.inputValue()) === "");
  await ask.locator("textarea").fill("");

  // 2. AI の start_session に aiRun として届く
  const ss = await startSession();
  const item = (ss.delegatedTodo ?? []).find((d) => d.id === t?.id);
  check("2 AI の委任の欄に aiRun が付く", item?.aiRun?.model === "sonnet" && item?.aiRun?.effort === "high", JSON.stringify(item ?? null));
  const other = (ss.delegatedTodo ?? []).find((d) => d.title === "AR1061 前からある依頼");
  check("2 決めていない依頼には aiRun を付けない", !!other && other.aiRun === undefined, JSON.stringify(other ?? null));

  // 3. タスクの一覧に出る
  await p.goto(B + "/todo");
  const row = p.locator(".row", { hasText: "AR1061 見積もりを作る" });
  await row.first().waitFor({ timeout: 10_000 });
  check("3 一覧に「Sonnet・high」と出る", (await row.first().locator(".chip-ai-run").textContent())?.trim() === "Sonnet・high");
  check("3 決めていない依頼には出さない", (await p.locator(".row", { hasText: "AR1061 前からある依頼" }).first().locator(".chip-ai-run").count()) === 0);

  // 4. 詳細で変えられ、指定なしに戻せる
  await p.evaluate((tid) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id: tid } })), t.id);
  await p.locator(".task-modal .modal-head").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(700);
  const dm = p.locator(".task-modal").getByLabel("AI のモデル");
  const de = p.locator(".task-modal").getByLabel("AI の effort");
  check("4 詳細に今の設定が出る", (await dm.inputValue()) === "sonnet" && (await de.inputValue()) === "high");
  await de.selectOption("max");
  await p.waitForTimeout(1500);
  await dm.selectOption("");
  await p.waitForTimeout(1500);
  const t4 = (await req("GET", `/api/tasks/${t.id}`)).json.task;
  check("4 effort を変え、モデルを指定なしに戻せる", t4.aiModel === null && t4.aiEffort === "max", JSON.stringify([t4.aiModel, t4.aiEffort]));
  await p.screenshot({ path: `${SP}/ar1061-detail.png` });
  await p.keyboard.press("Escape");
  await p.waitForTimeout(500);

  // 5. 人間の担当のタスクには出さない
  await p.evaluate((tid) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id: tid } })), mine.id);
  await p.locator(".task-modal .modal-head").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(500);
  check("5 自分のタスクには、モデルと effort を出さない", (await p.locator(".task-modal").getByLabel("AI のモデル").count()) === 0);
  await p.keyboard.press("Escape");
  await ctx.close();

  // 6. スマホの幅でも、頼む欄からはみ出さない
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const q = await phone.newPage();
  q.on("pageerror", (e) => errors.push(String(e)));
  await q.goto(B + "/ai");
  const pask = q.locator(".ai-ask").first();
  await pask.waitFor({ timeout: 15_000 });
  await pask.locator("textarea").fill("AR1061 スマホから頼む");
  const picks = pask.locator(".ai-run-picks");
  await picks.waitFor({ timeout: 5000 }).catch(() => {});
  const box = await picks.boundingBox();
  const sw = await q.evaluate(() => document.documentElement.scrollWidth);
  check("6 スマホでも選びが見え、横にはみ出さない", !!box && box.x >= 0 && box.x + box.width <= 390 && sw <= 390, JSON.stringify({ box, sw }));
  await q.screenshot({ path: `${SP}/ar1061-phone.png` });
  await phone.close();
} finally {
  await browser.close();
}

// 7. AI の鍵では変えられない
const t7 = await findTask("AR1061 前からある依頼");
const ai7 = await req("PATCH", `/api/tasks/${t7.id}`, { aiEffort: "max" }, AI);
check("7 AI の鍵では変えられない(400)", ai7.status === 400 && String(ai7.json?.error ?? "").includes("人間が決めます"), JSON.stringify(ai7));
check("ページのエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
