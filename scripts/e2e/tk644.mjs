import { chromium } from "playwright-core";
// #644: 状態ごとの画面を、絞り込みの付いた「タスク一覧」1つにまとめた。
// 絞り込みの札(すべて・状態)と件数・並び(やる順と日付順)・区切りの見出し・探す欄・サイドバーからの入り方を確かめる。
// ほかのテストのタスクも同じデータベースに居るので、題名が「T644」で始まる行だけを見る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const AI = "claude-code:tk644";
const req = async (m, path, b, ai) => {
  const headers = ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
  const r = await fetch(B + path, { method: m, headers, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mk = async (title, extra = {}) => (await req("POST", "/api/tasks", { title, status: "todo", project: "t644", assigneeType: "human", ...extra }, AI)).json.task;
const day = (n) => new Date(Date.now() + n * 86400e3).toLocaleDateString("sv-SE");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// --- 作り物のタスク ---
const old = await mk("T644 古いメモ");
const late = await mk("T644 期限切れの書類", { dueDate: day(-1) });
const hold = await mk("T644 図面を描く");
const next1 = await mk("T644 見積りを取る");
const next2 = await mk("T644 発注する");
await req("PUT", `/api/tasks/${next1.id}/deps`, { dependsOn: [hold.id] }, AI);
await req("PUT", `/api/tasks/${next2.id}/deps`, { dependsOn: [next1.id] }, AI);
const soon = await mk("T644 3日後の予約", { dueDate: day(3) });
const far = await mk("T644 来月の更新", { dueDate: day(40) });
const fresh = await mk("T644 新しいメモ");
const inbox = await mk("T644 受けたばかり", { status: "inbox" });
const backlog = await mk("T644 いつかやる", { status: "backlog" });
const doing = await mk("T644 作業中の物", { status: "doing" });
const finished = await mk("T644 済んだメモ");
await req("PATCH", `/api/tasks/${finished.id}`, { status: "done" });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
/** 題名が T644 で始まる行を、出ている順に。区切りの見出しも添える */
const mine = (page = p) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".list-section")].flatMap((sec) =>
      [...sec.querySelectorAll(".row .row-title")]
        .map((el) => el.childNodes[0]?.textContent?.trim() ?? "")
        .filter((t) => t.startsWith("T644"))
        .map((t) => [sec.querySelector(".list-section-head")?.childNodes[0]?.textContent?.trim() ?? null, t])
    )
  );
const open = async (path, page = p) => {
  await page.goto(`${B}${path}`);
  await page.locator(".task-filter-chips").waitFor({ timeout: 10_000 });
  await page.locator(".row, .empty").first().waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
};

// --- 1つの画面と、絞り込みの札 ---
await open("/todo");
check("pc: the status page is the one task list", (await p.locator("h1.view-title").textContent()) === "タスク一覧");
const chips = await p.locator(".task-filter").evaluateAll((els) => els.map((e) => [e.childNodes[0].textContent.trim(), e.getAttribute("href"), e.classList.contains("on"), e.getAttribute("aria-current")]));
check("pc: the filter chips list every place, with the current one marked", same(chips.map((c) => c.slice(0, 2)), [["すべて", "/tasks"], ["Inbox", "/inbox"], ["Backlog", "/backlog"], ["Todo", "/todo"], ["Doing", "/doing"], ["待ち", "/waiting_ext"], ["Done", "/done"], ["Archived", "/archived"]]) && same(chips.filter((c) => c[2]).map((c) => [c[0], c[3]]), [["Todo", "page"]]), JSON.stringify(chips));
const counts = (await req("GET", "/api/counts?stale=0")).json.counts;
const chipCount = (view) => p.locator(`.task-filter[data-view="${view}"] .task-filter-count`).textContent().catch(() => null);
check("pc: the chips carry the same counts as the sidebar", (await chipCount("todo")) === String(counts.todo) && (await chipCount("inbox")) === String(counts.inbox) && (await p.locator(".sidebar .nav-item", { hasText: "Inbox" }).locator(".nav-count").textContent()) === String(counts.inbox), JSON.stringify(counts));
// #906 の A3: サイドバーの状態の行は、Inbox と「タスク一覧」の2行だけ。Todo などは札で選ぶ
const sideRows = await p.locator(".sidebar .nav-item .nav-label").allTextContents();
check("pc: the sidebar keeps only Inbox and the task list for places", sideRows.includes("Inbox") && sideRows.includes("タスク一覧") && !["Backlog", "Todo", "Doing", "Done", "Archived"].some((x) => sideRows.includes(x)), JSON.stringify(sideRows));
check("pc: the task list row is marked on a filtered place", (await p.locator(".sidebar .nav-item.active .nav-label").textContent()) === "タスク一覧");
check("pc: the all chip counts the open places together", (await chipCount("all")) === String(counts.inbox + counts.backlog + counts.todo + counts.doing + counts.waiting));
check("pc: the sort-out button belongs to the inbox filter only", (await p.locator(".process-start").count()) === 0);
check("pc: closed places show no count", (await p.locator('.task-filter[data-view="done"] .task-filter-count').count()) === 0 && (await p.locator('.task-filter[data-view="archived"] .task-filter-count').count()) === 0);

