import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// #714: AIの報告にコメントで返すと、AIが返すまでは「AIの番」に移る(返しても「あなたの番」に残っていた)。
// 報告の選択肢(完了にする…)は出したまま。AIがコメントで返すと、あなたの番に戻る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const AI = "claude-code:rp714";

// AIが報告した、人間が選ぶ前の項目
const reported = async (title) => {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, AI);
  await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: "見出しの文言を直しました" }, AI);
  return t;
};
const t = await reported("RP714 見出しの文言を直す");
const reviewCount = async () => (await req("GET", "/api/counts?stale=0")).json?.review;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/ai`);
const th = p.locator(`#ai-thread-${t.id}`);
await th.waitFor({ timeout: 10_000 });
// やりとりの枠が、どの見出し(あなたの番・AIの番…)の下にあるか
const sectionOf = () =>
  th.evaluate((el) => {
    for (let n = el.previousElementSibling; n; n = n.previousElementSibling) {
      if (n.classList.contains("ai-section")) return (n.textContent ?? "").replace(/\s*\d+.*$/, "").trim();
    }
    return null;
  });
const turnText = async () => ((await th.locator(".ai-turn").textContent()) ?? "").trim();

// 1. 報告が届いた時は、あなたの番
check("a fresh report is in your turn", (await sectionOf()) === "あなたの番", String(await sectionOf()));
check("the label asks you to choose", (await turnText()).startsWith("報告が届きました"), await turnText());
const before = await reviewCount();

// 2. 詳細を開いてコメントで返す。後ろの AI画面は、その場で AIの番へ移る(15秒の読み直しを待たない)
await th.locator(".ai-thread-head").click();
const box = p.locator(".task-modal .comment-box");
await box.locator("textarea").waitFor({ timeout: 10_000 });
await box.locator("textarea").fill("見出しは、もう少し短くできますか");
await box.getByRole("button", { name: "コメント", exact: true }).click();
const moved = await p
  .waitForFunction((id) => {
    const el = document.getElementById(`ai-thread-${id}`);
    for (let n = el?.previousElementSibling; n; n = n.previousElementSibling) {
      if (n.classList.contains("ai-section")) return (n.textContent ?? "").startsWith("AIの番");
    }
    return false;
  }, t.id, { timeout: 5_000 })
  .then(() => true)
  .catch(() => false);
check("after replying, the item moves to the AI's turn right away", moved, String(await sectionOf()));
await p.keyboard.press("Escape");
await p.locator(".task-modal").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
check("the label says the AI is to answer", (await turnText()).startsWith("あなたの返事をAIに届けました"), await turnText());
// 報告の4択(続けて依頼する・自分で続けるは、報告の時だけ出る。AIの番のふつうの欄にも「完了にする」はある)
const choices = await th.locator(".ai-options button").allTextContents();
check("the report choices stay (you can still choose)", ["完了にする", "続けて依頼する", "自分で続ける", "取り下げる"].every((c) => choices.some((x) => x.trim() === c)), choices.join(","));
check("the your-turn count drops by one", (await reviewCount()) === before - 1, `${before} -> ${await reviewCount()}`);
const col = p.locator(`section.ai-col:has(#ai-thread-${t.id})`);
check("the column's your-turn badge does not count it", (await col.locator(".ai-mine-count").count()) === 0, await col.locator(".ai-mine-count").allTextContents().then((x) => x.join(",")));
// 状況の一覧でも、AIの番の行に「AIの返事待ち」と出る
await col.locator(".ai-jump-item", { hasText: "AIの番" }).click();
const rows = await col.locator(".ai-jump-list .ai-jump-row").allTextContents();
check("the jump list shows it under the AI's turn", rows.some((r) => r.includes(`#${t.seq}`) && r.includes("AIの返事待ち")), rows.join(" | "));
await col.locator(".ai-jump-item", { hasText: "AIの番" }).click();
await p.screenshot({ path: `${SP}/rp714-replied.png` });

// 2b. 自動で回るAIの口(next_ai_tasks)にも、報告したAIにだけ replies として出る(31回目。start_session にしか出ず、止まっていた)
const nextFor = async (actor) => {
  const mcp = new Client({ name: "t", version: "1" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor } } }));
  const r = await mcp.callTool({ name: "next_ai_tasks", arguments: {} });
  await mcp.close();
  return JSON.parse(r.content[0].text);
};
const mine = await nextFor(AI);
const rep = (mine.replies ?? []).find((x) => x.task.id === t.id);
check("next_ai_tasks: the reporter gets the reply in replies", !!rep && rep.comment === "見出しは、もう少し短くできますか" && /add_comment/.test(rep.nextStep ?? ""), JSON.stringify(rep ?? null));
check("next_ai_tasks: the reply is not a task to start", !mine.tasks.some((x) => x.id === t.id));
const other = await nextFor("claude-code:rp714-other");
check("next_ai_tasks: another AI does not get it", ![...(other.replies ?? []), ...other.tasks.map((task) => ({ task }))].some((x) => x.task.id === t.id));

// 3. AIがコメントで返すと、あなたの番へ戻る
await req("POST", `/api/tasks/${t.id}/comments`, { text: "12字に縮めました" }, AI);
await p.reload();
await th.waitFor({ timeout: 10_000 });
check("after the AI answers, it is your turn again", (await sectionOf()) === "あなたの番" && (await turnText()).startsWith("報告が届きました"), `${await sectionOf()} / ${await turnText()}`);
check("the count comes back", (await reviewCount()) === before, String(await reviewCount()));
check("next_ai_tasks: after the AI answers, the reply is gone", !((await nextFor(AI)).replies ?? []).some((x) => x.task.id === t.id));

// 4. もう一度返した後でも、AI画面で「完了にする」を選べる
await req("POST", `/api/tasks/${t.id}/comments`, { text: "ありがとう、これで良いです" });
await p.reload();
await th.waitFor({ timeout: 10_000 });
check("a second reply moves it again", (await sectionOf()) === "AIの番", String(await sectionOf()));
await th.getByRole("button", { name: "完了にする" }).click();
await p.waitForTimeout(1200);
check("choosing 完了にする while waiting closes the task", (await req("GET", `/api/tasks/${t.id}`)).json?.task?.status === "done");

// 5. スマホ: AIの番に置き、横にはみ出さない
const t2 = await reported("RP714 スマホで返す");
await req("POST", `/api/tasks/${t2.id}/comments`, { text: "確認しました。質問が1つあります" });
const phone = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const q = await phone.newPage();
q.on("pageerror", (e) => errors.push(String(e)));
await q.goto(`${B}/ai`);
const tab = q.locator('[role="tab"]', { hasText: "rp714" });
await tab.first().waitFor({ timeout: 10_000 }).catch(() => {});
if (await tab.count()) await tab.first().click();
const th2 = q.locator(`#ai-thread-${t2.id}`);
await th2.waitFor({ timeout: 10_000 });
check("phone: the replied item sits under the AI's turn", await th2.evaluate((el) => {
  for (let n = el.previousElementSibling; n; n = n.previousElementSibling) if (n.classList.contains("ai-section")) return (n.textContent ?? "").startsWith("AIの番");
  return false;
}));
check("phone: no horizontal overflow", (await q.evaluate(() => document.documentElement.scrollWidth)) <= 390);
await th2.scrollIntoViewIfNeeded();
await q.screenshot({ path: `${SP}/rp714-phone.png` });

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
