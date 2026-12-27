import { chromium } from "playwright-core";
// #1016: 完了したタスクを、同じタスクのまま AI に頼み直す。scripts/e2e/run.sh から起動する
// - 完了したタスクの詳細に「(送って)「AI」に頼み直す」が出る。押すと、書いた文を送り、Todo に戻して AI の担当にする
// - AI の担当なら同じ AI。人間の担当なら選び直せる。数秒は取り消せる
// - 繰り返しのタスクには出さない(案内は前のまま)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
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
const BIZ = "claude-code:haruki";
const REPORT = "## 何の話か\nAA1016 の作業を終えました。\n\nあなたの分は、ありません。";
/** 事業AI が報告し、人間が「完了にする」を選んだタスク */
const approved = async (title, extra = {}) => {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: BIZ, ...extra })).json.task;
  await mcp(BIZ, "claim_task", { task_id: t.id });
  await mcp(BIZ, "update_task", { id: t.id, status: "doing" });
  await mcp(BIZ, "complete_task", { purpose: "画面の流れを試すため", id: t.id, report: REPORT });
  await req("POST", `/api/review/${t.id}`, { action: "approve" });
  return (await req("GET", `/api/tasks/${t.id}`)).json.task;
};
const server = async (id) => (await req("GET", `/api/tasks/${id}`)).json;

const t1 = await approved("AA1016 見出しを直す");
const t2 = (await req("POST", "/api/tasks", { title: "AA1016 自分で終えた調べ物", status: "todo" })).json.task;
await req("PATCH", `/api/tasks/${t2.id}`, { status: "done" });
const t3 = await approved("AA1016 毎週の見直し", { recur: "week", scheduledDate: new Date().toISOString().slice(0, 10) });
const t4 = await approved("AA1016 スマホで頼み直す");
check("0 用意: 完了が3つと繰り返し", t1.status === "done" && (await server(t2.id)).task.status === "done" && t3.status === "done" && !!t3.recur && t4.status === "done", JSON.stringify([t1.status, t3.status, t3.recur]));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, id, extra = {}) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(B + "/todo");
  await p.waitForTimeout(800);
  await openIn(p, id);
  return { ctx, p };
};
const openIn = async (p, id) => {
  await p.evaluate((tid) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id: tid } })), id);
  await p.locator(".task-modal .modal-head").waitFor({ timeout: 10_000 });
  await p.locator(".task-modal .comment-box textarea").waitFor({ timeout: 10_000 });
  await p.waitForTimeout(900);
};
const btn = (p) => p.locator(".task-modal .ask-again-btn");
const note = (p) => p.locator(".task-modal .comment-answer-note");

try {
  const { ctx, p } = await open({ width: 1280, height: 900 }, t1.id);

  // 1. AI の報告を完了にしたタスク: 案内と、同じ AI へのボタン
  check("1 案内が頼み直しを教える", /下の「頼み直す」で送ると、Todo に戻してAIに届きます/.test((await note(p).textContent()) ?? ""), (await note(p).textContent()) ?? "");
  check("1 同じ AI に頼み直すボタン", (await btn(p).textContent()) === "「事業AI」に頼み直す", (await btn(p).textContent()) ?? "");
  await p.locator(".task-modal .comment-box textarea").fill("見出しの色も直してほしい");
  check("1 書くと「送って」が付く", (await btn(p).textContent()) === "送って「事業AI」に頼み直す", (await btn(p).textContent()) ?? "");
  await p.screenshot({ path: `${SP}/aa1016-pc.png` });
  await btn(p).click();
  await p.locator(".app-toast", { hasText: "頼み直しました" }).waitFor({ timeout: 5000 });
  check("1 押すとボタンと案内が消える", (await btn(p).count()) === 0 && (await note(p).count()) === 0);
  await p.waitForTimeout(1800);
  const s1 = await server(t1.id);
  const posted = (s1.activity ?? []).some((a) => a.action === "comment" && JSON.parse(a.detail ?? "{}").text === "見出しの色も直してほしい");
  check("1 Todo に戻り、担当は事業AI、文は送った", s1.task.status === "todo" && s1.task.assigneeType === "ai" && s1.task.assigneeId === BIZ && posted, JSON.stringify([s1.task.status, s1.task.assigneeId, posted]));
  const view = await mcp(BIZ, "start_session", { peek: true });
  const hit = (view.needsResponse ?? []).find((x) => x.task?.id === t1.id);
  check("1 事業AI の返信待ちに、書いた文が届く", !!hit && hit.comment === "見出しの色も直してほしい" && hit.canStart === true, JSON.stringify(hit ?? Object.keys(view)).slice(0, 200));

  // 2. 自分で完了にしたタスク: 頼む AI を選び直せる。取り消すと元に戻る
  await p.locator(".task-modal .modal-close").click();
  await p.waitForTimeout(500);
  await openIn(p, t2.id);
  check("2 人間の完了には案内を出さない", (await note(p).count()) === 0);
  await p.locator(".task-modal .ask-again .hand-over-to").selectOption("claude-code:app-dev");
  check("2 選んだ AI がボタンに出る", (await btn(p).textContent()) === "「開発AI」に頼み直す", (await btn(p).textContent()) ?? "");
  await btn(p).click();
  const toast = p.locator(".app-toast", { hasText: "「開発AI」に頼み直しました" });
  await toast.waitFor({ timeout: 5000 });
  await p.waitForTimeout(1500);
  const s2 = await server(t2.id);
  check("2 開発AI の担当で Todo", s2.task.status === "todo" && s2.task.assigneeId === "claude-code:app-dev", JSON.stringify([s2.task.status, s2.task.assigneeType, s2.task.assigneeId]));
  await toast.getByRole("button", { name: "取り消す" }).click();
  await p.waitForTimeout(1800);
  const s2b = await server(t2.id);
  check("2 取り消すと、完了と自分の担当に戻る", s2b.task.status === "done" && s2b.task.assigneeType === "human", JSON.stringify([s2b.task.status, s2b.task.assigneeType]));

  // 3. 繰り返しのタスク: ボタンを出さず、案内は前のまま
  await p.locator(".task-modal .modal-close").click();
  await p.waitForTimeout(500);
  await openIn(p, t3.id);
  check("3 繰り返しには出さない", (await btn(p).count()) === 0);
  check("3 繰り返しの案内は前のまま", /続きは新しい委任で頼んでください/.test((await note(p).textContent()) ?? ""), (await note(p).textContent()) ?? "");
  await ctx.close();

  // 4. スマホの幅: ボタンが画面に収まり、横にはみ出さない
  const phone = await open({ width: 390, height: 844 }, t4.id, { isMobile: true, hasTouch: true });
  await btn(phone.p).scrollIntoViewIfNeeded();
  const box = await btn(phone.p).boundingBox();
  check("4 スマホでボタンが画面に収まる", !!box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
  const overflow = await phone.p.evaluate(() => {
    const m = document.querySelector(".task-modal");
    return m ? m.scrollWidth - m.clientWidth : -1;
  });
  check("4 スマホで横にはみ出さない", overflow <= 0, String(overflow));
  await phone.p.screenshot({ path: `${SP}/aa1016-phone.png` });
  await phone.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
