import { chromium } from "playwright-core";
// #390: 今日の始めで書き出した物を、タスクにする前に1件ずつ仕分ける。scripts/e2e/run.sh から起動する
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
// 見比べる登録済み(どれもほかの台帳の物と重ならない、作った言葉を使う)
const filed = (await api("POST", "/api/tasks", { title: "ソラマメ申告の書類を探す", status: "todo", assigneeType: "human" })).task;
await api("POST", "/api/tasks", { title: "クルミ歯科を予約する", status: "todo", assigneeType: "human" });
const today = new Date().toLocaleDateString("sv-SE");
const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString("sv-SE");
const mine = async () =>
  ((await api("GET", "/api/tasks?status=inbox,backlog,todo,doing")).tasks ?? []).filter((t) => /ソラマメ|ヒバリ|クルミ|ツグミ|モズ/.test(t.title));

await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
const current = async () => (await p.locator(".weekly-steps li.current").textContent()) ?? "";
const title = p.locator("#start-sort-title");
const decide = (name) => p.locator(".start-sort .weekly-actions").getByRole("button", { name, exact: true }).click();
const waitLine = async (text) => {
  await p.waitForFunction((t) => document.querySelector("#start-sort-title")?.value === t, text, { timeout: 10_000 }).catch(() => {});
  return title.inputValue();
};

await p.goto(`${B}/start`);
await p.locator(".start-dump textarea").waitFor({ timeout: 10_000 });
await p.locator(".start-dump textarea").fill("・ソラマメ申告\nヒバリ家に電話\nクルミ歯科の予約\nツグミ靴を直す\nモズ牛乳\nヒバリ家に電話");
check("writing down does not make tasks yet", ((await p.locator(".start-dump-status").textContent()) ?? "").includes("5件を、次の手順で1件ずつ仕分けます"));
await p.getByRole("button", { name: "仕分けへ(5件)" }).click();
await p.locator(".start-sort").waitFor({ timeout: 10_000 });
check("the next step is sorting", (await current()).includes("仕分ける") && p.url().endsWith("/start?step=1"), await current());
check("no task was made by writing down", (await mine()).length === 2);
check("the first line is ready to sort", (await title.inputValue()) === "ソラマメ申告" && ((await p.locator(".start-sort-left").textContent()) ?? "").includes("あと 5件"));

// 1. 登録済みと同じ: 似たタスクを出し、選ぶと起票しない
const similar = (await p.locator(".start-sort-similar").textContent().catch(() => "")) ?? "";
check("a similar filed task is shown", similar.includes(`#${filed.seq} ソラマメ申告の書類を探す`) && similar.includes("Todo"), similar);
await p.locator(".start-sort-similar li", { hasText: "ソラマメ申告の書類を探す" }).getByRole("button", { name: "これと同じ" }).click();
check("choosing the same task moves on", (await waitLine("ヒバリ家に電話")) === "ヒバリ家に電話");
check("the same line made no task", (await mine()).length === 2);
check("the choice is told", ((await p.locator(".start-sort-notice").textContent()) ?? "").includes(`登録済みの #${filed.seq} と同じ`));
await p.screenshot({ path: `${SP}/so390-sort.png` });

// 2. やる: 次にすることへ直して、今日やるタスクにする
await title.fill("ヒバリ家に電話して日程を決める");
await decide("今日やる");
await waitLine("クルミ歯科の予約");
let tasks = await mine();
const call = tasks.find((t) => t.title === "ヒバリ家に電話して日程を決める");
check("doing it today makes a task for today with the edited title", call?.status === "todo" && call.scheduledDate === today && call.createdBy === "human" && call.assigneeType === "human", JSON.stringify(call));

// 3. 似た物があっても、別の事なら明日やる
check("a similar task is offered for the dentist", ((await p.locator(".start-sort-similar").textContent().catch(() => "")) ?? "").includes("クルミ歯科を予約する"));
await decide("明日やる");
await waitLine("ツグミ靴を直す");
tasks = await mine();
check("doing it tomorrow schedules tomorrow", tasks.find((t) => t.title === "クルミ歯科の予約")?.scheduledDate === tomorrow);

// 4. いつか → Backlog、5. 書いて済んだ → 何も作らない
await decide("いつか(Backlog)");
await waitLine("モズ牛乳");
await decide("書いて済んだ");
await p.locator(".start-overview").waitFor({ timeout: 10_000 });
tasks = await mine();
check("someday goes to the backlog", tasks.find((t) => t.title === "ツグミ靴を直す")?.status === "backlog");
check("written-and-done makes no task", !tasks.some((t) => t.title.includes("モズ")));
check("nothing went to the inbox", !tasks.some((t) => t.status === "inbox"), JSON.stringify(tasks.map((t) => [t.title, t.status])));
check("the repeated line was sorted once", tasks.filter((t) => t.title.startsWith("ヒバリ")).length === 1);
const note = (await p.locator(".start-overview-note").textContent()) ?? "";
check("the overview tells how the lines were sorted", note.includes("タスク 2件(今日 1件)・いつか 1件・登録済みと同じ 1件・書いて済んだ 1件"), note);
check("the draft is empty after sorting everything", await p.evaluate(() => localStorage.getItem("start:dump-draft") === null));

// 仕分ける物が無い日は、仕分ける手順を飛ばす
await p.goto(`${B}/start`);
await p.locator(".start-dump").waitFor({ timeout: 10_000 });
await p.getByRole("button", { name: "今は無いので次へ" }).click();
await p.locator(".start-overview").waitFor({ timeout: 10_000 });
check("with nothing written, sorting is skipped", (await current()).includes("全体を見渡す"), await current());
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
