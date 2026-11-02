import { chromium } from "playwright-core";
// #435: タスクの詳細の「相談用にコピー」。説明・サブタスク・やりとりまで、チャットに貼れる文で1回でコピーする。
// scripts/e2e/run.sh から起動する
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

const task = (
  await req("POST", "/api/tasks", {
    title: "CP435 引っ越しの見積りを取る",
    status: "todo",
    priority: 1,
    dueDate: "2026-12-10",
    description: "3社に頼む\n平日の昼に電話する",
    acceptance: "見積りが3通そろう",
  })
).json.task;
await req("POST", "/api/tasks", { title: "CP435 A社に電話", parentId: task.id, status: "todo" });
const second = (await req("POST", "/api/tasks", { title: "CP435 B社に電話", parentId: task.id, status: "todo" })).json.task;
await req("PATCH", `/api/tasks/${second.id}`, { status: "done" });
await req("POST", `/api/tasks/${task.id}/comments`, { text: "候補を3社に絞りました\nA社・B社・C社" }, "claude-code:app-dev");
await req("POST", `/api/tasks/${task.id}/comments`, { text: "C社はやめておく" });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: B });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

await p.goto(`${B}/tasks/${task.id}`);
const button = p.locator(".modal-head .consult-copy");
await button.waitFor({ timeout: 10_000 });
// やりとりを読み込んでから押す(読み込み前に押すと、やりとりの無い文になる)
await p.locator(".comment-card", { hasText: "C社はやめておく" }).waitFor({ timeout: 10_000 });
check("the button sits next to the task number", (await p.locator(".modal-head .task-id").count()) === 1 && ((await button.textContent()) ?? "").includes("相談用にコピー"));
await p.screenshot({ path: `${SP}/cp435-detail.png` });
await button.click();
await p.locator(".app-toast", { hasText: "中身をコピーしました" }).waitFor({ timeout: 10_000 }).catch(() => {});
check("a toast says it was copied", (await p.locator(".app-toast", { hasText: `#${task.seq} の中身をコピーしました` }).count()) === 1);
const text = await p.evaluate(() => navigator.clipboard.readText());
(await import("node:fs")).writeFileSync(`${SP}/cp435-text.txt`, text);
check("the text starts with the number and title", text.startsWith(`タスク #${task.seq}: CP435 引っ越しの見積りを取る\n`), text.slice(0, 80));
check("the text names each filled field", ["- 状態: Todo", "- 担当: 自分", "- 優先度: P1", "- 締切: 2026-12-10"].every((l) => text.includes(l)), text);
check("the text carries the description and acceptance", text.includes("【説明】\n3社に頼む\n平日の昼に電話する") && text.includes("【受け入れ条件】\n見積りが3通そろう"));
check("the text lists the subtasks with marks", text.includes("【サブタスク(1/2 済み)】") && text.includes("- [ ] ") && text.includes("CP435 A社に電話") && text.includes(`- [x] #${second.seq} CP435 B社に電話`), text);
// AIは呼び名(開発AI など)で出るので、名前に AI が入っていることだけを見る
check("the text carries the conversation in order", /【やりとり\(2件\)】\n- \d+\/\d+ \d\d:\d\d [^:\n]*AI[^:\n]*: 候補を3社に絞りました\n {2}A社・B社・C社\n- \d+\/\d+ \d\d:\d\d 自分: C社はやめておく\n$/.test(text), text);

// 書きかけの説明も入れる(書いてすぐ相談したい時に、古い文が出ないように)
await p.locator(".desc-render").click();
await p.locator("textarea.desc-input").fill("3社に頼む\n土曜も電話できる");
await button.click();
const typed = await p.evaluate(() => navigator.clipboard.readText());
check("the copy uses the text being typed", typed.includes("【説明】\n3社に頼む\n土曜も電話できる"), typed);

check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
