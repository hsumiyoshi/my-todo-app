import { chromium } from "playwright-core";
// #737: 期間の印。予定日を始まり、締切を終わりとする、日をまたぐタスク。
// 期間の間は、ホームの「今日」に持ち越さず「期間中」に1行だけ出す。朝の「決め直す」の数にも入れない。
// タスクの詳細で「期間にする」を付け外しでき、週のカレンダーでは始まりから終わりまでの帯で出す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const today = day(0);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
// 人間の側(ログインの合鍵)で送る。AI の鍵でも印は付けられるが、ここでは人間の操作を確かめる
const human = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined })).json();
const ai = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:sp737" }, body: data ? JSON.stringify(data) : undefined })).json();

// AI が会議のタスクを期間で作る(#723 の形)。始まりは2日前、終わりは7日後
const meeting = (await ai("POST", "/api/tasks", { title: "SP737 二人三脚の会議", status: "todo", assigneeType: "human", scheduledDate: day(-2), dueDate: day(7), span: true })).task;
const plain = (await human("POST", "/api/tasks", { title: "SP737 ふつうの持ち越し", status: "todo", scheduledDate: day(-2), dueDate: day(7) })).task;
check("the AI can create a task with the span mark", meeting.span === true, JSON.stringify(meeting.span));

