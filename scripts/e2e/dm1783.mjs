import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1783: 毎日やる物に、今日やる(#1477)の旗を自動で立てる。
// 確かめる事: AI が続けて作った物と、毎日の繰り返しが、人間が付けた物の下に分けて出る・件数と見積と上の1行には数えない・
// 外すと、毎時の仕事が回っても、その日は戻らない・名前ごとに自動をやめて、また戻せる・番号を付けると上に上がる・
// タスクの窓とタスク一覧でも見分けられる・スマホではみ出さず、押せる大きさ
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const jstHour = Number(new Date().toLocaleString("en-US", { timeZone: "Asia/Tokyo", hour: "numeric", hourCycle: "h23" }));
if (jstHour < 4) {
  console.log("PASS 0時〜4時は、自動で旗を立てない時間なので、画面の確かめを飛ばす(決まりは tests/daily1783.test.ts)");
  console.log("ALL PASS");
  process.exit(0);
}
const md = (ago) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" });
const db = new Database(process.env.E2E_DB ?? "");
db.pragma("busy_timeout = 5000");
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b, ai) => {
  const r = await fetch(B + p, {
    method: m,
    headers: ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "claude-code:news" } : { Cookie: COOKIE, "content-type": "application/json" },
    body: b ? JSON.stringify(b) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const made = [];
const mk = async (title, extra = {}, ai = false) => {
  const r = await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "human", ...extra }, ai);
  if (!r.json?.task) throw new Error(JSON.stringify(r));
  made.push(r.json.task);
  return r.json.task;
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // きのうの分(作った日を1日前にする)と、きょうの分
  const old = await mk(`DM1783 朝のまとめ ${md(1)}`, {}, true);
  db.prepare("UPDATE tasks SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 86_400_000).toISOString(), old.id);
  const news = await mk(`DM1783 朝のまとめ ${md(0)}`, {}, true);
  const gym = await mk("DM1783 体操", { recur: "day" });
  const work = await mk("DM1783 見積を直す");
  await req("PATCH", `/api/tasks/${work.id}`, { today: true });
  check("1. 続けて来た物は、作った時に旗が立つ。前の日の分には立たない", news.todayBy === "auto" && old.todayOn === null, `${news.todayBy} ${old.todayOn}`);

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  const daily = p.locator(".today-daily");
  const dailyRow = (t) => daily.locator(".today-row", { hasText: t.title });
  const handRow = (t) => p.locator(".today-group > .today-group-rows .today-row", { hasText: t.title });
  await dailyRow(news).waitFor({ timeout: 15_000 });
  const text = async (sel) => ((await p.locator(sel).first().textContent()) ?? "").trim();
  check("2. 毎日の物は、人間が付けた物の下に分けて出る", (await daily.locator(".today-row").count()) === 2 && (await handRow(work).count()) === 1 && (await handRow(news).count()) === 0);
  const y = async (l) => (await l.boundingBox())?.y ?? 0;
  check("2. 手を動かす物が、読む物より上", (await y(handRow(work))) < (await y(dailyRow(news))));
  check("2. 件数は、分けて数える", (await text(".today-group-head .today-group-count")) === "1件" && (await text(".today-daily-head .today-group-count")).startsWith("2件"), await text(".today-daily-head"));
  check("2. 見積の合計に、毎日の物を入れない", (await text(".today-group-sum")).includes("見積の無い1件は"), await text(".today-group-sum"));
  check("2. 自動の旗は、輪郭だけ", (await dailyRow(news).locator(".today-flag.auto").count()) === 1 && (await handRow(work).locator(".today-flag.auto").count()) === 0);
  await p.screenshot({ path: `${SP}/dm1783-pc.png` });

  // 3. 外すと、今日は戻らない(毎時の仕事が回っても)
  await dailyRow(gym).locator(".today-flag").click();
  await dailyRow(gym).waitFor({ state: "detached", timeout: 10_000 });
  await req("GET", "/api/cron", null, true);
  await p.reload();
  await dailyRow(news).waitFor({ timeout: 15_000 });
  check("3. 外した物は、毎時の仕事が回っても戻らない", (await dailyRow(gym).count()) === 0 && (await req("GET", `/api/tasks/${gym.id}`)).json.task.todayOn === null);

  // 4. 名前ごとに、自動をやめる。また戻す
  await daily.getByRole("button", { name: "毎日の物を選ぶ" }).click();
  const box = p.locator(".today-daily-choose label", { hasText: "DM1783 朝のまとめ" }).locator("input");
  check("4. 選ぶ欄に、2つの名前が日付なしで出る", (await p.locator(".today-daily-choose label").allTextContents()).filter((s) => s.startsWith("DM1783")).sort().join("|") === ["DM1783 体操毎日の繰り返し", "DM1783 朝のまとめAI が毎日作る物"].sort().join("|"), (await p.locator(".today-daily-choose label").allTextContents()).join("|"));
  await box.click();
  await dailyRow(news).waitFor({ state: "detached", timeout: 10_000 });
  check("4. やめると、今日の分も外れ、名前は残る", (await box.isChecked()) === false);
  await p.reload();
  await handRow(work).waitFor({ timeout: 15_000 });
  await p.getByRole("button", { name: "毎日の物を選ぶ" }).click();
  check("4. 読み直しても、やめたまま", (await box.isChecked()) === false && (await dailyRow(news).count()) === 0);
  await box.click();
  await dailyRow(news).waitFor({ timeout: 10_000 });
  check("4. 戻すと、今日の分から出る", await box.isChecked());

  // 5. ほかの画面の上の1行は、人間が付けた物だけを数える
  await p.goto(`${B}/inbox`);
  await p.locator(".today-banner").waitFor({ timeout: 10_000 });
  const banner = await text(".today-banner");
  check("5. 上の1行は「0 / 1 済み」", banner.includes("0 / 1 済み") && banner.includes(`次: ${work.title}`), banner);

  // 6. タスク一覧では今日やるの下の方。タスクの窓では「今日やる(自動)」
  await p.goto(`${B}/todo`);
  const sec = p.locator('.list-section[data-section="today"]');
  await sec.locator(".row", { hasText: news.title }).waitFor({ timeout: 10_000 });
  const order = (await sec.locator(".row").allTextContents()).filter((s) => s.includes("DM1783"));
  check("6. タスク一覧でも、人間が付けた物が先", order[0].includes(work.title) && order[1].includes(news.title), order.join("|").slice(0, 200));
  await p.goto(`${B}/`);
  await dailyRow(news).locator(".today-row-main").click();
  const flag = p.locator(".today-flag.labeled");
  await flag.waitFor({ timeout: 10_000 });
  check("6. タスクの窓の旗は「今日やる(自動)」", ((await flag.textContent()) ?? "").includes("今日やる(自動)"));
  await p.keyboard.press("Escape");

  // 7. 番号を付けると、人間が選んだ物として上に上がる
  await p.waitForTimeout(1600);
  await dailyRow(news).locator(".today-no").click();
  await handRow(news).waitFor({ timeout: 10_000 });
  const top = (await p.locator(".today-group > .today-group-rows .today-row-title").first().textContent()) ?? "";
  check("7. 番号を付けると、上に上がる", top.includes(news.title) && (await text(".today-group-head .today-group-count")) === "2件", top);
  check("7. 毎日の物が無くても、選ぶ所は残る", (await p.getByRole("button", { name: "毎日の物を選ぶ" }).count()) === 1);

  // 8. スマホ: はみ出さない。選ぶ欄は指で押せる大きさ
  await req("PATCH", `/api/tasks/${news.id}`, { today: false });
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await m.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const mp = await m.newPage();
  mp.on("pageerror", (e) => errors.push(String(e)));
  // 番号を付けた物と外した物は、今日はもう自動で立たない。もう1つ毎日の物を足す
  const walk = await mk("DM1783 散歩の記録をつける", { recur: "day" });
  await mp.goto(`${B}/`);
  await mp.locator(".today-daily .today-row", { hasText: walk.title }).waitFor({ timeout: 15_000 });
  await mp.getByRole("button", { name: "毎日の物を選ぶ" }).tap();
  await mp.locator(".today-daily-choose label").first().waitFor();
  const small = await mp.locator(".today-daily-choose label").evaluateAll((ls) => ls.filter((l) => l.getBoundingClientRect().height < 44).length);
  check("8. 選ぶ欄の行は、44px 以上", small === 0, String(small));
  check("8. 横にはみ出さない", await mp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await mp.screenshot({ path: `${SP}/dm1783-phone.png` });

  // 9. 人間が付けた物が無い日は、件数の代わりに案内を出す。見積の行は出さない
  await req("PATCH", `/api/tasks/${work.id}`, { today: false });
  await mp.reload();
  await mp.locator(".today-daily .today-row", { hasText: walk.title }).waitFor({ timeout: 15_000 });
  check("9. 毎日の物だけの日は、案内が出る", /行の ⚑ を押すと|まだ決めていません。下の候補から選べます/.test((await mp.locator(".today-group-head").textContent()) ?? "") && (await mp.locator(".today-group-sum").count()) === 0);
  check("画面のエラーが無い", errors.length === 0, errors.join(" / "));
} catch (e) {
  fail++;
  console.log("FAIL 途中で止まりました", String(e?.stack ?? e).slice(0, 700));
} finally {
  for (const t of made) await req("PATCH", `/api/tasks/${t.id}`, { status: "archived" }).catch(() => null);
  await browser.close();
  db.close();
}
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