// --- 並び: やる順(初め) ---
const order = await p.locator(".task-order button").evaluateAll((els) => els.map((e) => [e.textContent.trim(), e.getAttribute("aria-selected")]));
check("pc: the order switch offers turn, date and last-moved order, turn order first", same(order, [["やる順", "true"], ["日付順", "false"], ["動いた順", "false"]]), JSON.stringify(order));
const turn = await mine();
check(
  "pc: turn order groups my rows under the four headings",
  same(turn, [
    ["今日まで・優先", "T644 期限切れの書類"],
    ["ほかを待たせている", "T644 図面を描く"],
    ["ほかを待たせている", "T644 見積りを取る"],
    ["7日以内", "T644 3日後の予約"],
    ["その他", "T644 来月の更新"],
    ["その他", "T644 新しいメモ"],
    ["その他", "T644 発注する"],
    ["その他", "T644 古いメモ"],
  ]),
  JSON.stringify(turn)
);
const heads = await p.locator(".list-section-head").evaluateAll((els) => els.map((e) => e.childNodes[0].textContent.trim()));
const TIERS = ["今日まで・優先", "ほかを待たせている", "7日以内", "その他"];
check("pc: the headings come in the fixed order, each with its count", same(heads, TIERS.filter((t) => heads.includes(t))) && (await p.locator(".list-section-head .list-section-count").count()) === heads.length, JSON.stringify(heads));
const holdRow = p.locator(".row", { hasText: "T644 図面を描く" });
check("pc: a row that holds others up says how many wait", (await holdRow.locator(".chip-holds").textContent()) === "2件が待つ" && (await p.locator(".row", { hasText: "T644 古いメモ" }).locator(".chip-holds").count()) === 0);
check("pc: a row that waits for another shows what it waits for", (await p.locator(".row", { hasText: "T644 発注する" }).locator(".chip-blocked, .blocked-chip, [class*=blocked]").count()) > 0);

// --- 並び: 日付順(覚えておく) ---
await p.locator(".task-order button", { hasText: "日付順" }).click();
await p.waitForTimeout(300);
const byDate = await mine();
check(
  "pc: date order lists dated rows first by date, then undated rows newest first",
  same(byDate, [
    ["日付あり", "T644 期限切れの書類"],
    ["日付あり", "T644 3日後の予約"],
    ["日付あり", "T644 来月の更新"],
    ["日付なし", "T644 新しいメモ"],
    ["日付なし", "T644 発注する"],
    ["日付なし", "T644 見積りを取る"],
    ["日付なし", "T644 図面を描く"],
    ["日付なし", "T644 古いメモ"],
  ]),
  JSON.stringify(byDate)
);
await open("/todo");
check("pc: the chosen order is remembered on this device", (await p.locator(".task-order button.on").textContent()) === "日付順" && (await mine())[0][0] === "日付あり");
await p.locator(".task-order button", { hasText: "やる順" }).click();
await p.waitForTimeout(300);

// --- キーボードは、出ている順に動く ---
await p.keyboard.press("j");
const firstRow = await p.locator(".task-group .row").first().evaluate((el) => el.classList.contains("selected"));
check("pc: j selects the first row as shown", firstRow);

// --- 札で絞り込みを替える ---
await p.locator('.task-filter[data-view="all"]').click();
await p.waitForURL(`${B}/tasks`);
await p.locator(".row", { hasText: "T644 受けたばかり" }).first().waitFor({ timeout: 10_000 });
const all = (await mine()).map((r) => r[1]);
check("pc: the all chip shows every open place and no finished rows", ["T644 受けたばかり", "T644 いつかやる", "T644 作業中の物", "T644 古いメモ", "T644 期限切れの書類"].every((t) => all.includes(t)) && !all.includes("T644 済んだメモ") && (await p.locator(".task-filter.on").getAttribute("data-view")) === "all", JSON.stringify(all));
await p.locator('.task-filter[data-view="done"]').click();
await p.waitForURL(`${B}/done`);
await p.locator(".row", { hasText: "T644 済んだメモ" }).first().waitFor({ timeout: 10_000 });
check("pc: the done chip lists finished rows without an order switch or headings", (await p.locator(".task-order").count()) === 0 && (await p.locator(".list-section-head").count()) === 0 && (await p.locator(".row", { hasText: "T644 古いメモ" }).count()) === 0);
await p.locator('.task-filter[data-view="inbox"]').click();
await p.waitForURL(`${B}/inbox`);
await p.locator(".row", { hasText: "T644 受けたばかり" }).first().waitFor({ timeout: 10_000 });
check("pc: the inbox chip keeps the sort-out button", (await p.locator(".process-start").count()) === 1 && (await p.locator(".row", { hasText: "T644 古いメモ" }).count()) === 0);

