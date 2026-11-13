import { chromium } from "playwright-core";
// #497: 記録庫の睡眠の目安・気分・天気。気分は1日の画面の顔を押して残し、週の表に睡眠と気分が出る。
// AI の読む口(lifelog_week)には睡眠を渡し、気分は渡さない。天気は E2E では聞かない(LIFELOG_WEATHER=off)。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
// 流す時刻で結果が変わらないよう、ブラウザの時計を今日の正午(日本時間)から始める(lf406 と同じ)。
// 本当の時刻のままだと、気分を押してから読み直すまでの間に0時をまたいだ時、次の日の画面が開き、押した気分が出ない
const NOW = new Date(`${new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" })}T12:00:00+09:00`);
await ctx.clock.install({ time: NOW });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

await p.goto(`${B}/lifelog`);
await p.locator(".lifelog-settings > summary").first().click();
const keyBox = p.getByLabel("記録庫の鍵");
for (let i = 0; i < 100 && !(await keyBox.inputValue()); i++) await p.waitForTimeout(100);
const url = await p.getByLabel("受け口の URL").inputValue();
const key = await keyBox.inputValue();
const send = (body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Lifelog-Key": key }, body: JSON.stringify(body) });

// ずっと前の週(2025-02-03 の月曜から)に送る。日曜の夜に閲覧し、月曜の朝にアプリを開いた
const res = await send({
  events: [
    { type: "web", at: "2025-02-02T23:40:00+09:00", url: "https://example.com/night", title: "夜" },
    { type: "app", at: "2025-02-03T06:10:00+09:00", app: "仮のアプリ", action: "open" },
    { type: "app", at: "2025-02-03T21:00:00+09:00", app: "仮のアプリ", action: "close" },
    { type: "mood", at: "2025-02-03T21:05:00+09:00", score: "4" },
  ],
});
check("records with a mood are accepted", res.status === 200, String(res.status));

// 今日の気分を押す
const mood = p.getByRole("group", { name: "この日の気分" });
await mood.waitFor();
check("five mood buttons are shown for today", (await mood.getByRole("button").count()) === 5);
check("an unpressed day says it is left out of the comparison", ((await mood.textContent()) ?? "").includes("比べる対象から外します"));
await mood.getByRole("button", { name: "気分 5 とても良い" }).click();
await p.waitForFunction(() => document.querySelector('[aria-label="気分 5 とても良い"]')?.getAttribute("aria-pressed") === "true");
await p.reload();
await mood.waitFor();
check("the pressed mood comes back after reload", (await mood.getByRole("button", { name: "気分 5 とても良い" }).getAttribute("aria-pressed")) === "true");
await mood.getByRole("button", { name: "気分 5 とても良い" }).click();
await p.waitForFunction(() => document.querySelector('[aria-label="気分 5 とても良い"]')?.getAttribute("aria-pressed") === "false");
const today = NOW.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const after = await p.evaluate(async (d) => (await fetch(`/api/lifelog?day=${d}`)).json(), today);
check("pressing the same face again clears the mood", after.mood === null, JSON.stringify(after.mood));

// 前の日の気分(ショートカットで送った分)と、一覧に混ざらないこと
await p.getByLabel("見る日").fill("2025-02-03");
await p.getByRole("heading", { name: /2\/3/ }).waitFor();
const shown = await p
  .waitForFunction(() => document.querySelector('[aria-label="気分 4 良い"]')?.getAttribute("aria-pressed") === "true", null, { timeout: 5000 })
  .then(() => true)
  .catch(() => false);
check("a mood sent by the shortcut shows on its day", shown);
check("the mood is not listed among the day's records", (await p.locator(".lifelog-list").textContent())?.includes("気分") === false);

// 週の表
await p.getByRole("button", { name: "週の集計" }).click();
await p.getByLabel("見る週(その日を含む週)").fill("2025-02-05");
await p.locator(".lifelog-week-range", { hasText: "2/3" }).waitFor({ timeout: 10_000 });
const table = p.getByRole("table", { name: "睡眠・気分・天気" });
await table.waitFor();
const mon = (await table.locator("tbody tr").nth(0).locator("td").allTextContents()).join(" | ");
check("Monday shows the sleep from Sunday night and the mood", mon.startsWith("6:30 | 23:40〜06:10 | 🙂 4 | —"), mon);
const tue = (await table.locator("tbody tr").nth(1).locator("td").allTextContents()).join(" | ");
check("a day without records shows dashes", tue.startsWith("— |  | — | —"), tue);
const foot = (await table.locator("tfoot td").allTextContents()).join(" | ");
check("the averages count only days with values", foot.startsWith("6:30(1日) |  | 4(1日)"), foot);
await p.locator(".lifelog-tally > summary").click();
const toggle = p.getByLabel(/その日の天気を残す/);
check("the weather toggle starts on", await toggle.isChecked());
await toggle.uncheck();
await p.waitForTimeout(500);
const saved = await p.evaluate(async () => (await fetch("/api/lifelog/week/settings")).json());
check("turning the weather off is saved", saved.settings?.weather === false, JSON.stringify(saved.settings?.weather));
await p.screenshot({ path: `${SP}/lf497-week.png`, fullPage: true });

// AI の読む口: 睡眠は渡し、気分は渡さない
const text = await fetch(`${B}/api/mcp`, {
  method: "POST",
  headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:haruki", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lifelog_week", arguments: { week: "2025-02-03" } } }),
}).then((r) => r.text());
const raw = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.content[0].text;
const w = JSON.parse(raw);
check("the AI reads the sleep estimate", w.days?.[0]?.sleep?.min === 390, raw.slice(0, 200));
check("the AI does not get the mood", !raw.includes("mood"), raw.slice(0, 200));
const aiMood = await fetch(`${B}/api/lifelog/mood`, {
  method: "PUT",
  headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:haruki", "Content-Type": "application/json" },
  body: JSON.stringify({ day: today, score: 3 }),
});
check("AI keys cannot press a mood", aiMood.status === 403, String(aiMood.status));
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
