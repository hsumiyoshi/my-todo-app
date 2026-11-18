import { chromium } from "playwright-core";
// #743: 作業モード。画面を左右に分けて作業する時に、1つのタスクだけを半分の幅いっぱいに出す。
// 手順は1行ずつ済みの印を押せて、端末だけに覚える。設定の欄は下にたたむ。
// 「完了にする」の後は「今日の次のタスクへ」、「戻る」で元の画面とタスクの窓へ。スマホは今の形のまま。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
// 1920px の画面を左右に分けた、半分の幅
const ctx = await browser.newContext({ viewport: { width: 960, height: 1000 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const human = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined })).json();
const ai = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:wk743" }, body: data ? JSON.stringify(data) : undefined })).json();

// 今日のいちばん早い時刻に2つ並べる(5:00 と 5:30)。AI が人間に渡すタスクには手順を書く(#666)
const first = (
  await ai("POST", "/api/tasks", {
    title: "WK743 部品を発注する",
    status: "todo",
    assigneeType: "human",
    steps: ["見積もりのメールを開く", "`npm run check` を打つ", "発注の欄に数を書く"],
    description: "発注の前に、在庫を確かめる。\n\n```\necho stock\n```",
    scheduledDate: today,
    timeBlockStart: `${today}T05:00:00`,
    timeBlockEnd: `${today}T05:20:00`,
  })
).task;
const second = (
  await ai("POST", "/api/tasks", {
    title: "WK743 届いた部品を確かめる",
    status: "todo",
    assigneeType: "human",
    steps: ["箱を開ける"],
    scheduledDate: today,
    timeBlockStart: `${today}T05:30:00`,
    timeBlockEnd: `${today}T05:50:00`,
  })
).task;
check("setup: two human tasks with steps", !!first?.id && !!second?.id, JSON.stringify([first?.seq, second?.seq]));

// 画面が動き出す前に送ると取りこぼすので、窓が開くまで何度か送る
const openModal = async (page, task) => {
  for (let i = 0; i < 8; i++) {
    await page.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), task.id);
    const ok = await page.locator(".modal-head .task-id", { hasText: `#${task.seq}` }).waitFor({ timeout: 1500 }).then(() => true, () => false);
    if (ok) return true;
  }
  return false;
};

const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));

// 1. 浮かぶ窓の頭の「作業モード」で、/work/番号 に移る
await p.goto(`${B}/timeline`);
check("enter: the task window opens", await openModal(p, first));
await p.locator(".modal-head .work-open").click();
await p.waitForURL(new RegExp(`/work/${first.seq}$`), { timeout: 10_000 });
await p.locator(".work-head").waitFor({ timeout: 10_000 });
check("enter: the address is /work/<number>", p.url().endsWith(`/work/${first.seq}`), p.url());
check("enter: no side menu and no floating window", (await p.locator(".sidebar").count()) === 0 && (await p.locator(".task-modal").count()) === 0);
check("enter: the head says 作業モード", ((await p.locator(".work-label").textContent()) ?? "") === "作業モード");
check("enter: no work-mode button inside work mode", (await p.locator(".work-open").count()) === 0);

// 2. 手順: 1行ずつ済みの印。次にやる行に印。端末に覚える
const steps = p.locator(".work-step");
check("steps: one row per step", (await steps.count()) === 3);
check("steps: the first row is next", (await steps.nth(0).getAttribute("class"))?.includes("next"));
await steps.nth(0).getByRole("checkbox").click();
check("steps: checking marks the row done", (await steps.nth(0).getByRole("checkbox").getAttribute("aria-checked")) === "true");
check("steps: the next row moves down", (await steps.nth(1).getAttribute("class"))?.includes("next") && !(await steps.nth(0).getAttribute("class"))?.includes("next"));
check("steps: the count shows done / total", ((await p.locator(".work-steps-count").textContent()) ?? "").includes("済み 1 / 3"));
await p.reload();
await p.locator(".work-step").first().waitFor({ timeout: 10_000 });
check("steps: the check survives a reload (kept on this device)", (await steps.nth(0).getByRole("checkbox").getAttribute("aria-checked")) === "true");
const saved = (await human("GET", `/api/tasks/${first.id}`)).task;
check("steps: the task itself is not changed", JSON.stringify(saved.steps) === JSON.stringify(first.steps), JSON.stringify(saved.steps));
await steps.nth(1).getByRole("checkbox").click();
await steps.nth(2).getByRole("checkbox").click();
check("steps: all checked says so", ((await p.locator(".work-steps-done").textContent()) ?? "") === "手順はすべて済みました");
await steps.nth(2).getByRole("checkbox").click();
check("steps: unchecking brings the next mark back", (await steps.nth(2).getAttribute("class"))?.includes("next") && (await p.locator(".work-steps-done").count()) === 0);

