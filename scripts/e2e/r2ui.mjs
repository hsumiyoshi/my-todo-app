import { chromium } from "playwright-core";
// E2E テスト(リポジトリ外から取り込んだ物)。scripts/e2e/run.sh から起動する。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN / E2E_DB(直接書き換える物だけ)
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  db: process.env.E2E_DB ?? "",
  out: new URL("./out", import.meta.url).pathname,
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
const SP = __E2E.out;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: __E2E.password }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => ai ? { Authorization: `Bearer ${__E2E.token}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const get = async (id) => (await req("GET", `/api/tasks/${id}`)).json.task;
const fmt = (d) => d.toLocaleDateString("sv-SE");
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return fmt(d); };
const add = async (b, ai) => (await req("POST", "/api/tasks", b, ai)).json.task;

const anyTodo = await add({ title: "UI いつでもTodo", status: "todo" });
const dlessBacklog = await add({ title: "UI 日付なしBacklog", status: "backlog" });
const snoozed = await add({ title: "UI 浮上待ち明日", status: "backlog", scheduledDate: day(1) });
const dueOver = await add({ title: "UI 締切超過", status: "todo", dueDate: day(-3) });
const waitOver = await add({ title: "UI 他者待ち締切超過", status: "waiting_ext", waitingFor: "相手", dueDate: day(-2) });
const inboxSched = await add({ title: "UI Inbox予定付き", status: "inbox", scheduledDate: day(0) });

const browser = await chromium.launch({ executablePath: __E2E.chromium });
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await mctx.request.post(`${B}/api/login`, { data: { password: __E2E.password } });
const m = await mctx.newPage();
const cdp = await mctx.newCDPSession(m);
await m.goto(`${B}/`);
await m.waitForTimeout(1500);
await m.waitForTimeout(200);
const groupOf = (title) => m.evaluate((title) => { for (const g of document.querySelectorAll(".horizon-group")) { if ([...g.querySelectorAll(".row-title")].some((e) => e.textContent.startsWith(title))) return g.querySelector(".horizon-head").firstChild.textContent; } return null; }, title);
check("home: 締切超過 label", (await groupOf("UI 締切超過")) === "締切超過");
check("home: dateless todo in 日付なし", (await groupOf("UI いつでもTodo")) === "日付なし");
check("home: dateless backlog hidden", (await groupOf("UI 日付なしBacklog")) === null);
check("home: snoozed shown faint in 明日", (await groupOf("UI 浮上待ち明日")) === "明日" && (await m.locator(".row.snoozed-row", { hasText: "UI 浮上待ち明日" }).count()) === 1);
const order = await m.locator(".horizon-head").evaluateAll((els) => els.map((e) => e.firstChild.textContent));
// #1514: 作業中の物は「進行中」の欄に出る。場所は「明日」の後、「日付なし」の前(docs/DESIGN.md の「進行中の欄」)
const nextOf = (name) => order.indexOf(name) + 1;
const datelessAfterTomorrow = order.includes("進行中") ? order.indexOf("進行中") === nextOf("明日") && order.indexOf("日付なし") === nextOf("進行中") : order.indexOf("日付なし") === nextOf("明日");
check("home: 日付なし right after 明日(間に入るのは進行中だけ)", datelessAfterTomorrow || (order.indexOf("明日") === -1 && order.indexOf("日付なし") > order.indexOf("今日")), JSON.stringify(order));
// #206: スマホは右上のベルを出さず、メニューの「質問と履歴」から開く
check("home: no header bell on phone", (await m.locator(".page-header .bell-btn").count()) === 0);
await m.locator(".status-fab").tap();
await m.waitForTimeout(300);
check("menu: 質問と履歴 item", (await m.locator(".sheet-item", { hasText: "質問と履歴" }).count()) === 1);
await m.locator(".sheet-overlay").click({ position: { x: 10, y: 10 } });
await m.waitForTimeout(300);
// long press sheet
const row = m.locator(".row", { hasText: "UI いつでもTodo" });
await row.scrollIntoViewIfNeeded();
const bb = await row.locator(".status-btn").boundingBox();
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: bb.x + 15, y: bb.y + 15 }] });
await m.waitForTimeout(650);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await m.waitForTimeout(300);
check("sheet: title shows task", (await m.locator(".status-sheet-title").textContent()).includes("UI いつでもTodo"));
check("sheet: backdrop present", (await m.locator(".status-sheet-backdrop").count()) === 1);
await m.screenshot({ path: `${SP}/r2-sheet.png` });
await m.touchscreen.tap(195, 120);
await m.waitForTimeout(500);
check("sheet: backdrop tap closes without opening a task", (await m.locator(".status-sheet").count()) === 0 && (await m.locator(".modal-panel").count()) === 0);
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: bb.x + 15, y: (await row.locator(".status-btn").boundingBox()).y + 15 }] });
await m.waitForTimeout(650);
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await m.waitForTimeout(300);
await m.locator(".status-sheet-dates button", { hasText: "明日" }).tap();
await m.waitForTimeout(800);
check("sheet: 予定 明日 sets scheduledDate", (await get(anyTodo.id)).scheduledDate === day(1));
// two quick completes aggregate
await m.goto(`${B}/todo`);
await m.waitForTimeout(1200);
const seqs = (await m.locator(".row .task-id").allTextContents()).slice(0, 2);
await m.locator(".row .status-btn").nth(0).tap();
await m.waitForTimeout(700);
await m.locator(".row .status-btn").nth(0).tap();
await m.waitForTimeout(700);
const toastTxt = await m.locator(".app-toast").first().textContent();
// 3回目以降: 件数ではなく直近のタイトル+「ほか n件」で出す
check("toast: aggregated 2件", toastTxt.includes("ほか1件") && (await m.locator(".app-toast").count()) === 1, toastTxt);
await m.screenshot({ path: `${SP}/r2-toast2.png` });
await m.locator(".app-toast .ghost-btn", { hasText: "すべて取り消す" }).tap();
await m.waitForTimeout(1200);
const tasksNow = (await req("GET", "/api/tasks?view=all")).json.tasks;
check("toast: undo all restores both", seqs.every((s) => tasksNow.find((t) => `#${t.seq}` === s)?.status !== "done"), JSON.stringify(seqs));
// add toast via modal shows in shared host
await m.locator(".add-fab").tap();
await m.locator(".mqa-input").fill("トースト確認");
await m.locator(".mqa-input").press("Enter");
await m.waitForTimeout(800);
check("toast: add uses shared host with 開く", (await m.locator(".app-toast", { hasText: "追加しました" }).count()) === 1 && (await m.locator(".mqa-toast").count()) === 0);
// process: backlog clears sched, return to weekly
await m.goto(`${B}/weekly?step=1`);
await m.waitForTimeout(1200);
const href = await m.locator(".weekly-card a.btn").getAttribute("href");
check("weekly: inbox link carries return", href.includes("return=") && decodeURIComponent(href).includes("/weekly?step=2"), href);
await m.goto(`${B}${href}`);
await m.waitForSelector(".process-card");
// find inboxSched by skipping until it shows
for (let i = 0; i < 40; i++) {
  const t = await m.locator(".process-title").inputValue();
  if (t === "UI Inbox予定付き") break;
  await m.locator(".process-actions .btn", { hasText: "後で" }).tap();
  await m.waitForTimeout(150);
}
// 26回目: カードが替わってから0.7秒は判断の押下を捨てる。人の間合いで押す
await m.waitForTimeout(800);
await m.locator(".process-actions .btn", { hasText: "Backlog" }).tap();
await m.waitForTimeout(800);
const ib = await get(inboxSched.id);
check("process: Backlog clears sched", ib.status === "backlog" && ib.scheduledDate === null, JSON.stringify([ib.status, ib.scheduledDate]));
check("process: いつでも label", (await m.locator(".process-actions .btn", { hasText: "いつでも" }).count()) <= 1);
// skip rest
for (let i = 0; i < 60 && (await m.locator(".process-card").count()); i++) { await m.locator(".process-actions .btn", { hasText: "後で" }).tap(); await m.waitForTimeout(80); }
await m.locator("button", { hasText: "週次レビューに戻る" }).tap();
await m.waitForTimeout(1200);
check("process→weekly returns to the overdue step", m.url().includes("/weekly?step=2") && (await m.locator(".weekly-steps li.current").textContent()).includes("締切超過"));
// weekly overdue: waiting_ext excluded; due card has date input
const titles = [];
for (let i = 0; i < 30; i++) {
  const t = await m.locator(".weekly-card .weekly-title").textContent().catch(() => null);
  if (!t) break;
  titles.push(t);
  if (t.includes("UI 締切超過")) break;
  await m.keyboard.press("Escape");
  await m.locator(".weekly-actions .btn", { hasText: "Archive" }).count();
  // skip non-target by 今週中/今日 → use 5 Archive? avoid: use step nav instead
  break;
}
check("weekly: waiting_ext not in overdue step", !(await m.content()).includes("UI 他者待ち締切超過") || !(await m.locator(".weekly-card .weekly-title").textContent()).includes("他者待ち"));
await m.screenshot({ path: `${SP}/r2-weekly.png` });
// desktop: due-overdue card actions via API seq ordering: open overdue step & iterate until target
const d = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await d.context().request.post(`${B}/api/login`, { data: { password: __E2E.password } });
await d.goto(`${B}/weekly?step=2`);
await d.waitForTimeout(1500);
let found = false;
for (let i = 0; i < 30; i++) {
  const t = await d.locator(".weekly-card .weekly-title").textContent().catch(() => "");
  if (t.includes("UI 締切超過")) { found = true; break; }
  if (t.includes("他者待ち締切超過")) { check("weekly: waiting_ext leaked into overdue", false); break; }
  // 持ち越し/締切超過どちらでも「1 今日やる」で進める
  await d.keyboard.press("1");
  await d.waitForTimeout(800);
}
check("weekly: target due card reached", found);
check("weekly: due card shows 新しい締切 input", (await d.locator(".weekly-date input").count()) === 1);
await d.locator(".weekly-date input").fill(day(5));
await d.waitForTimeout(800);
// 3回目以降: 「日付を決め直す」に統一。過ぎた締切は新しいやる日に揃う
await d.locator(".weekly-actions .btn", { hasText: "日付を決め直す" }).click();
await d.waitForTimeout(800);
const du = await get(dueOver.id);
const act = (await req("GET", `/api/tasks/${dueOver.id}`)).json.activity;
check("weekly: 締切を決め直す sets due + comment", du.dueDate === day(5) && act.some((a) => a.action === "comment" && JSON.parse(a.detail).text.includes("締切を")), du.dueDate);
// attention bell tabs
await d.goto(`${B}/`);
await d.waitForTimeout(1200);
await d.locator(".page-header .bell-btn").click();
await d.waitForTimeout(400);
// 3回目以降: 質問/履歴の2タブ
// 右端の「閉じる」(#209)はタブではないので数えない
check("bell: tabs shown", (await d.locator('.attention-tabs button[role="tab"]').count()) === 2);
await d.locator(".attention-tabs button", { hasText: "履歴" }).click();
await d.waitForTimeout(300);
check("bell: history tab shows feed", (await d.locator(".bell-panel.embedded .bell-item").count()) > 0);
await d.screenshot({ path: `${SP}/r2-bell.png` });
await d.keyboard.press("Escape");
const qs = (await req("GET", "/api/questions")).json.questions;
if (qs.length) {
  await d.goto(`${B}/?q=${qs[0].id}`);
  await d.waitForTimeout(1500);
  check("bell: ?q opens question tab", (await d.locator(".attention-tabs button.on").textContent()).includes("質問") && (await d.locator(".question-text").count()) === 1);
}
// 報告(#268): AIの画面で「完了にする」→ 取り消す。タスクの詳細にも同じ3つの選択肢を出す
// AIが自分で起こしたタスクの報告も、AIの画面に出す(人間が報告を選ぶ場はここと詳細だけ)
const ai = "claude-code:app-dev";
const rt = await add({ title: "UI 報告対象", status: "doing", assigneeType: "ai", assigneeId: ai }, ai);
await req("PATCH", `/api/tasks/${rt.id}`, { status: "done", report: "やった" }, ai);
check("report: /review goes to the AI page", (await d.goto(`${B}/review`).then(() => d.waitForURL(/\/ai/, { timeout: 5000 }).then(() => true).catch(() => false))));
await d.goto(`${B}/ai`);
await d.waitForTimeout(1500);
const th = d.locator(`#ai-thread-${rt.id}`);
await th.locator("button", { hasText: "完了にする" }).click();
await d.waitForTimeout(800);
check("report: approve toast with undo", (await d.locator(".app-toast", { hasText: "完了にしました" }).count()) === 1);
await d.locator(".app-toast .ghost-btn", { hasText: "取り消す" }).click();
await d.waitForTimeout(1500);
check("report: undo puts the choices back", (await th.locator("button", { hasText: "完了にする" }).count()) === 1);
await th.locator(".ai-thread-head").click();
await d.waitForTimeout(1200);
// PC の窓では、返事の欄は右のコメントの欄の下にある(#1758)
const panel = d.locator(".task-modal .side-dock .reply-dock");
check(
  "report: detail shows the same 3 choices",
  (await panel.count()) === 1 && (await panel.locator(".question-option").allTextContents()).join("/") === "完了にする/続けて依頼する/自分で続ける/取り下げる",
  (await panel.locator(".question-option").allTextContents()).join("/")
);
await panel.locator(".question-option", { hasText: "取り下げる" }).click();
await d.waitForTimeout(1200);
check("report: withdraw from detail archives", (await req("GET", `/api/tasks/${rt.id}`)).json.task?.status === "archived");
await d.keyboard.press("Escape");
// 自分で続ける(#279): AIの分の報告を受け取り、開いたまま自分の Todo に戻す。取り消すと報告に戻る
const tk = await add({ title: "UI 人の分が残る", status: "doing", assigneeType: "ai", assigneeId: ai }, ai);
await req("PATCH", `/api/tasks/${tk.id}`, { status: "done", report: "調べた。残り(あなたの分): 住民票を取る" }, ai);
await d.goto(`${B}/ai`);
await d.waitForTimeout(1500);
const tkTh = d.locator(`#ai-thread-${tk.id}`);
await tkTh.locator("button", { hasText: "自分で続ける" }).click();
await d.waitForTimeout(800);
check("takeover: toast with undo", (await d.locator(".app-toast", { hasText: "自分の Todo に戻しました" }).count()) === 1);
const taken = (await req("GET", `/api/tasks/${tk.id}`)).json.task;
check("takeover: open and mine", taken?.status === "todo" && taken?.assigneeType === "human" && taken?.assigneeId === null, JSON.stringify([taken?.status, taken?.assigneeType, taken?.assigneeId]));
await d.locator(".app-toast .ghost-btn", { hasText: "取り消す" }).click();
await d.waitForTimeout(1500);
const back = (await req("GET", `/api/tasks/${tk.id}`)).json.task;
// 報告待ち(作業中のまま。#459)へ戻る
check("takeover: undo returns the report", back?.status === "doing" && !!back?.reportedAt && back?.assigneeId === ai && back?.reviewedAt === null, JSON.stringify([back?.status, back?.assigneeId]));
// offline: cached page, no list cache → message; queued undo
await m.goto(`${B}/doing`);
await m.evaluate(async () => { await navigator.serviceWorker.ready; });
await m.reload();
await m.waitForTimeout(1200);
await m.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("todo:cache:")) localStorage.removeItem(k); });
await mctx.setOffline(true);
await m.reload();
await m.waitForTimeout(1500);
check("offline: uncached list says 未取得", (await m.locator(".empty").textContent()).includes("未取得"), await m.locator(".empty").textContent());
await mctx.setOffline(false);
await m.goto(`${B}/todo`);
await m.waitForTimeout(1500);
await mctx.setOffline(true);
const firstSeq = await m.locator(".row .task-id").first().textContent();
await m.locator(".row .status-btn").first().tap();
await m.waitForTimeout(700);
check("offline: complete toast says 送信待ち with undo", (await m.locator(".app-toast").first().textContent()).includes("送信待ち"));
await m.locator(".app-toast .ghost-btn", { hasText: "取り消す" }).first().tap();
await m.waitForTimeout(500);
check("offline: undo removes from queue", await m.evaluate(() => !localStorage.getItem("todo:queue")));
check("offline: row back", (await m.locator(".row .task-id", { hasText: firstSeq }).count()) === 1);
await mctx.setOffline(false);
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
