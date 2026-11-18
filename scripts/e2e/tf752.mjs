import { chromium } from "playwright-core";
// #752: テーマと計画の紐づけを、人間がテーマのページで手で直す。
// 「テーマを変える」(計画に入っていないタスク・計画)・「計画に入れる」・「計画から外す」と、テーマの設定の「手で直した物」の「戻す」。
// 直した物はルールより先に効き、AIは書き換えられない。テーマの設定は終わったら戻す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const ai = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:tf752" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const task = async (id) => (await human("GET", `/api/tasks/${id}`)).json.task;

const original = (await human("GET", "/api/frames?only=settings")).json.settings;
await human("PUT", "/api/frames", {
  categories: [
    { id: "tf-robot", name: "TF752ロボ" },
    { id: "tf-home", name: "TF752家" },
    { id: "tf-other", name: "TF752他" },
  ],
  restId: "tf-other",
  rules: [
    { kind: "tag", value: "tf752r", categoryId: "tf-robot" },
    { kind: "plan", value: "TF752片付け", categoryId: "tf-home" },
  ],
  slots: [],
});

const made = [];
const add = async (body) => {
  const t = (await human("POST", "/api/tasks", { status: "todo", ...body })).json.task;
  made.push(t);
  await new Promise((r) => setTimeout(r, 5));
  return t;
};
try {
  // 【名前】の計画(家)・親子の計画(ロボ)・計画に入っていないタスク(ロボ)
  await add({ title: "【TF752片付け】捨てる物を決める" });
  await add({ title: "【TF752片付け】棚を買う" });
  const arm = await add({ title: "TF752 腕の試作", tags: ["tf752r"] });
  await add({ title: "TF752 部品を選ぶ", tags: ["tf752r"], parentId: arm.id });
  await add({ title: "TF752 組む", tags: ["tf752r"], parentId: arm.id });
  const count = await add({ title: "TF752 部品を数える", tags: ["tf752r"] });

  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  const open = async (id) => {
    await p.goto(`${B}/themes/${id}`);
    await p.locator(".theme-page-name").waitFor({ timeout: 10_000 });
    await p.waitForTimeout(400);
  };
  const singleRow = (title) => p.locator(".theme-single", { hasText: title });
  const plan = (name) => p.locator(".theme-plan", { hasText: name });
  const settle = () => p.waitForTimeout(800);

  // 1. 計画に入っていないタスクの「テーマを変える」: そのタスクだけが別のテーマへ移る
  await open("tf-robot");
  check("single: starts on the robot page by its tag", (await singleRow("TF752 部品を数える").count()) === 1);
  await singleRow("TF752 部品を数える").getByRole("combobox", { name: `#${count.seq} のテーマを変える` }).selectOption({ label: "TF752家" });
  await settle();
  check("single: it leaves the robot page", (await singleRow("TF752 部品を数える").count()) === 0);
  check("single: the toast says where to undo", (await p.locator(".app-toast", { hasText: "手で直した物" }).count()) >= 1);
  check("single: the other tasks with the same tag stay", (await plan("TF752 腕の試作").count()) === 1);
  await open("tf-home");
  const moved = singleRow("TF752 部品を数える");
  check("single: it is on the home page now", (await moved.count()) === 1);
  check("single: it carries the 手で直した mark", (await moved.locator(".theme-fixed").count()) === 1);
  const ruleTheme = (await human("GET", "/api/frames")).json.tasks.find((t) => t.id === count.id)?.categoryId;
  check("single: the fix beats the tag rule everywhere (home frame list too)", ruleTheme === "tf-home", String(ruleTheme));

  // 2. 「計画に入れる」: 【名前】の計画を選ぶと、題名の頭に【名前】が付き、計画の段になる
  await moved.getByRole("combobox", { name: `#${count.seq} を計画に入れる` }).selectOption({ label: "【TF752片付け】" });
  await settle();
  check("join: the title gets the plan name", (await task(count.id)).title === "【TF752片付け】TF752 部品を数える", (await task(count.id)).title);
  check("join: it is no longer outside plans", (await singleRow("TF752 部品を数える").count()) === 0);
  const homePlan = plan("【TF752片付け】");
  await homePlan.locator(".theme-plan-head").click();
  check("join: the plan now has three steps", (await homePlan.locator(".theme-step").count()) === 3);

  // 3. 「計画から外す」: 【名前】が外れ、計画に入っていないタスクに戻る。テーマは家に残る
  await homePlan.getByRole("button", { name: `#${count.seq} を計画から外す` }).click();
  await settle();
  check("leave: the plan name is removed from the title", (await task(count.id)).title === "TF752 部品を数える", (await task(count.id)).title);
  check("leave: it is back outside plans, on the same theme", (await singleRow("TF752 部品を数える").count()) === 1);
  // もう一度入れる(この入れた記録が、AI の書き換えを止める。手で直した物の一覧にも出る)
  await singleRow("TF752 部品を数える").getByRole("combobox", { name: `#${count.seq} を計画に入れる` }).selectOption({ label: "【TF752片付け】" });
  await settle();
  check("join again: the task is a step again", (await task(count.id)).title === "【TF752片付け】TF752 部品を数える");

  // 4. 計画の「テーマを変える」: 親子の計画は、段ごと移る
  await open("tf-robot");
  const armPlan = plan("TF752 腕の試作");
  await armPlan.locator(".theme-plan-head").click();
  await armPlan.getByRole("combobox", { name: "TF752 腕の試作 のテーマを変える" }).selectOption({ label: "TF752他" });
  await settle();
  check("plan theme: the plan leaves the robot page", (await plan("TF752 腕の試作").count()) === 0);
  await open("tf-other");
  check("plan theme: the plan is on the other page with the mark", (await plan("TF752 腕の試作").locator(".theme-fixed").count()) === 1);
  await p.screenshot({ path: `${SP}/tf752-theme.png` });

  // 5. AI は、人間が計画に入れた・外したタスクの、【名前】と親を変えられない
  const aiParent = await ai("PATCH", `/api/tasks/${count.id}`, { parentId: arm.id });
  check("ai: cannot move a hand-fixed task into another plan", aiParent.status === 400 && /手で直しました/.test(aiParent.json?.error ?? ""), JSON.stringify(aiParent.json).slice(0, 120));
  const aiFix = await ai("POST", "/api/themes/fix", { action: "theme", taskId: count.id, categoryId: "tf-robot" });
  check("ai: cannot change the hand-fixed theme", aiFix.status === 403, String(aiFix.status));

  // 6. テーマの設定の「手で直した物」: 一覧と「戻す」
  await p.goto(`${B}/frames`);
  const fixes = p.locator("section[aria-label='手で直した物']");
  await fixes.locator(".frames-fix").first().waitFor({ timeout: 10_000 });
  const rows = (await fixes.locator(".frames-fix-what").allTextContents()).map((s) => s.replace(/\s+/g, " ").trim());
  check("list: the task's theme fix is listed", rows.some((r) => r.includes(`#${count.seq} 【TF752片付け】TF752 部品を数える → TF752家`)), JSON.stringify(rows));
  check("list: the plan's theme fix is listed on its parent", rows.some((r) => r.includes(`#${arm.seq} TF752 腕の試作 → TF752他`)), JSON.stringify(rows));
  check("list: the join is listed with the plan name", rows.some((r) => r.includes(`#${count.seq} 【TF752片付け】TF752 部品を数える: 【TF752片付け】に入れた`)), JSON.stringify(rows));
  check("list: the fixes do not make the settings dirty", ((await p.locator(".frames-state").textContent()) ?? "") === "保存してあります");
  await fixes.getByRole("button", { name: `#${arm.seq} TF752 腕の試作 のテーマの直しを戻す` }).click();
  await p.locator(".app-toast", { hasText: "直す前に戻しました" }).waitFor({ timeout: 10_000 }).catch(() => {});
  await settle();
  check("undo: the plan's fix is gone from the list", (await fixes.locator(".frames-fix-what", { hasText: "腕の試作" }).count()) === 0);
  check("undo: undoing does not leave the settings dirty", ((await p.locator(".frames-state").textContent()) ?? "") === "保存してあります", (await p.locator(".frames-state").textContent()) ?? "");
  await open("tf-robot");
  check("undo: the plan is back on the robot page", (await plan("TF752 腕の試作").count()) === 1);
  // 計画に入れた物を戻すと、題名が前の形に戻る
  await p.goto(`${B}/frames`);
  await fixes.getByRole("button", { name: `#${count.seq} 【TF752片付け】TF752 部品を数える の計画の出入りを戻す` }).click();
  await settle();
  check("undo: the join is undone and the title is back", (await task(count.id)).title === "TF752 部品を数える", (await task(count.id)).title);

  // 7. スマホの幅でも、直す欄が横にはみ出さない
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.addCookies(await ctx.cookies());
  const q = await phone.newPage();
  await q.goto(`${B}/themes/tf-home`);
  await q.locator(".theme-single").first().waitFor({ timeout: 10_000 });
  const overflow = await q.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("phone: the theme page with fix controls does not scroll sideways", overflow <= 0, String(overflow));
  await q.screenshot({ path: `${SP}/tf752-phone.png` });
  await phone.close();
} finally {
  const left = (await human("GET", "/api/themes/fix")).json;
  for (const t of left?.tasks ?? []) await human("POST", "/api/themes/fix", { action: "undo", kind: "task", key: t.taskId });
  for (const l of left?.labels ?? []) await human("POST", "/api/themes/fix", { action: "undo", kind: "label", key: l.label });
  for (const x of left?.plans ?? []) await human("POST", "/api/themes/fix", { action: "undo", kind: "plan", key: x.taskId });
  for (const t of made) await human("PATCH", `/api/tasks/${t.id}`, { status: "archived" });
  await human("PUT", "/api/frames", original);
}

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