// --- サイドバーの「タスク一覧」から開き、札で絞る(#906 の A3。前はサイドバーの行が状態ごとにあった) ---
await p.locator(".sidebar .nav-item", { hasText: "タスク一覧" }).click();
await p.waitForURL(`${B}/tasks`);
check("pc: the sidebar task list opens the all chip", (await p.locator(".task-filter.on").getAttribute("data-view")) === "all");
await p.locator('.task-filter[data-view="backlog"]').click();
await p.waitForURL(`${B}/backlog`);
await p.locator(".row", { hasText: "T644 いつかやる" }).first().waitFor({ timeout: 10_000 });
check("pc: a chip opens the list filtered to that place", (await p.locator("h1.view-title").textContent()) === "タスク一覧" && (await p.locator(".task-filter.on").getAttribute("data-view")) === "backlog" && (await p.locator(".sidebar .nav-item.active .nav-label").textContent()) === "タスク一覧");

// --- 探す欄: 絞り込みに関係なく、すべての状態から探す ---
// 空白で区切った語を、すべて含む物を探す(依存図の探し方と同じ)
await p.locator(".search-box input").fill("T644 メモ");
await p.locator(".row", { hasText: "T644 済んだメモ" }).first().waitFor({ timeout: 10_000 });
const found = await p.locator(".row .row-title").evaluateAll((els) => els.map((e) => e.childNodes[0]?.textContent?.trim()).filter((t) => t?.startsWith("T644")));
check("pc: searching looks through every place for rows that hold every word", same([...found].sort(), ["T644 古いメモ", "T644 新しいメモ", "T644 済んだメモ"].sort()), JSON.stringify(found));
check("pc: while searching the chips are dimmed and no chip is marked", (await p.locator(".task-filters.dim").count()) === 1 && (await p.locator(".task-filter-chips").evaluate((el) => Number(getComputedStyle(el).opacity))) < 1 && (await p.locator(".task-filter.on").count()) === 0 && (await p.locator(".task-order").count()) === 0 && (await p.locator("h1.view-title").textContent()) === "検索: T644 メモ");
// 全角で打っても、小文字で打っても、同じ物が当たる
await p.locator(".search-box input").fill("ｔ６４４　済んだ");
await p.waitForFunction(() => document.querySelectorAll(".row").length === 1, null, { timeout: 10_000 }).catch(() => {});
const wide = await p.locator(".row .row-title").evaluateAll((els) => els.map((e) => e.childNodes[0]?.textContent?.trim()));
check("pc: full-width and lower-case words find the same row", same(wide, ["T644 済んだメモ"]), JSON.stringify(wide));
await p.locator(".search-clear").click();
await p.locator(".task-filter.on").waitFor({ timeout: 10_000 });
check("pc: clearing the search brings the filter back", (await p.locator(".task-filter.on").getAttribute("data-view")) === "backlog");
check("pc: no page errors", errors.length === 0, errors.join(" | "));
await ctx.close();

// --- スマホ: 札の列だけを横に送る。画面は横に動かない ---
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const m = await phone.newPage();
const merrors = [];
m.on("pageerror", (e) => merrors.push(String(e)));
await open("/todo", m);
const geo = await m.evaluate(() => {
  const chips = document.querySelector(".task-filter-chips");
  const order = document.querySelector(".task-order").getBoundingClientRect();
  const row = chips.getBoundingClientRect();
  return { page: document.documentElement.scrollWidth, inner: window.innerWidth, chipsScroll: chips.scrollWidth, chipsClient: chips.clientWidth, orderTop: order.top, chipsBottom: row.bottom, orderRight: order.right };
});
check("phone: the page does not scroll sideways", geo.page <= geo.inner, JSON.stringify(geo));
check("phone: the chips scroll inside their own row", geo.chipsScroll > geo.chipsClient && geo.chipsClient <= geo.inner, JSON.stringify(geo));
check("phone: the order switch sits on its own line under the chips, inside the screen", geo.orderTop >= geo.chipsBottom - 1 && geo.orderRight <= geo.inner, JSON.stringify(geo));
const mturn = (await mine(m)).map((r) => r[0]);
check("phone: the same headings group the rows", mturn[0] === "今日まで・優先" && mturn.includes("その他"), JSON.stringify(mturn));
check("phone: no page errors", merrors.length === 0, merrors.join(" | "));

await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
