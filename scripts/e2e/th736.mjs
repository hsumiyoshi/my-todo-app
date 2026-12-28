import { chromium } from "playwright-core";
// #736: テーマのページ。テーマごとに、走っている計画(段・進み具合・メモ)と、計画に入っていないタスクを見る。
// 各タスクには番号のボタンがあり、押すとそのタスクが開く(人間の注文)。計画のメモは人間も AI も書ける。
// テーマはテーマの枠(/frames)の設定を使う。終わったら設定を元に戻す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const AI = "claude-code:th736";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const human = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined })).json();
const ai = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": AI }, body: data ? JSON.stringify(data) : undefined })).json();
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": AI, Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};

// テーマの枠の設定を、このテスト用の2テーマにする(終わったら戻す)
const original = (await human("GET", "/api/frames?only=settings")).settings;
await human("PUT", "/api/frames", {
  categories: [
    { id: "th-robot", name: "TH736ロボ" },
    { id: "th-home", name: "TH736家" },
  ],
  restId: null,
  rules: [
    { kind: "tag", value: "th736r", categoryId: "th-robot" },
    { kind: "plan", value: "TH736片付け", categoryId: "th-home" },
  ],
  slots: [],
});

const GOALS = [];
try {
  // 親子の計画(3段。1段目は済み)と、【名前】の計画(2段)と、計画に入っていないタスク
  const parent = (await human("POST", "/api/tasks", { title: "TH736 腕の試作", status: "todo", tags: ["th736r"] })).task;
  const steps = [];
  for (const t of ["TH736 部品を選ぶ", "TH736 組む", "TH736 動かす"]) {
    steps.push((await human("POST", "/api/tasks", { title: t, status: "todo", parentId: parent.id, tags: ["th736r"] })).task);
    await new Promise((r) => setTimeout(r, 5));
  }
  await human("PATCH", `/api/tasks/${steps[0].id}`, { status: "done" });
  await human("POST", "/api/tasks", { title: "【TH736片付け】捨てる物を決める", status: "todo" });
  await human("POST", "/api/tasks", { title: "【TH736片付け】棚を買う", status: "todo" });
  // 長い題名(スマホの幅で折り返す事を確かめる)
  const single = (await human("POST", "/api/tasks", { title: "TH736 単発のロボ:部品の在庫を数えて足りない物を書き出し、発注先ごとに分けて見積もりを頼む", status: "todo", tags: ["th736r"], dueDate: day(3) })).task;
  const inbox = (await human("POST", "/api/tasks", { title: "TH736 Inboxの物", status: "inbox", tags: ["th736r"] })).task;
  // テーマの目標(#751 の B)。家には今年の目標、ロボには今週に当たる計画の節目(#1776)だけを置く。日は朝4時で区切る
  const today = new Date(Date.now() - 4 * 3600_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  GOALS.push({ kind: "year", period: today.slice(0, 4), category: "th-home" });
  await human("PUT", "/api/three/goals", { ...GOALS[0], text: "TH736 家を片付ける" });
  const miles = await mcp("set_plan_milestones", {
    plan: `#${parent.seq}`,
    milestones: [
      { text: "TH736 部品が決まっている", due: today, steps: [steps[0], steps[1]].map((t) => `#${t.seq}`) },
      { text: "TH736 腕が動く", due: day(30), steps: [`#${steps[2].seq}`] },
    ],
  });
  await human("POST", "/api/milestones", { draft: { plan: parent.id, ok: true } });
  check("mcp: set_plan_milestones writes a draft for the parent plan", !miles.error, miles.error ?? "");
  const weekText = `TH736 部品が決まっている(${Number(today.slice(5, 7))}/${Number(today.slice(8, 10))})`;

  // AI が計画のメモを書く(MCP の set_plan_note。番号で親子の計画を指せる)
  const note = await mcp("set_plan_note", { plan: `#${parent.seq}`, purpose: "TH736 展示会で動く腕を見せる", why: "部品・組立・試運転で切った" });
  check("mcp: set_plan_note resolves #seq of a parent to its plan", note.key === parent.id && note.note?.purpose === "TH736 展示会で動く腕を見せる", JSON.stringify(note).slice(0, 160));
  const labelNote = await mcp("set_plan_note", { plan: "【TH736片付け】", finish: "床が見える" });
  check("mcp: set_plan_note resolves 【名前】 to the label plan", labelNote.key === "label:TH736片付け", JSON.stringify(labelNote).slice(0, 160));
  const bad = await mcp("set_plan_note", { plan: `#${single.seq}`, purpose: "x" });
  check("mcp: a plain task is not a plan", /サブタスクを持つ親でも/.test(bad.error ?? ""), bad.error);

  // 1. 左のメニューの「頭の地図」(#1744。前は「テーマ」)は、窓で開く(#1757。詳しくは mw1757)。テーマごとのカードは、一覧のページで確かめる
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  await p.locator(".sidebar a.nav-item", { hasText: "頭の地図" }).click();
  await p.locator(".map-window").waitFor({ timeout: 10_000 });
  check("menu: 頭の地図 opens as a window over the same page", new URL(p.url()).pathname === "/", p.url());
  await p.goto(`${B}/themes`);
  const robotCard = p.locator(".theme-card", { hasText: "TH736ロボ" });
  await robotCard.waitFor({ timeout: 10_000 });
  check("list: the menu entry is marked active", (await p.locator(".sidebar a.nav-item.active", { hasText: "頭の地図" }).count()) === 1);
  check("list: one card per theme", (await p.locator(".theme-card").count()) >= 2, String(await p.locator(".theme-card").count()));
  const robotText = (await robotCard.textContent()) ?? "";
  check("list: the card counts running plans and tasks outside plans", (await robotCard.locator(".map-branch").count()) === 1 && robotText.includes("計画に入っていないタスク 1件"), robotText);
  check("list: the card shows progress", robotText.includes("済み 1 / 3"), robotText);
  check("list: the card shows the next step with its number", robotText.includes(`#${steps[1].seq}`) && robotText.includes("TH736 組む"), robotText);
  check("list: the card has the theme color", /frame-c\d/.test((await robotCard.getAttribute("class")) ?? ""));
  // 目標の2行(#751 の B)。無い物は「まだ」と出す
  check("list: the card shows this week's goal", ((await robotCard.locator(".theme-card-goals").textContent()) ?? "").includes(`今週: ${weekText}`), (await robotCard.locator(".theme-card-goals").textContent()) ?? "");
  check("list: a missing yearly goal says so", ((await robotCard.locator(".theme-card-goals").textContent()) ?? "").includes("今年: まだ書いていません"));
  check("list: the other theme shows its yearly goal", ((await p.locator(".theme-card", { hasText: "TH736家" }).locator(".theme-card-goals").textContent()) ?? "").includes("今年: TH736 家を片付ける"));
  // 設定の画面は「テーマの設定」と呼び、一覧の上から行ける(#751 の A)
  const settingsLink = p.locator(".theme-settings-link");
  check("list: the header links to テーマの設定", ((await settingsLink.textContent()) ?? "").trim() === "テーマの設定" && (await settingsLink.getAttribute("href")) === "/frames");
  await p.screenshot({ path: `${SP}/th736-list.png` });

  // 2. テーマのページ。計画は畳んだ形で、目的・進み具合・次の段
  await robotCard.locator(".theme-card-head").click();
  await p.waitForURL(/\/themes\/th-robot$/, { timeout: 10_000 });
  const plan = p.locator(".theme-plan", { hasText: "TH736 腕の試作" });
  await plan.waitFor({ timeout: 10_000 });
  check("page: heading is the theme name", ((await p.locator(".theme-page-name").textContent()) ?? "") === "TH736ロボ");
  check("page: the folded plan shows the purpose the AI wrote", ((await plan.locator(".theme-plan-purpose").textContent()) ?? "") === "目的: TH736 展示会で動く腕を見せる");
  check("page: the folded plan shows done / total", ((await plan.locator(".theme-plan-count").textContent()) ?? "").includes("済み 1 / 3"));
  check("page: one mini cell per step, the done one filled", (await plan.locator(".theme-plan-mini span").count()) === 3 && (await plan.locator(".theme-plan-mini span.done").count()) === 1);
  check("page: other themes' plans are not here", (await p.locator(".theme-plan", { hasText: "TH736片付け" }).count()) === 0);
  const goalsBox = p.locator(".theme-goals");
  check("page: this week's goal is under the heading", ((await goalsBox.locator("div", { hasText: "今週の目標" }).locator("dd").textContent()) ?? "") === weekText);
  check("page: a missing yearly goal points to the lifeplan page", (await goalsBox.locator("a[href='/lifeplan']").count()) === 1 && ((await goalsBox.textContent()) ?? "").includes("まだ書いていません"));

  // 3. 次の段の番号を押すと、そのタスクが開く
  await plan.locator(".theme-plan-next .theme-seq", { hasText: `#${steps[1].seq}` }).click();
  await p.locator(".modal-head .task-id", { hasText: `#${steps[1].seq}` }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("page: the next step's number opens that task", (await p.locator(".modal-head .task-id", { hasText: `#${steps[1].seq}` }).count()) === 1);
  await p.locator(".modal-close").first().click();
  await p.locator(".modal-head").waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});

  // 4. 開くと、メモの3欄と、段の一覧(番号つき)と、親のタスク
  await plan.locator(".theme-plan-head").click();
  check("open: aria-expanded flips", (await plan.locator(".theme-plan-head").getAttribute("aria-expanded")) === "true");
  const rows = plan.locator(".theme-step");
  check("open: every step is listed", (await rows.count()) === 3);
  const seqs = await plan.locator(".theme-step .theme-seq").allTextContents();
  check("open: every step has its number", JSON.stringify(seqs) === JSON.stringify(steps.map((s) => `#${s.seq}`)), JSON.stringify(seqs));
  check("open: the done step is marked done", (await rows.nth(0).getAttribute("class"))?.includes("done") && ((await rows.nth(0).locator(".theme-step-mark").textContent()) ?? "") === "✓");
  check("open: the next step is marked next", (await rows.nth(1).getAttribute("class"))?.includes("next"));
  check("open: the parent task has its number", ((await plan.locator(".theme-plan-parent .theme-seq").textContent()) ?? "") === `#${parent.seq}`);
  const lines = plan.locator(".theme-note-line");
  // 名前の行(#1501)が頭に増えた。行は名前の札で探す
  const noteLine = (label) => lines.filter({ has: p.locator(".theme-note-label", { hasText: label }) });
  check("open: four memo lines (name, purpose, finish, why)", JSON.stringify(await lines.locator(".theme-note-label").allTextContents()) === JSON.stringify(["名前", "目的", "終わりの形", "切り方の考え"]));
  check("open: an empty memo line says so", ((await noteLine("終わりの形").locator(".theme-note-empty").textContent()) ?? "") === "まだ書いていません");
  await rows.nth(2).locator(".theme-seq").click();
  await p.locator(".modal-head .task-id", { hasText: `#${steps[2].seq}` }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("open: a step's number opens that task", (await p.locator(".modal-head .task-id", { hasText: `#${steps[2].seq}` }).count()) === 1);
  await p.locator(".modal-close").first().click();
  await p.locator(".modal-head").waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});

  // 5. 人間がメモを書く。Enter で残り、ページを読み直しても出る
  await noteLine("終わりの形").getByRole("button", { name: "終わりの形を書く" }).click();
  const input = noteLine("終わりの形").getByRole("textbox", { name: "終わりの形を書く" });
  await input.fill("TH736 腕が10回続けて動く");
  await input.press("Enter");
  await noteLine("終わりの形").locator(".theme-note-value").waitFor({ timeout: 10_000 }).catch(() => {});
  check("memo: the written line is shown", ((await noteLine("終わりの形").locator(".theme-note-value").textContent()) ?? "") === "TH736 腕が10回続けて動く");
  const saved = (await human("GET", "/api/themes")).themes.find((t) => t.id === "th-robot")?.plans.find((x) => x.key === parent.id)?.note;
  check("memo: saved by the human, other lines kept", saved?.finish === "TH736 腕が10回続けて動く" && saved?.purpose === "TH736 展示会で動く腕を見せる" && saved?.updatedBy === "human", JSON.stringify(saved));
  await noteLine("切り方の考え").getByRole("button", { name: "切り方の考えを書き直す" }).click();
  await noteLine("切り方の考え").getByRole("textbox").fill("消すつもりの文");
  await noteLine("切り方の考え").getByRole("button", { name: "やめる" }).click();
  check("memo: cancel keeps the old line", ((await noteLine("切り方の考え").locator(".theme-note-value").textContent()) ?? "") === "部品・組立・試運転で切った");
  await noteLine("切り方の考え").getByRole("button", { name: "切り方の考えを書き直す" }).click();
  await noteLine("切り方の考え").getByRole("textbox").press("Escape");
  check("memo: Escape closes the input", (await noteLine("切り方の考え").getByRole("textbox").count()) === 0);
  await noteLine("目的").getByRole("button", { name: "目的を書き直す" }).click();
  // 201字を打つと、200字で止まる
  await noteLine("目的").getByRole("textbox").fill("");
  await noteLine("目的").getByRole("textbox").pressSequentially("あ".repeat(201), { delay: 0 });
  check("memo: the input stops at 200 characters", ((await noteLine("目的").getByRole("textbox").inputValue()) ?? "").length === 200);
  await noteLine("目的").getByRole("button", { name: "やめる" }).click();
  await p.screenshot({ path: `${SP}/th736-page.png` });

  // 6. 計画に入っていないタスク: 番号つき。Inbox は出さない。番号で開く
  const singles = p.locator(".theme-single");
  check("singles: the task outside plans is listed", (await singles.filter({ hasText: "TH736 単発のロボ" }).count()) === 1);
  check("singles: plan steps and Inbox are not listed", (await singles.filter({ hasText: "TH736 組む" }).count()) === 0 && (await singles.filter({ hasText: "TH736 Inboxの物" }).count()) === 0);
  check("singles: the due chip is shown", ((await singles.filter({ hasText: "TH736 単発のロボ" }).textContent()) ?? "").includes("締切"));
  await singles.filter({ hasText: "TH736 単発のロボ" }).locator(".theme-seq", { hasText: `#${single.seq}` }).click();
  await p.locator(".modal-head .task-id", { hasText: `#${single.seq}` }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("singles: the number opens that task", (await p.locator(".modal-head .task-id", { hasText: `#${single.seq}` }).count()) === 1);
  await p.locator(".modal-close").first().click();
  await p.locator(".modal-head").waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});

  // 7. 計画名のルールで入るテーマ。AI の書いた「終わりの形」が出る
  await p.locator(".theme-page-head .link-btn", { hasText: "頭の地図" }).click();
  await p.waitForURL(/\/themes$/, { timeout: 10_000 });
  await p.locator(".theme-card", { hasText: "TH736家" }).locator(".theme-card-head").click();
  await p.waitForURL(/\/themes\/th-home$/, { timeout: 10_000 });
  const homePlan = p.locator(".theme-plan", { hasText: "【TH736片付け】" });
  await homePlan.waitFor({ timeout: 10_000 });
  check("label plan: grouped under the theme of its plan-name rule", (await homePlan.count()) === 1);
  await homePlan.locator(".theme-plan-head").click();
  check("label plan: the AI's finish line is shown", ((await homePlan.locator(".theme-note-line").filter({ has: p.locator(".theme-note-label", { hasText: "終わりの形" }) }).locator(".theme-note-value").textContent()) ?? "") === "床が見える");
  check("label plan: no parent row for a label plan", (await homePlan.locator(".theme-plan-parent").count()) === 0);
  check("page: link to the theme settings", ((await p.locator(".theme-foot a[href='/frames']").textContent()) ?? "") === "テーマの設定");
  check("page: the yearly goal of this theme is shown", ((await p.locator(".theme-goals").textContent()) ?? "").includes("TH736 家を片付ける") && ((await p.locator(".theme-goals").textContent()) ?? "").includes("今週(日曜〜土曜)に当たる節目はありません"));

  // 8. 無いテーマは、無いと言う
  await p.goto(`${B}/themes/zzz-none`);
  await p.locator(".theme-empty", { hasText: "そのテーマはありません" }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("unknown theme says it does not exist", (await p.locator(".theme-empty", { hasText: "そのテーマはありません" }).count()) === 1);

  // 9. ホームの見出しの行の「頭の地図」。画面を移らずに、窓で開く(#1757。くわしくは mw1757)
  await p.goto(`${B}/`);
  await p.locator(".page-header .header-link", { hasText: "頭の地図" }).click();
  check("home: '頭の地図' opens the map window", await p.locator(".map-window .theme-list").waitFor({ timeout: 10_000 }).then(() => true, () => false), p.url());

  // 10. スマホの幅: メニューのシートに「頭の地図」。テーマのページは横にはみ出さない
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.addCookies(await ctx.cookies());
  const q = await phone.newPage();
  q.on("pageerror", (e) => errors.push(String(e)));
  await q.goto(`${B}/`);
  await q.getByRole("button", { name: /^メニュー/ }).click();
  await q.locator(".sheet-item", { hasText: "頭の地図" }).click();
  check("phone: the menu sheet has 頭の地図", await q.locator(".map-window .theme-list").waitFor({ timeout: 10_000 }).then(() => true, () => false), q.url());
  await q.goto(`${B}/themes/th-robot`);
  const qPlan = q.locator(".theme-plan", { hasText: "TH736 腕の試作" });
  await qPlan.waitFor({ timeout: 10_000 });
  await qPlan.locator(".theme-plan-head").click();
  const overflow = await q.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("phone: the theme page does not scroll sideways", overflow <= 0, String(overflow));
  // 長い題名は、行の中で折り返す(はみ出して切れない)
  const clipped = await q.locator(".theme-single .theme-step-title").first().evaluate((el) => el.scrollWidth - el.clientWidth);
  check("phone: a long title wraps inside its row", clipped <= 1, String(clipped));
  await q.screenshot({ path: `${SP}/th736-phone.png` });
  await phone.close();

  await human("PATCH", `/api/tasks/${inbox.id}`, { status: "archived" });
} finally {
  for (const g of GOALS) await human("PUT", "/api/three/goals", { ...g, text: "" });
  await human("PUT", "/api/frames", original);
}

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
