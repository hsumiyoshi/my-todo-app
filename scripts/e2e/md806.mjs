import { chromium } from "playwright-core";
// #806: コメント・説明・受け入れ条件・質問を、もっと見やすい書式で出す(A)。書く欄に書式のボタンと、送る前の見た目を付ける(D)。
// スマホの幅で確かめる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const req = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "e2e:seed" }, body: data ? JSON.stringify(data) : undefined })).json();
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};

const { task } = await req("POST", "/api/tasks", {
  title: "MD806 書式の確かめ",
  status: "todo",
  assigneeType: "ai",
  description: [
    "## 手順",
    "1. 申込書を書く",
    "   - 印鑑を押す",
    "2. 窓口に出す",
    "",
    "> 窓口は *17時* まで",
    "",
    "---",
    "- [ ] 写しを取る",
    "- [x] 日付を決める",
    "",
    "[申込のページ](https://example.com/apply) と ~~古い手順~~",
  ].join("\n"),
  acceptance: "- [ ] 申込書を出した\n- [ ] 受付の番号を書いた",
});

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/tasks/${task.id}`);
const desc = p.locator(".desc-render").first();
await desc.locator("ol").first().waitFor({ timeout: 10_000 });

// A: 説明の書式
check("A: a numbered list with a nested bullet", (await desc.locator("ol > li > ul > li", { hasText: "印鑑を押す" }).count()) === 1);
check("A: the heading has its size", (await desc.locator(".md-head.md-h2", { hasText: "手順" }).count()) === 1);
check("A: the quote reads its inside (italic)", (await desc.locator("blockquote em", { hasText: "17時" }).count()) === 1);
check("A: the rule", (await desc.locator("hr").count()) === 1);
check("A: checkboxes show done and not done, and cannot be pressed", (await desc.locator("input.md-check").count()) === 2 && (await desc.locator("input.md-check:checked").count()) === 1 && (await desc.locator("input.md-check:disabled").count()) === 2);
const link = desc.locator("a", { hasText: "申込のページ" });
check("A: a named link opens outside", (await link.getAttribute("href")) === "https://example.com/apply" && (await link.getAttribute("target")) === "_blank");
check("A: strike-through", (await desc.locator("del", { hasText: "古い手順" }).count()) === 1);
check("A: no raw marks are left", !((await desc.textContent()) ?? "").match(/\[ \]|\]\(|~~|^> /m), await desc.textContent());
// 受け入れ条件も、書いていない時は書式つきで読む。押すと書く欄に戻る
const acc = p.locator(".acc-render");
check("A: the acceptance criteria read as checkboxes", (await acc.locator("input.md-check").count()) === 2);
await acc.locator("li", { hasText: "受付の番号" }).click();
await p.locator(".ai-fields textarea").waitFor({ timeout: 5_000 });
check("A: tapping the acceptance criteria opens the editor with the raw text", ((await p.locator(".ai-fields textarea").inputValue()) ?? "").startsWith("- [ ] 申込書を出した"));
await p.locator(".view-title, .modal-head, h1").first().click({ position: { x: 2, y: 2 } }).catch(() => {});
await p.screenshot({ path: `${SP}/md806-desc.png`, fullPage: true });

// D: 説明の書式ボタン。押しても書く欄のまま(フォーカスが外れて読む表示に戻らない)
await desc.locator("p", { hasText: "と" }).last().click();
const descBox = p.locator(".md-edit textarea.desc-input");
await descBox.waitFor({ timeout: 5_000 });
const descBar = p.locator(".md-edit:has(textarea.desc-input) .md-toolbar");
check("D: the description shows the format buttons while editing", (await descBar.count()) === 1);
await descBox.evaluate((el) => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
await descBox.press("Enter");
await descBox.type("追記");
await descBar.getByRole("button", { name: "箇条書き" }).tap();
await p.waitForTimeout(300);
check("D: a button keeps the description in the editor", (await descBox.count()) === 1 && (await descBox.inputValue()).endsWith("\n- 追記"), JSON.stringify((await descBox.inputValue()).slice(-12)));

// D: コメントの書式ボタンと見た目
const box = p.locator(".comment-box textarea");
await box.tap();
const bar = p.locator(".comment-box .md-toolbar");
await bar.waitFor({ timeout: 5_000 });
check("D: the comment box always shows the buttons (the send button does not move)", (await bar.getByRole("button").count()) === 8);
await box.fill("りんご\nみかん");
await box.evaluate((el) => el.setSelectionRange(0, el.value.length));
await bar.getByRole("button", { name: "番号付き" }).tap();
await p.waitForTimeout(200);
check("D: the number button numbers the selected lines", (await box.inputValue()) === "1. りんご\n2. みかん", await box.inputValue());
await box.evaluate((el) => el.setSelectionRange(3, 6));
await bar.getByRole("button", { name: "太字" }).tap();
await p.waitForTimeout(200);
check("D: the bold button wraps the selection", (await box.inputValue()) === "1. **りんご**\n2. みかん", await box.inputValue());
const sizes = await bar.getByRole("button").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
check("D: buttons are tall enough to tap", sizes.every((h) => h >= 36), JSON.stringify(sizes));
await bar.getByRole("button", { name: "見た目" }).tap();
const preview = p.locator(".comment-box .md-preview");
await preview.waitFor({ timeout: 5_000 });
check("D: the preview shows the formatted comment", (await preview.locator("ol strong", { hasText: "りんご" }).count()) === 1);
check("D: format buttons cannot be pressed during the preview", await bar.getByRole("button", { name: "太字" }).isDisabled());
await p.screenshot({ path: `${SP}/md806-preview.png` });
await bar.getByRole("button", { name: "書く" }).tap();
await box.waitFor({ timeout: 5_000 });
check("D: going back keeps the text", (await box.inputValue()) === "1. **りんご**\n2. みかん");
await p.locator(".comment-box").getByRole("button", { name: "コメント", exact: true }).tap();
const card = p.locator(".comment-card", { hasText: "みかん" });
await card.waitFor({ timeout: 10_000 });
check("D: the sent comment reads as a numbered list", (await card.locator("ol li").count()) === 2 && (await card.locator("ol strong").count()) === 1);
check("D: the box is empty after sending and the preview is off", (await box.inputValue()) === "" && (await p.locator(".comment-box .md-preview").count()) === 0);

// A: AI の質問の文も、書式つきで読む
const asked = await mcp("ask_human", { purpose: "画面の流れを試すため", task_id: task.id, question: "どちらで出しますか\n1. **窓口**で出す\n2. 郵送する", options: ["窓口", "郵送"] });
check("the AI asked", !asked.error, JSON.stringify(asked).slice(0, 120));
await p.reload();
const q = p.locator(".detail-question .question-text").first();
await q.locator("ol").waitFor({ timeout: 10_000 });
check("A: the question text reads as a numbered list with bold", (await q.locator("ol li").count()) === 2 && (await q.locator("strong", { hasText: "窓口" }).count()) === 1);

// A: 人間が「続けて依頼する」に書いた箇条書きも、詳細のコメントで読む(札「🔙 差し戻し:」と同じ行に付いて、「1. 」が素の字で出た)
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const human = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { "content-type": "application/json", cookie: COOKIE, origin: B }, body: data ? JSON.stringify(data) : undefined })).json();
const { task: t2 } = await human("POST", "/api/tasks", { title: "MD806 続けての依頼の書式", status: "todo", assigneeType: "ai" });
await mcp("claim_task", { task_id: t2.id });
await mcp("update_task", { id: t2.id, status: "doing" });
const done = await mcp("complete_task", { purpose: "画面の流れを試すため", id: t2.id, report: "何の話か: 試しの報告です。\n\nあなたの分は、ありません。" });
check("the AI reported", !done.error, JSON.stringify(done).slice(0, 120));
const rej = await human("POST", `/api/review/${t2.id}`, { action: "reject", reason: "1. test\n- [ ] test" });
check("the human asked to continue", !rej.error, JSON.stringify(rej).slice(0, 120));
await p.goto(`${B}/tasks/${t2.id}`);
const rc = p.locator(".comment-card", { hasText: "差し戻し" });
await rc.waitFor({ timeout: 10_000 });
check(
  "A: a list in the continue-request reads as a list under the label",
  (await rc.locator(".comment-body > p").first().textContent()) === "🔙 差し戻し:" && (await rc.locator("ol li").count()) === 1 && (await rc.locator("input.md-check").count()) === 1,
  await rc.locator(".comment-body").innerHTML()
);
await rc.screenshot({ path: `${SP}/md806-reject.png` });

check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