// 1. ホーム: 期間の物は「期間中」に1行、印の無い物は「今日」に持ち越し
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/`);
const group = (label) => p.locator(".horizon-group").filter({ has: p.locator(".horizon-head", { hasText: new RegExp(`^${label}`) }) });
await p.locator(".row-title", { hasText: "SP737 二人三脚の会議" }).waitFor({ timeout: 10_000 });
check("home: the span task sits under 期間中", (await group("期間中").locator(".row-title", { hasText: "SP737 二人三脚の会議" }).count()) === 1);
check("home: the span task is not carried into 今日", (await group("今日").locator(".row-title", { hasText: "SP737 二人三脚の会議" }).count()) === 0);
check("home: a task without the mark is still carried into 今日", (await group("今日").locator(".row-title", { hasText: "SP737 ふつうの持ち越し" }).count()) === 1);
const chip = group("期間中").locator(".row", { hasText: "SP737 二人三脚の会議" }).locator(".span-chip");
check("home: the span chip shows the end and days left", ((await chip.textContent()) ?? "") === `期間 〜${md(day(7))}・残り7日`, await chip.textContent());
check("home: the span row has no carried-over mark", (await group("期間中").locator(".row", { hasText: "SP737 二人三脚の会議" }).locator(".meta-date.carried").count()) === 0);
await p.screenshot({ path: `${SP}/sp737-home.png` });

// 2. 朝の「決め直す」の数: 印を外すと1つ増える
const before = (await human("GET", "/api/nudges")).overdue;
await human("PATCH", `/api/tasks/${meeting.id}`, { span: false });
const after = (await human("GET", "/api/nudges")).overdue;
check("nudges: the span task is not counted as carried over", after === before + 1, `${before} -> ${after}`);
await human("PATCH", `/api/tasks/${meeting.id}`, { span: true });

// 3. タスクの詳細: 「期間にする」で付け外しできる。日付が片方だけの時は出さない
await p.goto(`${B}/tasks/${meeting.id}`);
const toggle = p.getByRole("checkbox", { name: "期間にする" });
await toggle.waitFor({ timeout: 10_000 });
check("detail: the toggle is on for a span task", await toggle.isChecked());
await toggle.uncheck();
await p.waitForTimeout(1500);
check("detail: unchecking saves span=false", (await human("GET", `/api/tasks/${meeting.id}`)).task?.span === false);
await toggle.check();
await p.waitForTimeout(1500);
check("detail: checking saves span=true", (await human("GET", `/api/tasks/${meeting.id}`)).task?.span === true);
const oneDate = (await human("POST", "/api/tasks", { title: "SP737 予定日だけ", status: "todo", scheduledDate: day(1) })).task;
await p.goto(`${B}/tasks/${oneDate.id}`);
await p.locator(".modal-head .task-id, .task-id").first().waitFor({ timeout: 10_000 });
check("detail: no checkbox when only one date is set", (await p.getByRole("checkbox", { name: "期間にする" }).count()) === 0);
// #789: 日付が片方だけでも、箱は薄く出す(消すと「期間の設定が消えた」と思われた)。押すと、何を入れれば選べるかを出す
const dim = p.locator("button.span-unavailable", { hasText: "期間にする" });
check("detail: a dim 期間にする shows when only one date is set (#789)", (await dim.count()) === 1);
check("detail: the dim box says it cannot be pressed", (await dim.getAttribute("aria-disabled")) === "true");
check("detail: no hint before pressing", (await p.locator(".span-hint").count()) === 0);
// aria-disabled の箱は、Playwright が「押せない」とみなして待ち続ける。人の指では押せるので force で押す
await dim.click({ force: true });
check("detail: pressing the dim box says what to enter", ((await p.locator(".span-hint").textContent()) ?? "") === "予定と締切を入れると選べます", await p.locator(".span-hint").textContent());
check("detail: pressing the dim box does not set the mark", (await human("GET", `/api/tasks/${oneDate.id}`)).task?.span === false);
const dueInput = p.locator("label.meta-chip", { hasText: "締切" }).locator('input[type="date"]');
await dueInput.fill(day(1));
await p.waitForTimeout(300);
check("detail: a 締切 on the same day as 予定 keeps the box dim", (await dim.count()) === 1);
check("detail: changing a date hides the old hint", (await p.locator(".span-hint").count()) === 0);
await dim.click({ force: true });
check("detail: the same-day hint asks for an earlier 予定", ((await p.locator(".span-hint").textContent()) ?? "") === "予定を締切より前の日にすると選べます", await p.locator(".span-hint").textContent());
await dueInput.fill(day(5));
const live = p.getByRole("checkbox", { name: "期間にする" });
await live.waitFor({ timeout: 5_000 });
check("detail: once 予定 is before 締切 the box can be checked", !(await live.isChecked()) && (await dim.count()) === 0);
await live.check();
await p.waitForTimeout(1500);
const saved = (await human("GET", `/api/tasks/${oneDate.id}`)).task;
check("detail: checking after entering 締切 saves the mark and the date", saved?.span === true && saved?.dueDate === day(5), JSON.stringify({ span: saved?.span, due: saved?.dueDate }));

// 4. 週のカレンダー: 始まりから終わりまで、日の列をまたぐ帯
// 印の無い物は、予定日か締切の日にだけ週に出る。上の「ふつうの持ち越し」は2日前と7日後なので、日曜の週にはどちらの日も入らない。
// 曜日に頼らないよう、今日が予定日の物で確かめる(31回目。日曜に落ちていた)
await human("POST", "/api/tasks", { title: "SP737 ふつうの予定", status: "todo", scheduledDate: today, dueDate: day(7) });
await p.goto(`${B}/timeline?mode=week`);
const bar = p.locator(".cal-span-bar", { hasText: "SP737 二人三脚の会議" });
await bar.waitFor({ timeout: 10_000 });
const col = await bar.evaluate((el) => el.style.gridColumn);
const [from, to] = col.split("/").map((x) => Number(x.trim()));
check("week: the band spans more than one day column", to - from >= 2, col);
check("week: the band shows the end date", ((await bar.textContent()) ?? "").includes(`〜${md(day(7))}`));
check("week: the span task is not repeated in the 予定 row", (await p.locator(".cal-allday .cal-chip", { hasText: "SP737 二人三脚の会議" }).count()) === 0);
check("week: a plain task stays in the 予定 row", (await p.locator(".cal-allday .cal-chip", { hasText: "SP737 ふつうの予定" }).count()) >= 1);
await p.screenshot({ path: `${SP}/sp737-week.png` });
await bar.click();
await p.locator(".modal-head .task-id", { hasText: `#${meeting.seq}` }).waitFor({ timeout: 10_000 }).catch(() => {});
check("week: clicking the band opens the task", (await p.locator(".modal-head .task-id", { hasText: `#${meeting.seq}` }).count()) === 1);

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
