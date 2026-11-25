import { chromium } from "playwright-core";
// #448: 記録庫の週の集計。名札(今いる場所・地図)と副業の印を付け、週の表に出る数と、AI の読む口(MCP の lifelog_week)を確かめる。
// AI の口は、画面で止めると断る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const HOME = { lat: 35.6123, lon: 139.7123 };
const AWAY = { lat: 35.6213, lon: 139.7123 }; // 家から約1km 北
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));

await p.goto(`${B}/lifelog`);
await p.locator(".lifelog-settings > summary").first().click();
// 鍵は設定を開いた後に読み込んで入る。入る前に読むと空の鍵で送り、401 になっていた(#457 で見つけた揺れ)
const keyBox = p.getByLabel("記録庫の鍵");
for (let i = 0; i < 100 && !(await keyBox.inputValue()); i++) await p.waitForTimeout(100);
const url = await p.getByLabel("受け口の URL").inputValue();
const key = await keyBox.inputValue();
const send = (body) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Lifelog-Key": key }, body: JSON.stringify(body) });

// 今日・前の日は、ほかの E2E が使う。ずっと前の週(2025-01-06 の月曜から)に送る
const at = (day, hm) => `2025-01-${day}T${hm}:00+09:00`;
const loc = (day, hm, pt) => ({ type: "location", at: at(day, hm), ...pt });
const res = await send({
  events: [
    loc("05", "22:00", HOME), // 週の前の最後の点(家)
    loc("06", "08:00", AWAY),
    // 外で1時間いた所(#822)。種類はサーバーの中の地図で当てる
    loc("06", "08:30", AWAY),
    loc("06", "09:00", AWAY),
    loc("06", "18:00", { ...HOME, place: "秘密の場所名" }),
    { type: "web", at: at("06", "09:00"), url: "https://claude.ai/chat/secret", title: "秘密の題名" },
    { type: "web", at: at("06", "09:04"), url: "https://news.example.com/a", title: "ニュース" },
    { type: "web", at: at("06", "09:30"), url: "https://github.com/me/repo", title: "リポジトリ" },
    { type: "app", at: at("06", "09:35"), app: "Claude", action: "open" },
    { type: "app", at: at("06", "09:50"), app: "Claude", action: "close" },
    { type: "app", at: at("06", "12:00"), app: "LINE", action: "open" },
    { type: "app", at: at("07", "12:00"), app: "LINE", action: "open" },
    { type: "app", at: at("06", "13:00"), app: "Safari", action: "open" },
  ],
});
const health = [
  await send({ type: "health", date: "2025-01-06", steps: 8000, distance_km: 5.5, floors: 10 }),
  await send({ type: "health", date: "2025-01-07", steps: 6000, distance_km: 4.5, floors: 8 }),
];
// 副業の候補(28日分)に出るよう、今日の閲覧を1件送る
const now = new Date();
await send({ events: [{ type: "web", at: now.toISOString(), url: "https://github.com/today", title: "今日" }] });
check("the week's records are accepted", res.status === 200 && health.every((r) => r.status === 200), JSON.stringify({ key: key.length, url, status: [res.status, ...health.map((r) => r.status)] }));

// 週の集計に切り替え、集計の設定を開く
await p.getByRole("button", { name: "週の集計" }).click();
await p.locator(".lifelog-tally > summary").waitFor({ timeout: 10_000 });
await p.locator(".lifelog-tally > summary").click();
check("the AI read path starts on", await p.getByLabel(/AIに週の集計の数を見せる/).isChecked());

// 名札: 地図を押して「家」を付ける。地図は最後の位置の点(家)を真ん中に開くので、真ん中を押す
const pick = async (name, radius) => {
  await p.getByRole("button", { name: "地図で名札を付ける" }).click();
  const picker = p.getByRole("dialog", { name: "名札の場所を選ぶ" });
  await picker.locator(".leaflet-container").waitFor({ timeout: 15_000 });
  await picker.locator(".lifelog-big-map").click();
  await picker.locator(".lifelog-place-pick").waitFor({ timeout: 10_000 });
  if (name) await picker.getByLabel("名札の名前").fill(name);
  if (radius) await picker.getByLabel("名札の半径").selectOption(radius);
  await picker.getByRole("button", { name: "ここに付ける" }).click();
  return picker;
};
const picker = await pick();
await p.locator(".lifelog-places li", { hasText: "家" }).waitFor({ timeout: 10_000 });
// 名札が一覧に出てから、地図の画面が閉じるまでに一拍ある(保存 → 一覧の更新 → 閉じる の順)。閉じ切るのを待ってから確かめる。
// 待たないと、全部の組を流している時に1回落ちた(#576 の確認中。単独では8回とも通った)
await picker.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
check(
  "the home label is placed on the map, named 家 by default",
  (await p.locator(".lifelog-places li").first().textContent()).includes("家(半径 150m)") && (await picker.count()) === 0,
);

