import { chromium } from "playwright-core";
// #1852: 画面で答えづらい質問と報告に「声で話す」の印を付け、声の会話でまとめて話す。
// 確かめる事: スマホの AI の画面とタスクの画面で1回で付け外し・返事待ちのまま残る・声の会話の一覧と全文・頼むか答えると消える・
// 横にはみ出さない・ページのエラーが無い。題名は作り物
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
const BIZ = "claude-code:haruki";
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const call = async (as, name, args) => {
  const r = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": as, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await r.text();
  const data = text.startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "{}");
  return JSON.parse(data).result?.content?.map((c) => c.text).join("\n") ?? "";
};
const voice = (name, args) => call("ClaudeVm", name, args);
const biz = (name, args) => call(BIZ, name, args);
const make = async (b) => (await req("POST", "/api/tasks", { status: "todo", ...b })).json.task;
const get = async (t) => (await req("GET", `/api/tasks/${t.id}`)).json.task;

const shelf = await make({ title: "VM1852 棚の色を比べる", assigneeType: "ai", assigneeId: BIZ });
await biz("claim_task", { task_id: shelf.id });
await biz("complete_task", { id: shelf.id, report: "**何の話か**: 棚の色を、白と黒で比べました。\n\n白は明るく見えます。黒は汚れが目立ちません。\n\n**あなたの分**: 色を選ぶ", purpose: "居間の棚を新しくするため" });
const board = await make({ title: "VM1852 棚の板の枚数を決める", assigneeType: "ai", assigneeId: BIZ });
await biz("claim_task", { task_id: board.id });
await biz("ask_human", { task_id: board.id, question: "棚の板は何枚にしますか。3枚だと重くなります", options: ["2枚", "3枚"], purpose: "居間の棚を新しくするため" });
const marked = async (t) => (await req("GET", `/api/tasks/${t.id}`)).json.voice;

const browser = await chromium.launch();
async function open(opts, path) {
  const ctx = await browser.newContext({ locale: "ja-JP", timezoneId: "Asia/Tokyo", ...opts });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}${path}`);
  return { ctx, p };
}
const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".voice-mark")].every((e) => !e.offsetParent || e.getBoundingClientRect().right <= innerWidth + 0.5));
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

// ---- スマホ: AI の画面で、報告に印を付ける ----
const m = await open(PHONE, "/ai");
const card = m.p.locator(`#ai-thread-${shelf.id}`);
await card.waitFor();
const mark = card.locator(".voice-mark");
check("報告に「声で話す」のボタンが出る", (await mark.innerText()).includes("声で話す") && (await mark.getAttribute("aria-pressed")) === "false");
const before = await get(shelf);
await mark.scrollIntoViewIfNeeded();
await mark.tap();
await card.locator(".voice-mark.on").waitFor();
await m.p.locator(".app-toast", { hasText: "返事待ちのまま残り" }).waitFor();
const after = await get(shelf);
check("1回で付き、報告は返事待ちのまま残る", (await marked(shelf)) === true && after.status === "doing" && !!after.reportedAt && after.updatedAt === before.updatedAt);
check("報告のカードは、「あなたの番」に残る", await card.getByRole("button", { name: "完了にする" }).isVisible());
check("スマホで横にはみ出さない", await fits(m.p));
const h = (await card.locator(".voice-mark").boundingBox()).height;
check("指で押せる高さが有る", h >= 26, String(h));
await card.screenshot({ path: `${SP}/vm1852-ai-phone.png` });
await m.p.reload();
await card.locator(".voice-mark.on").waitFor();
check("読み直しても、印が残る", true);
await m.ctx.close();

// ---- スマホ: タスクの窓で、質問に印を付けて、外す ----
const t = await open(PHONE, `/tasks/${board.id}`);
const inPage = t.p.locator(".voice-mark");
await inPage.first().waitFor();
await inPage.first().scrollIntoViewIfNeeded();
await inPage.first().tap();
await t.p.locator(".voice-mark.on").first().waitFor();
check("質問にも、1回で付く", (await marked(board)) === true && (await get(board)).status === "waiting");
await t.p.screenshot({ path: `${SP}/vm1852-task-phone.png` });
check("タスクの画面が、横にはみ出さない", await fits(t.p));
await t.p.locator(".voice-mark.on").first().tap();
await t.p.locator('.voice-mark[aria-pressed="false"]').first().waitFor();
check("もう一度押すと、外れる", (await marked(board)) === false);
await t.ctx.close();

// ---- 声の会話 ----
const start = JSON.parse((await voice("live_start", {})).split("\n【")[0]);
const say = (args) => voice("live_do", { talk: start.talk, said: "それは後で話す", ...args });
const mineOf = (s) => s.voice.rows.filter((r) => r.say.startsWith("VM1852"));
check("会話の始まりの一覧に、印の付いた物が出る", start.voice.count >= 1 && JSON.stringify(mineOf(start)) === JSON.stringify([{ seq: shelf.seq, say: "VM1852 棚の色を比べる", kind: "報告" }]), JSON.stringify(start.voice));
check("声でも付けられる", /印を付けました/.test(await say({ what: "voice_on", seq: board.seq })) && (await marked(board)) === true);
const one = JSON.parse((await voice("live_task", { seq: shelf.seq })).split("\n【")[0]);
check("1件を読むと、話すための全文が返る", one.voice === true && /黒は汚れが目立ちません/.test(one.full), JSON.stringify(one.full));
check("声で頼むと、担当の AI に届く", /頼みました/.test(await say({ what: "ask", seq: shelf.seq, text: "灰色も比べてほしい", said: "灰色も見てって言って" })));
check("頼んだ物の印は、自動で消える。話していない物は残る", (await marked(shelf)) === false && (await marked(board)) === true);
const again = JSON.parse((await voice("live_start", {})).split("\n【")[0]);
check("次の一覧には、残った物だけが出る", JSON.stringify(mineOf(again).map((r) => [r.seq, r.kind])) === JSON.stringify([[board.seq, "質問"]]), JSON.stringify(again.voice));

// ---- PC(暗い色): タスクの窓と、AI の画面の一覧 ----
const w = await open({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" }, "/ai");
const pc = w.p.locator(`#ai-thread-${board.id}`);
await pc.locator(".voice-mark.on").waitFor();
await pc.screenshot({ path: `${SP}/vm1852-ai-pc.png` });
await pc.locator(".ai-thread-head").click();
await w.p.locator(".task-modal .voice-mark.on, .modal-overlay .voice-mark.on").first().waitFor();
await w.p.screenshot({ path: `${SP}/vm1852-window-pc.png` });
await req("POST", `/api/questions/${(await req("GET", "/api/questions")).json.questions.find((q) => q.taskId === board.id).id}/answer`, { answer: "2枚" });
check("画面で答えても、印が消える", (await marked(board)) === false);
await w.ctx.close();

await browser.close();
check("ページのエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
