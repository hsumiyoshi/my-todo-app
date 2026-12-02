import { chromium } from "playwright-core";
// #1052: スマホの下のタブ「AI」の数と、AI の画面のタブの「あなたの番」の数を合わせる。scripts/e2e/run.sh から起動する
// - 前は、下のタブが、質問の数を質問のベル(未回答の質問の全部)から取り、「あとで」にしまった質問も数えた
// - 下のタブは、PC のサイドバーと同じく、サーバーの数(しまった物と待っている物を除く)を使う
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

const AI = "claude-code:haruki"; // 事業AI
// 事業AI の質問を1つと、報告を1つ作る(写真の時と同じ形)
const qt = (await req("POST", "/api/tasks", { title: "TB1052 金の条件を選ぶ", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await req("PATCH", `/api/tasks/${qt.id}`, { status: "doing" }, AI);
const asked = await req("POST", "/api/questions", { taskId: qt.id, text: "何の話か: TB1052 の条件です。どれにしますか", options: ["A", "B"] }, AI);
check("事業AI が質問を出せる", asked.status === 201, JSON.stringify(asked.json));
const rt = (await req("POST", "/api/tasks", { title: "TB1052 分析と対策", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await req("PATCH", `/api/tasks/${rt.id}`, { status: "doing" }, AI);
await req("PATCH", `/api/tasks/${rt.id}`, { status: "done", report: "何の話か: 分析しました。\n\nあなたの分は、ありません" }, AI);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", hasTouch: true, isMobile: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  const badge = async () => Number((await p.locator(".tabbar .fab-alert").textContent().catch(() => "0")) || 0);
  const tabsSum = async () => (await p.locator(".ai-tabs .ai-mine-count").allTextContents()).reduce((a, s) => a + Number(s), 0);
  const settle = async () => {
    await p.waitForTimeout(400);
    await p.evaluate(() => window.dispatchEvent(new CustomEvent("todo:refresh")));
    await p.waitForTimeout(1500);
  };
  await p.goto(B + "/ai");
  await p.locator(".ai-tabs").waitFor({ timeout: 15_000 });
  await settle();

  // 1. しまう前: 下のタブの数と、AI のタブの数の合計が同じ
  const b1 = await badge();
  const t1 = await tabsSum();
  check("1 しまう前: 下のタブの数 = AI のタブの数の合計", b1 > 0 && b1 === t1, `下=${b1} タブ=${t1}`);

  // 2. 質問を「あとで」にしまう: どちらも1つ減り、同じ数のまま
  const aside = await req("POST", `/api/tasks/${qt.id}/aside`, {});
  check("2 質問を「あとで」にしまえる", aside.status === 200, JSON.stringify(aside.json));
  await settle();
  const b2 = await badge();
  const t2 = await tabsSum();
  check("2 しまった後: 下のタブの数 = AI のタブの数の合計", b2 === t2, `下=${b2} タブ=${t2}`);
  check("2 しまった質問は、下のタブの数から外れる", b2 === b1 - 1, `前=${b1} 後=${b2}`);
  const label = await p.locator(".tabbar a[href='/ai']").getAttribute("aria-label");
  check("2 読み上げの数も同じ", b2 === 0 ? label === "AI" : (label ?? "").includes(`あなたの番 ${b2}件`), label ?? "");

  // 3. 質問のベル(メニューの「質問」)は、しまった質問も一覧に残す(答える場は消さない)
  const qs = (await req("GET", "/api/questions")).json.questions;
  check("3 質問の一覧には、しまった質問も残る", qs.some((q) => q.taskId === qt.id));

  // 4. 戻すと、どちらも1つ増える
  await req("DELETE", `/api/tasks/${qt.id}/aside`);
  await settle();
  const b4 = await badge();
  const t4 = await tabsSum();
  check("4 戻した後: 下のタブの数 = AI のタブの数の合計で、元の数に戻る", b4 === t4 && b4 === b1, `下=${b4} タブ=${t4} 元=${b1}`);
  await p.screenshot({ path: `${SP}/tb1052-phone.png` });
  await ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" / "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