// 副業: 候補の github.com に印を付け、claude.ai とアプリ Claude は書いて足す
const sites = p.locator(".lifelog-marks", { hasText: "サイト" });
await sites.locator("label", { hasText: "github.com" }).locator("input").check();
await p.locator(".lifelog-marks label", { hasText: "github.com" }).locator("input:checked").waitFor({ timeout: 10_000 });
await sites.getByLabel("サイトを書いて足す").fill("https://claude.ai/chat");
await sites.getByRole("button", { name: "足す" }).click();
await sites.locator("label", { hasText: "claude.ai" }).waitFor({ timeout: 10_000 });
const apps = p.locator(".lifelog-marks", { hasText: "アプリ" });
await apps.getByLabel("アプリを書いて足す").fill("Claude");
await apps.getByRole("button", { name: "足す" }).click();
await apps.locator("label", { hasText: "Claude" }).locator("input:checked").waitFor({ timeout: 10_000 });
// 画面はすぐ変わる。保存が順に終わるのを待つ
await p.waitForFunction(async () => {
  const s = (await (await fetch("/api/lifelog/week/settings")).json()).settings;
  return s.sideJob.hosts.length === 2 && s.sideJob.apps.length === 1;
});
const saved = await p.evaluate(async () => (await (await fetch("/api/lifelog/week/settings")).json()).settings.sideJob);
check(
  "the side-job marks are saved, the typed site as its host name",
  JSON.stringify(saved) === JSON.stringify({ hosts: ["github.com", "claude.ai"], apps: ["Claude"] }) &&
    (await sites.locator("input:checked").count()) === 2,
  JSON.stringify(saved),
);

// 前の週を選ぶ
await p.getByLabel("見る週(その日を含む週)").fill("2025-01-08");
await p.locator(".lifelog-week-range", { hasText: "1/6" }).waitFor({ timeout: 10_000 });
const timeTable = p.getByRole("table", { name: "名札ごとの時間と副業の時間" });
await timeTable.waitFor({ timeout: 10_000 });
const heads = await timeTable.locator("thead th").allTextContents();
check(
  "the time table has a column per label, outside, unknown and side job",
  JSON.stringify(heads) === JSON.stringify(["日", "家", "外", "不明", "副業"]),
  JSON.stringify(heads),
);
const row = async (t, i) => (await t.locator("tbody tr").nth(i).locator("td").allTextContents()).join(" ");
check("Monday: home 14h, outside 10h, side job 24 min", (await row(timeTable, 0)) === "14:00 10:00 0:00 0:24", await row(timeTable, 0));
check(
  "Tuesday: home until 24h after the last point, then unknown",
  (await row(timeTable, 1)) === "18:00 0:00 6:00 0:00",
  await row(timeTable, 1),
);
const foot = async (t, i) => (await t.locator("tfoot tr").nth(i).locator("th, td").allTextContents()).join(" ");
check(
  "the week total and the daily average over 7 days",
  (await foot(timeTable, 0)) === "合計 32:00 10:00 126:00 0:24" && (await foot(timeTable, 1)) === "平均(7日) 4:34 1:26 18:00 0:03",
  `${await foot(timeTable, 0)} / ${await foot(timeTable, 1)}`,
);
const healthTable = p.getByRole("table", { name: "歩数・距離・階数" });
check(
  "the health table shows totals and the average over days with values",
  (await foot(healthTable, 0)) === "合計 14,000 10km 18" && (await foot(healthTable, 1)) === "平均(2日) 7,000 5km 9",
  `${await foot(healthTable, 0)} / ${await foot(healthTable, 1)}`,
);
const appTable = p.getByRole("table", { name: "アプリ別の開いた回数" });
const appRows = await appTable.locator("tbody tr").allTextContents();
check("apps are listed by how often they were opened", appRows.length === 3 && appRows[0].startsWith("LINE2"), JSON.stringify(appRows));
check("the counting method is written in one line", ((await p.locator(".lifelog-week-method").textContent()) ?? "").startsWith("数え方: "));
const stayTable = p.getByRole("table", { name: "外で長くいた所の、場所の種類ごとの時間" });
check("the human sees the same minutes per kind of place (#822)", (await foot(stayTable, 0)).replace(/^合計 /, "") === "1:00", await foot(stayTable, 0).catch(() => "no table"));
await p.screenshot({ path: `${SP}/wk448-week.png`, fullPage: true });

