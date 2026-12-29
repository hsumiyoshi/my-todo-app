import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// #707: AIの質問の「〜を書いて答える」の選択肢は、押すと書く欄が開く。答えは1行目に選択肢、2行目から書いた文。
// AIの画面・タスクの詳細・ベルの3か所で確かめる。書かずに送ることもでき、ふつうの選択肢は今までどおり。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };

const AI = "claude-code:app-dev";
const WRITE = "別の置き場所を書いて答える";
const mcp = new Client({ name: "wi", version: "1" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI } } }));
const call = async (name, args) => JSON.parse((await mcp.callTool({ name, arguments: args })).content[0].text);
// 質問の出た依頼を作る。答えは get_task の questions から読む
const quiz = async (title, options) => {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await call("claim_task", { task_id: t.id });
  await call("update_task", { id: t.id, status: "doing" });
  const asked = await call("ask_human", { purpose: "画面の流れを試すため", task_id: t.id, question: `${title}: どこに置きますか`, options });
  return { ...t, qid: asked.question.id };
};
const answerOf = async (t) => (await call("get_task", { id: t.id })).questions.find((q) => q.id === t.qid)?.answer ?? null;
const waitAnswer = async (t) => {
  for (let i = 0; i < 40; i++) {
    const a = await answerOf(t);
    if (a !== null) return a;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
};

const onAi = await quiz("WI 画面で書く", ["今のまま", WRITE]);
const onAiEmpty = await quiz("WI 画面で書かずに送る", ["今のまま", WRITE]);
const onAiPlain = await quiz("WI 画面でふつうに選ぶ", ["今のまま", WRITE]);
const onDetail = await quiz("WI 詳細で書く", ["今のまま", WRITE]);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/ai`);
await p.waitForTimeout(1500);
const tab = p.locator('[role="tab"]', { hasText: "開発AI" });
if (await tab.count()) await tab.first().click();

// 1. AIの画面: 書いて答える選択肢を押すと、書く欄が開き、そこへ移る
const t1 = p.locator(`#ai-thread-${onAi.id}`);
await t1.waitFor({ timeout: 10_000 });
await t1.locator(".ai-options button", { hasText: WRITE }).click();
const box = t1.locator(".ai-confirm.ai-writein");
await box.waitFor({ timeout: 5000 }).catch(() => {});
check("the AI screen opens a text box for a write-in option", (await box.locator("textarea").count()) === 1);
check("the text box takes the focus", await box.locator("textarea").evaluate((el) => el === document.activeElement).catch(() => false));
check("the box says which option it answers", ((await box.textContent()) ?? "").includes(`「${WRITE}」で答えます`));
await box.locator("textarea").fill("サイドバーの下");
await p.screenshot({ path: `${SP}/wi707-ai.png` });
await box.getByRole("button", { name: "送る" }).click();
check("the answer has the option on line 1 and the text after it", (await waitAnswer(onAi)) === `${WRITE}\nサイドバーの下`, JSON.stringify(await answerOf(onAi)));

// 2. 書かずに送ることもできる(見分けを外しても、ふつうの選択肢と同じに答えられる)
const t2 = p.locator(`#ai-thread-${onAiEmpty.id}`);
await t2.locator(".ai-options button", { hasText: WRITE }).click();
await t2.locator(".ai-confirm.ai-writein").waitFor({ timeout: 5000 }).catch(() => {});
const send2 = t2.locator(".ai-writein").getByRole("button", { name: "送る" });
check("the send button works without text", await send2.isEnabled());
await send2.click();
check("sending without text answers with the option alone", (await waitAnswer(onAiEmpty)) === WRITE, JSON.stringify(await answerOf(onAiEmpty)));

// 3. ふつうの選択肢は、今までどおり確かめてから送る(書く欄を出さない)。「選び直す」で選択肢へ戻れる
const t3 = p.locator(`#ai-thread-${onAiPlain.id}`);
await t3.locator(".ai-options button", { hasText: WRITE }).click();
await t3.locator(".ai-writein").getByRole("button", { name: "選び直す" }).click();
check("choose again returns to the options", (await t3.locator(".ai-options button", { hasText: "今のまま" }).count()) === 1);
await t3.locator(".ai-options button", { hasText: "今のまま" }).click();
const confirm = t3.locator(".ai-confirm");
await confirm.waitFor({ timeout: 5000 }).catch(() => {});
check("a plain option shows no text box", (await t3.locator(".ai-writein").count()) === 0 && (await confirm.locator("textarea").count()) === 0);
await confirm.getByRole("button", { name: "送る" }).click();
check("a plain option answers as before", (await waitAnswer(onAiPlain)) === "今のまま", JSON.stringify(await answerOf(onAiPlain)));
check("no horizontal overflow on the AI screen", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);

// 4. タスクの詳細: 書いて答える選択肢を押すと、下の欄へ移る。欄の文を2行目に添えて送る
await p.goto(`${B}/tasks/${onDetail.id}`);
const opt = p.locator(".detail-question .question-option", { hasText: WRITE });
await opt.waitFor({ timeout: 10_000 });
await opt.click();
const free = p.locator(`#question-free-${onDetail.qid}`);
check("the detail moves to the answer field", await free.evaluate((el) => el === document.activeElement).catch(() => false));
check("the field says what to write", ((await free.getAttribute("placeholder")) ?? "") === `「${WRITE}」の中身を書く…`, await free.getAttribute("placeholder"));
check("the option hints how to send", ((await opt.textContent()) ?? "").includes("下の欄に書いて送る"));
await free.fill("ホライズンの上");
await p.screenshot({ path: `${SP}/wi707-detail.png` });
await p.locator(".detail-question .question-free button[type=submit]").click();
check("the detail sends the option and the text", (await waitAnswer(onDetail)) === `${WRITE}\nホライズンの上`, JSON.stringify(await answerOf(onDetail)));

// 5. ベル(PC): 数字のキーで書いて答える選択肢を選ぶと、欄へ移る。書いて Enter で送る
const onBell = await quiz("WI ベルで書く", ["今のまま", WRITE]);
const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await desk.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const d = await desk.newPage();
d.on("pageerror", (e) => errors.push(String(e)));
await d.goto(`${B}/?q=${onBell.qid}`);
await d.locator(".question-text", { hasText: "WI ベルで書く" }).waitFor({ timeout: 10_000 });
await d.keyboard.press("2");
const bellInput = d.locator(".bell-panel .question-free input:not([type=file])");
await d.waitForTimeout(200);
check("the bell moves to the answer field on key 2", await bellInput.evaluate((el) => el === document.activeElement).catch(() => false));
check("the bell field says what to write", ((await bellInput.getAttribute("placeholder")) ?? "") === `「${WRITE}」の中身を書く…`, await bellInput.getAttribute("placeholder"));
// 案内は選択肢の下の行に折り返す(横に並べると、選択肢の文が縦1列に潰れた)
const picked = d.locator(".bell-panel .question-option.selected");
const pb = await picked.boundingBox();
const kb = await picked.locator(".keycap").boundingBox();
const hb = await picked.locator(".option-confirm").boundingBox();
check("the picked option keeps its label on one line with the hint below", !!pb && pb.height <= 80, JSON.stringify(pb));
check("the hint sits under the label, not beside it", !!kb && !!hb && hb.y >= kb.y + kb.height - 2, JSON.stringify({ kb, hb }));
await bellInput.fill("タイムラインの横");
await d.screenshot({ path: `${SP}/wi707-bell.png` });
await bellInput.press("Enter");
check("the bell sends the option and the text", (await waitAnswer(onBell)) === `${WRITE}\nタイムラインの横`, JSON.stringify(await answerOf(onBell)));

// 6. PC の AI画面: 書く欄で Ctrl+Enter でも、選択肢と文を一緒に送る
const onKeys = await quiz("WI 画面でキーで送る", ["今のまま", WRITE]);
await d.goto(`${B}/ai`);
await d.waitForTimeout(1500);
const dtab = d.locator('[role="tab"]', { hasText: "開発AI" });
if (await dtab.count()) await dtab.first().click();
const t6 = d.locator(`#ai-thread-${onKeys.id}`);
await t6.waitFor({ timeout: 10_000 });
await t6.locator(".ai-options button", { hasText: WRITE }).click();
const box6 = t6.locator(".ai-writein textarea");
await box6.waitFor({ timeout: 5000 }).catch(() => {});
await box6.fill("ガントの上");
await box6.press("Control+Enter");
check("Ctrl+Enter sends the option and the text", (await waitAnswer(onKeys)) === `${WRITE}\nガントの上`, JSON.stringify(await answerOf(onKeys)));

await mcp.close();
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