// 3. 並び: 手順 → 説明 → コメント → たたんだ設定。設定は押すと開く
const y = async (sel) => (await p.locator(sel).first().boundingBox())?.y ?? -1;
const yDesc = await y(".desc-render");
const yComments = await y(".detail-side .activity");
const yToggle = await y(".work-settings-toggle");
check("order: steps, description, comments, then settings", (await y(".work-steps")) < yDesc && yDesc < yComments && yComments < yToggle, JSON.stringify([yDesc, yComments, yToggle]));
check("order: the code block in the description can be copied", (await p.locator(".desc-render .code-block .copy-btn").count()) >= 1);
check("settings: the delete button is folded too", !(await p.locator(".danger-zone").isVisible()));
check("settings: folded at first", !(await p.locator(".meta-row").isVisible()) && (await p.locator(".work-settings-toggle").getAttribute("aria-expanded")) === "false");
await p.locator(".work-settings-toggle").click();
check("settings: the toggle opens status and dates", await p.locator(".meta-row").isVisible());
check("settings: the delete button comes last", (await y(".danger-zone")) > (await y(".meta-row")));
const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("layout: no sideways scroll at half width", overflow <= 0, String(overflow));
const width = (await p.locator(".work-main").boundingBox())?.width ?? 0;
check("layout: the task uses the half width (not a 620px window)", width >= 880, String(width));
await p.screenshot({ path: `${SP}/wk743-work.png` });
await p.locator(".work-settings-toggle").click();

// 4. 「完了にする」→「今日の次のタスクへ」
await p.locator(".work-complete").click();
await p.locator(".work-next").waitFor({ timeout: 10_000 });
await p.waitForTimeout(1500);
check("complete: the task is done", (await human("GET", `/api/tasks/${first.id}`)).task?.status === "done");
await p.locator(".work-next").click();
await p.waitForURL(new RegExp(`/work/${second.seq}$`), { timeout: 10_000 }).catch(() => {});
check("next: opens the next task of today in work mode", p.url().endsWith(`/work/${second.seq}`), p.url());

// 5. 「戻る」で、作業モードに入る前の画面と、今のタスクの窓へ
await p.locator(".work-back").click();
await p.waitForURL(/\/timeline$/, { timeout: 10_000 }).catch(() => {});
check("back: returns to the screen before work mode", p.url().endsWith("/timeline"), p.url());
await p.locator(".modal-head .task-id", { hasText: `#${second.seq}` }).waitFor({ timeout: 10_000 }).catch(() => {});
check("back: the task worked on is open in its window", (await p.locator(".modal-head .task-id", { hasText: `#${second.seq}` }).count()) === 1);

// 6. 無い番号は、無いと言う。直接開いた時の「戻る」はホームへ
await p.goto(`${B}/work/999999`);
check("missing: an unknown number says so", ((await p.locator(".work-missing").textContent()) ?? "").includes("そのタスクはありません"));
await p.evaluate(() => sessionStorage.clear());
await p.goto(`${B}/work/${second.seq}`);
await p.locator(".work-back").click();
await p.waitForURL((u) => new URL(u).pathname === "/", { timeout: 10_000 }).catch(() => {});
check("back: opened directly, back goes home", new URL(p.url()).pathname === "/", p.url());

// 7. スマホは今の形のまま(作業モードの印を出さない)
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
await phone.addCookies(await ctx.cookies());
const q = await phone.newPage();
q.on("pageerror", (e) => errors.push(String(e)));
await q.goto(`${B}/`);
check("phone: the task window opens", await openModal(q, second));
check("phone: no work-mode button", !(await q.locator(".work-open").isVisible()));
await phone.close();

await human("PATCH", `/api/tasks/${second.id}`, { status: "archived" });
check("no page errors", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