// AI の口: 集計の数だけ。緯度経度・URL・題名・場所名は返さない
const mcp = async (args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "X-Actor-Id": "claude-code:haruki",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lifelog_week", arguments: args } }),
  }).then((r) => r.text());
  return JSON.parse(
    text
      .split("\n")
      .find((l) => l.startsWith("data:"))
      .slice(5),
  ).result;
};
const ai = await mcp({ week: "2025-01-06" });
const raw = ai.content[0].text;
const w = ai.isError ? null : JSON.parse(raw);
check(
  "an AI reads the same numbers through MCP",
  w?.days?.[0]?.placeMin?.["家"] === 840 && w?.days?.[0]?.sideJobMin === 24 && w?.total?.steps === 14000 && w?.total?.appOpens?.LINE === 2,
  raw.slice(0, 300),
);
const leaked = ["35.6123", "139.7123", "35.6213", "claude.ai", "github", "news.example", "秘密"].filter((s) => raw.includes(s));
check("no coordinates, URLs, titles or place names reach the AI", leaked.length === 0, leaked.join(","));
// #822: 外で長くいた所の種類ごとの分。合計は1時間(8時〜9時)。種類の名前だけで、座標は返さない
const kinds = ["駅", "飲食", "店", "公園", "病院", "学校", "運動", "寺社", "観光", "宿", "公共", "その他", "地図の外"];
const stayMin = Object.entries(w?.days?.[0]?.stayKindMin ?? {});
check(
  "the AI gets minutes per kind of place for the long stay outside labels",
  stayMin.reduce((s, [, v]) => s + v, 0) === 60 && stayMin.every(([k]) => kinds.includes(k)) && /OpenStreetMap/.test(w?.stayKindMethod ?? ""),
  JSON.stringify({ stayMin, method: w?.stayKindMethod?.slice(0, 40) }),
);
const aiDay = await fetch(`${B}/api/lifelog/week?start=2025-01-06`, {
  headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:haruki" },
});
check("the screen's week route still refuses AI keys", aiDay.status === 403, String(aiDay.status));

// 2つ目の名札: 名前と半径を選ぶ。付けた名札は地図に円で出る
await p.getByRole("button", { name: "地図で名札を付ける" }).click();
check(
  "labels already placed are drawn on the map",
  (await p.getByRole("dialog", { name: "名札の場所を選ぶ" }).locator(".lifelog-place-circle").count()) === 1,
);
await p.getByRole("dialog", { name: "名札の場所を選ぶ" }).getByRole("button", { name: "閉じる" }).click();
await pick("会社", "300");
await p.locator(".lifelog-places li", { hasText: "会社(半径 300m)" }).waitFor({ timeout: 10_000 });
check("a second label is added with its own name and radius", (await p.locator(".lifelog-places li").count()) === 2);
await p.locator(".lifelog-week-table thead th", { hasText: "会社" }).waitFor({ timeout: 10_000 });
check("the new label becomes a column", (await timeTable.locator("thead th").allTextContents()).includes("会社"));
p.once("dialog", (d) => void d.accept());
await p.getByRole("button", { name: "名札「会社」を外す" }).click();
await p.locator(".lifelog-places li", { hasText: "会社" }).waitFor({ state: "detached", timeout: 10_000 });
check("a label can be removed", (await p.locator(".lifelog-places li").count()) === 1);

// 人間が AI の口を止める
await p.getByLabel(/AIに週の集計の数を見せる/).uncheck();
await p.waitForFunction(async () => (await (await fetch("/api/lifelog/week/settings")).json()).settings.aiRead === false);
const stopped = await mcp({});
check(
  "an AI is refused once the human turns it off",
  stopped.isError === true && stopped.content[0].text.includes("止めています"),
  stopped.content[0].text,
);

check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
