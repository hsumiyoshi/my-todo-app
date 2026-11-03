import { chromium } from "playwright-core";
// #473: 繰り返しの選択肢に、曜日指定・第N◯曜日・間隔・毎年を足す。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const api = async (method, path, data) =>
  (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

// 予定日 2099-11-10 は第2火曜
const task = (await api("POST", "/api/tasks", { title: "RC473 繰り返しを選ぶ", status: "todo", assigneeType: "human", scheduledDate: "2099-11-10" })).task;
const saved = async () => {
  await p.waitForTimeout(1800);
  return (await api("GET", `/api/tasks/${task.id}`)).task.recur;
};
await p.goto(`${B}/tasks/${task.id}`);
await p.locator(".more-fields summary").click();
const picker = p.locator(".recur-picker");
const kind = picker.getByRole("combobox", { name: "繰り返し" });
await kind.waitFor({ timeout: 10_000 });

// 曜日を選ぶ: 初めは予定日の曜日(火)。金を足すと 火・金、火を外すと金だけ。最後の1つは外せない
await kind.selectOption("__dow");
const day = (name) => picker.getByRole("group", { name: "繰り返す曜日" }).getByRole("button", { name, exact: true });
check("choosing weekdays starts from the scheduled day's weekday", (await day("火").getAttribute("aria-pressed")) === "true");
await day("金").click();
check("adding Friday saves dow:25", (await saved()) === "dow:25");
await day("火").click();
await day("金").click();
check("the last weekday cannot be turned off", (await saved()) === "dow:5" && (await day("金").getAttribute("aria-pressed")) === "true");
await p.locator(".more-fields").screenshot({ path: `${SP}/rc473-days.png` });

// 第N◯曜日: 初めは予定日の第何週と曜日(第2火曜)。最終に変える
await kind.selectOption("__nth");
check("choosing the nth weekday starts from the scheduled day (2nd Tuesday)", (await saved()) === "nth:22");
await picker.getByRole("combobox", { name: "何番目" }).selectOption("L");
await picker.getByRole("combobox", { name: "曜日" }).selectOption("5");
check("the last Friday saves nth:L5", (await saved()) === "nth:L5");

// 間隔を決める: 10週ごと
await kind.selectOption("__every");
await picker.getByRole("spinbutton", { name: "間隔" }).fill("10");
await picker.getByRole("combobox", { name: "単位" }).selectOption("w");
check("an interval of 10 weeks saves 10w", (await saved()) === "10w");

// 毎年
await kind.selectOption("12m");
check("every year saves 12m", (await saved()) === "12m");
await p.screenshot({ path: `${SP}/rc473-editor.png` });

// 一覧の印は、曜日・第N◯曜日を名前で出す
// 人間が付けた繰り返しは AI の鍵では変えられないので、画面のログインで変える
const patched = await p.evaluate(
  async (id) => (await fetch(`/api/tasks/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ recur: "dow:135", scheduledDate: "" }) })).status,
  task.id
);
check("the human can set dow:135", patched === 200, String(patched));
const other = (await api("POST", "/api/tasks", { title: "RC473 第2火曜", status: "todo", assigneeType: "human", recur: "nth:22" })).task;
check("the API accepts the new patterns", other?.recur === "nth:22", JSON.stringify(other?.recur));
await p.goto(`${B}/todo`);
const chip = async (title) => ((await p.locator(".row", { hasText: title }).locator(".chip-recur").textContent({ timeout: 10_000 }).catch(() => "")) ?? "").trim();
check("the list chip names the weekdays", (await chip("RC473 繰り返しを選ぶ")) === "↻ 毎週 月・水・金", await chip("RC473 繰り返しを選ぶ"));
check("the list chip names the nth weekday", (await chip("RC473 第2火曜")) === "↻ 毎月 第2火曜", await chip("RC473 第2火曜"));
await p.screenshot({ path: `${SP}/rc473-list.png` });
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
