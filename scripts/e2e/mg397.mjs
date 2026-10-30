import { chromium } from "playwright-core";
// #397: 一覧で選んだタスクを、同じ物として1つにするか、計画として束ねる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const api = async (method, path, data) =>
  (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
const add = async (o) => (await api("POST", "/api/tasks", { status: "todo", assigneeType: "human", ...o })).task;
const keep = await add({ title: "MG397 歯医者の予約", dueDate: "2031-05-20" });
const dup = await add({ title: "MG397 歯医者を予約する", dueDate: "2031-05-10", tags: ["health"] });
const a = await add({ title: "MG397 役所に届ける", project: "MG397家" });
const b = await add({ title: "MG397 鍵を返す", project: "MG397家" });
const ai = await add({ title: "MG397 AIの下調べ", assigneeType: "ai" });
const c = await add({ title: "MG397 電気を止める", scheduledDate: new Date().toLocaleDateString("sv-SE") });
const get = async (id) => (await api("GET", `/api/tasks/${id}`)).task;

await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
const row = (title) => p.locator(".row-wrap", { hasText: title }).first();

await p.goto(`${B}/todo`);
await row("MG397 歯医者の予約").waitFor({ timeout: 10_000 });
check("rows open as usual before choosing", (await p.locator(".merge-check").count()) === 0);
await p.getByRole("button", { name: "まとめる物を選ぶ" }).click();
check("choosing shows a box on each row", (await row("MG397 歯医者の予約").locator(".merge-check").count()) === 1);
check("an AI task cannot be chosen", await row("MG397 AIの下調べ").locator(".merge-check").isDisabled());
await row("MG397 AIの下調べ").locator(".row").click();
check("tapping an AI row does not choose it", ((await p.locator(".merge-bar").textContent()) ?? "").includes("0件を選んでいます"));

// 同じ物として1つにする: 行を押して選ぶ(開かない)
await row("MG397 歯医者の予約").locator(".row").click();
await row("MG397 歯医者を予約する").locator(".row").click();
check("tapping a row chooses it instead of opening", (await p.locator(".modal-overlay").count()) === 0 && ((await p.locator(".merge-bar").textContent()) ?? "").includes("2件を選んでいます"));
await p.locator(".merge-bar").getByRole("button", { name: "まとめる" }).click();
const dialog = p.getByRole("dialog", { name: "まとめ方を選ぶ" });
await dialog.waitFor({ timeout: 5_000 });
check("the dialog starts with merging into one, keeping the older task", (await dialog.getByRole("radio", { name: "同じ物として1つにする" }).getAttribute("aria-checked")) === "true" && (await dialog.getByLabel(`#${keep.seq} MG397 歯医者の予約`).isChecked()));
check("the dialog says the earlier due date is kept", ((await dialog.textContent()) ?? "").includes("締切は早い方(2031-05-10)"));
await p.screenshot({ path: `${SP}/mg397-merge.png` });
await dialog.getByRole("button", { name: "1つにする" }).click();
await p.locator(".app-toast", { hasText: `#${keep.seq} に1件を統合しました` }).waitFor({ timeout: 10_000 }).catch(() => {});
const kept = await get(keep.id);
check("the kept task takes the earlier due date and the tags", kept.dueDate === "2031-05-10" && kept.tags.includes("health"), JSON.stringify([kept.dueDate, kept.tags]));
check("the kept task notes what was merged", (kept.description ?? "").includes(`#${dup.seq} から統合: MG397 歯医者を予約する`));
check("the other task is archived", (await get(dup.id)).status === "archived");
check("choosing ends after merging", (await p.locator(".merge-bar").count()) === 0);
await p.waitForTimeout(1000);
check("the archived task leaves the list", (await row("MG397 歯医者を予約する").count()) === 0);

// 計画として束ねる: 新しい計画を作る
await p.getByRole("button", { name: "まとめる物を選ぶ" }).click();
await row("MG397 役所に届ける").locator(".merge-check").check();
await row("MG397 鍵を返す").locator(".merge-check").check();
await p.locator(".merge-bar").getByRole("button", { name: "まとめる" }).click();
await dialog.getByRole("radio", { name: "計画として束ねる" }).click();
check("bundling needs a plan name", await dialog.getByRole("button", { name: "束ねる" }).isDisabled());
await dialog.getByPlaceholder("計画の名前(例: 引っ越し)").fill("MG397 引っ越しの手続き");
await dialog.getByRole("button", { name: "束ねる" }).click();
await p.waitForTimeout(1500);
const [ra, rb] = [await get(a.id), await get(b.id)];
check("both tasks are steps of one new plan", ra.parentId && ra.parentId === rb.parentId && ra.status === "todo" && rb.status === "todo", JSON.stringify([ra.parentId, rb.parentId]));
const plan = await get(ra.parentId);
check("the new plan has the name and the shared project", plan.title === "MG397 引っ越しの手続き" && plan.project === "MG397家", JSON.stringify([plan.title, plan.project]));

// ホライズンでも選べる。走っている計画に束ねる
await p.goto(`${B}/`);
await row("MG397 電気を止める").waitFor({ timeout: 10_000 });
await p.getByRole("button", { name: "まとめる物を選ぶ" }).click();
await row("MG397 電気を止める").locator(".row").click();
check("tapping a horizon row chooses it instead of opening", (await p.locator(".modal-overlay").count()) === 0 && ((await p.locator(".merge-bar").textContent()) ?? "").includes("1件を選んでいます"));
await p.locator(".merge-bar").getByRole("button", { name: "まとめる" }).click();
check("with one task, only bundling can be chosen", await dialog.getByRole("radio", { name: "同じ物として1つにする" }).isDisabled());
await dialog.getByLabel(`#${plan.seq} MG397 引っ越しの手続き`).check();
await p.screenshot({ path: `${SP}/mg397-horizon.png` });
await dialog.getByRole("button", { name: "束ねる" }).click();
await p.waitForTimeout(1500);
check("the horizon task joins the running plan", (await get(c.id)).parentId === plan.id);

// 今日の始めの「全体を見渡す」でも選べる。束ねた物は計画のまとまりに出る
await p.goto(`${B}/start?step=2`);
await p.locator(".start-overview").waitFor({ timeout: 10_000 });
const overview = (await p.locator(".start-overview").textContent()) ?? "";
check("the overview groups the bundled steps under the plan", overview.includes("MG397 引っ越しの手続き"));
await p.locator(".start-overview").getByRole("button", { name: "まとめる物を選ぶ" }).click();
check("the overview hides 'next' while choosing", (await p.getByRole("button", { name: "見渡したので次へ" }).count()) === 0 && (await p.locator(".merge-bar-inline").count()) === 1);
check("the overview rows can be chosen", (await p.locator(".start-overview .merge-check").count()) > 0);
await p.getByRole("button", { name: "選ぶのをやめる" }).click();
check("stopping brings 'next' back", (await p.getByRole("button", { name: "見渡したので次へ" }).count()) === 1);
check("the AI task was never touched", (await get(ai.id)).status === "todo");
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
