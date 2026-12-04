import { chromium } from "playwright-core";
// E2E: AI の画面の「あとで」(#998)。待つしかないやり取りを、欄の下に1行でしまう。
// 戻るのは、AI か人間が書いた時・「戻す」を押した時・次の朝。しまった間は、あなたの番の数に入れない。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const counts = async () => (await req("GET", "/api/counts?stale=0")).json;

const AI = "claude-code:haruki"; // 事業AI(seed で呼び名がある)
// 報告(あなたの番)と、AI の番のやり取りを1つずつ作る
const rep = (await req("POST", "/api/tasks", { title: "AD998 メールの転送を確かめる(DNS の反映を待つ)", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await req("PATCH", `/api/tasks/${rep.id}`, { status: "doing" }, AI);
await req("PATCH", `/api/tasks/${rep.id}`, { status: "done", report: "何の話か: 転送を設定しました。\n\nあなたの分: DNS が行き渡ったら、テストのメールを送ってください" }, AI);
const work = (await req("POST", "/api/tasks", { title: "AD998 次のデータの取り込みを待つ", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await req("POST", `/api/tasks/${work.id}/comments`, { text: "受け取りました。明日のデータが来たら続けます" }, AI);

// AI の鍵では、しまえない
check("an AI key cannot put a thread aside", (await req("POST", `/api/tasks/${rep.id}/aside`, {}, AI)).status === 403);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
const col = () => p.locator(`section.ai-col[aria-label="事業AI"]`);
const repThread = () => p.locator(`#ai-thread-${rep.id}`);
await p.goto(`${B}/ai`);
await repThread().waitFor({ timeout: 15_000 });
await p.waitForTimeout(600);

// 報告の見出しの行に「あとで」がある
const btn = repThread().locator(".ai-thread-meta .ai-aside-btn");
check("a report has the aside button in its header row", (await btn.count()) === 1 && (await btn.textContent()) === "あとで");
const before = await counts();
await btn.click();
await p.locator(".app-toast", { hasText: "「あとで」にしまいました" }).first().waitFor({ timeout: 5000 });
await p.waitForTimeout(800);
check("the report leaves the open sections", (await repThread().count()) === 0);
const toggle = col().locator("button.ai-section-toggle", { hasText: "あとで" });
check("the aside section is folded and counts 1", (await toggle.getAttribute("aria-expanded")) === "false" && /あとで\s*1/.test(await toggle.textContent()), await toggle.textContent());
const after = await counts();
check("your-turn count drops by one and aside counts it", after.review === before.review - 1 && after.aside === (before.aside ?? 0) + 1, JSON.stringify({ before: [before.review, before.aside], after: [after.review, after.aside] }));

// 開くと、番号と題名の1行で並ぶ。押すと全文と、元の番(報告)の選択肢が出る
await toggle.click();
const row = col().locator(".ai-aside-row", { hasText: "AD998 メールの転送" });
check("the aside row shows the number, title and the held turn", (await row.count()) === 1 && (await row.textContent()).includes(`#${rep.seq}`) && (await row.locator(".ai-jump-turn").textContent()) === "報告待ち", await row.textContent());
const rb = await row.boundingBox();
check("the aside row is one line", rb.height <= 48, `h=${rb.height}`);
check("the full thread is not shown until the row is opened", (await repThread().count()) === 0);
await row.click();
await repThread().waitFor({ timeout: 5000 });
check("opening the row shows the note with the return time", /「あとで」にしまっています。AIが書くか、(今日|明日) 7:00 に戻ります/.test(await repThread().locator(".ai-aside-note").textContent()), await repThread().locator(".ai-aside-note").textContent());
// 報告の選択肢(続けて依頼する・自分で続けるは、報告の時だけ出る。AI の番の操作と見分ける)
check(
  "the held report keeps its choices",
  (await repThread().getByRole("button", { name: "完了にする" }).count()) === 1 &&
    (await repThread().getByRole("button", { name: "続けて依頼する" }).count()) === 1 &&
    (await repThread().getByRole("button", { name: "自分で続ける" }).count()) === 1
);
check("a thread in the aside section has no aside button", (await repThread().locator(".ai-aside-btn").count()) === 0);
await p.screenshot({ path: `${SP}/ad998-desktop-open.png` });

// 戻す(開いた直後の押下は、並びが替わった直後として捨てる決まりがある。人が読む間だけ待つ)
await p.waitForTimeout(800);
await repThread().getByRole("button", { name: "戻す" }).click();
await p.locator(".app-toast", { hasText: "元の欄に戻しました" }).first().waitFor({ timeout: 5000 });
await p.waitForTimeout(800);
check("put back: the report is in the open sections again", (await repThread().count()) === 1 && (await repThread().locator(".ai-aside-btn").count()) === 1);
check("put back: the aside section is gone", (await col().locator("button.ai-section-toggle", { hasText: "あとで" }).count()) === 0);
check("put back: the count returns", (await counts()).review === before.review);

// しまった後に AI が書くと、元の欄に戻る
await p.waitForTimeout(800);
await repThread().locator(".ai-aside-btn").click();
await repThread().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
check("aside again", (await repThread().count()) === 0);
await p.waitForTimeout(1100);
await req("POST", `/api/tasks/${rep.id}/comments`, { text: "テストのメールが届きました" }, AI);
await p.reload();
await repThread().waitFor({ timeout: 15_000 });
check("an AI comment brings it back", (await repThread().locator(".ai-aside-note").count()) === 0 && (await repThread().locator(".ai-aside-btn").count()) === 1);

// AI の番のやり取りもしまえる。分類のボタンからも開ける
const workThread = () => p.locator(`#ai-thread-${work.id}`);
await p.waitForTimeout(800);
await workThread().locator(".ai-aside-btn").click();
await workThread().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
await p.waitForTimeout(800);
const jumpBtn = col().locator(".ai-jump-item.aside");
check("the status buttons include あとで", (await jumpBtn.count()) === 1 && /あとで\s*1/.test(await jumpBtn.textContent()), await jumpBtn.textContent().catch(() => ""));
await jumpBtn.click();
await p.waitForTimeout(300);
// 一覧の行は、タスクの画面(モーダル)を開く(#1094。前は、あとでの欄を開いて、その行へ飛んでいた)
await col().locator(".ai-jump-row", { hasText: "AD998 次のデータ" }).first().click();
const modal = p.locator(".task-modal");
await modal.waitFor({ timeout: 10_000 });
check("a row in the あとで list opens the task modal", (await modal.textContent()).includes("AD998 次のデータ"));
await modal.locator(".modal-close").click();
await modal.waitFor({ state: "detached", timeout: 5000 });
await col().locator(".ai-section-toggle", { hasText: "あとで" }).click();
await p.waitForTimeout(300);
check("the AI-turn row says the held turn", /受け取り|作業中/.test(await col().locator(".ai-aside-row", { hasText: "AD998 次のデータ" }).locator(".ai-jump-turn").textContent()));
await ctx.close();

// スマホ: ボタンと行が画面に収まる(横に動かない)
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await mctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await mctx.newPage();
m.on("pageerror", (e) => errors.push(String(e)));
await m.goto(`${B}/ai`);
await m.locator(".ai-tabs [role=tab]", { hasText: "事業AI" }).click();
await m.locator(`#ai-thread-${rep.id}`).waitFor({ timeout: 15_000 });
await m.waitForTimeout(600);
const mb = await m.locator(`#ai-thread-${rep.id} .ai-aside-btn`).boundingBox();
check("phone: the aside button is inside the screen", !!mb && mb.x >= 0 && mb.x + mb.width <= 390, JSON.stringify(mb));
await m.locator("button.ai-section-toggle", { hasText: "あとで" }).click();
const mr = await m.locator(".ai-aside-row").first().boundingBox();
check("phone: the aside row fits the width", mr.x >= 0 && mr.x + mr.width <= 390 && mr.height <= 48, JSON.stringify(mr));
check("phone: the page does not scroll sideways", (await m.evaluate(() => document.documentElement.scrollWidth)) <= 390);
// 一番下まで送ると、最後の行は、浮かべたカメラと＋より上に出る
await m.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
await m.waitForTimeout(300);
const lastRow = await m.locator(".ai-aside-row").last().boundingBox();
const fabs = await m.locator(".capture-fab, .add-fab").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)).filter((y) => y > 0));
check("phone: scrolled to the bottom, the last row clears the floating buttons", fabs.length > 0 && lastRow.y + lastRow.height <= Math.min(...fabs), JSON.stringify({ row: lastRow.y + lastRow.height, fabs }));
await m.screenshot({ path: `${SP}/ad998-phone.png` });
await mctx.close();

await browser.close();
check("no page errors", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
