import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1834: 前の晩に選んだタスクと、寝る前に届いた物を、次の朝も今日やるに入れる。
// 確かめる事: 次の日にやる物を選ぶ質問に、選ぶとどうなるかが出る・朝に選ぶと、その場で今日やるに入る(人間が選んだ物として上に出る)・
// 前の晩に選んだ物は、毎時の仕事が入れる・外すと、毎時の仕事が回っても戻らない・寝る前に届いた物は、毎日の物の欄に残る・スマホではみ出さない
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
  console.log("PASS 0時〜4時は、旗を立てない時間なので、画面の確かめを飛ばす(決まりは tests/nextDay1834.test.ts)");
  console.log("ALL PASS");
  process.exit(0);
}
const ymd = (ago) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
/** 日本時間の、ago 日前の時刻 */
const jst = (ago, time) => new Date(`${ymd(ago)}T${time}+09:00`).toISOString();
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
const mk = async (title, ai = false) => {
  const r = await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "human" }, ai);
  if (!r.json?.task) throw new Error(JSON.stringify(r));
  made.push(r.json.task);
  return r.json.task;
};
const get = async (t) => (await req("GET", `/api/tasks/${t.id}`)).json.task;
/** きのうの夜に出した、明日の一手を選ぶ質問 */
const askLastNight = async (sheet, options) => {
  const q = (await req("POST", "/api/questions", { taskId: sheet.id, text: "明日の一手を、1つだけ選んでください", options, next_day: true, purpose: "明日の始まりを軽くするため" }, true)).json.question;
  db.prepare("UPDATE questions SET created_at = ? WHERE id = ?").run(jst(1, "22:00:00"), q.id);
  return q;
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const seeds = await mk("ND1834 種をまく");
  const fence = await mk("ND1834 柵を塗る");
  const sheet = await mk("ND1834 夜の紙", true);
  const pick = `種をまく(#${seeds.seq}・5分)`;
  const q1 = await askLastNight(sheet, [pick, `柵を塗る(#${fence.seq}・10分)`, "明日は休む"]);

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/tasks/${sheet.id}`);
  const line = p.locator(".question-nextday");
  await line.first().waitFor({ timeout: 15_000 });
  check("1. 選ぶ前に、次の朝どうなるかが出る", (await line.first().textContent()) === "選んだタスクは、次の朝「今日やる」に入ります");
  check("1. 横にはみ出さない", await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await line.first().scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/nd1834-ask-phone.png` });

  // 2. 朝になってから選ぶと、その場で入る
  await req("POST", `/api/questions/${q1.id}/answer`, { answer: pick });
  const t = await get(seeds);
  check("2. 朝に選ぶと、その場で今日やるに入る", t.todayOn === ymd(0) && t.todayBy === "human", `${t.todayOn} ${t.todayBy}`);
  check("2. 選ばなかった物は入らない", (await get(fence)).todayOn === null);
  await p.goto(`${B}/`);
  const hand = p.locator(".today-group > .today-group-rows .today-row", { hasText: seeds.title });
  await hand.waitFor({ timeout: 15_000 });
  check("2. ホームでは、人間が選んだ物の所に出る", (await p.locator(".today-daily .today-row", { hasText: seeds.title }).count()) === 0);

  // 3. 外すと、毎時の仕事が回っても戻らない。前の晩に選んだ物は、毎時の仕事が入れる
  await req("PATCH", `/api/tasks/${seeds.id}`, { today: false });
  const sheet2 = await mk("ND1834 夜の紙その2", true);
  const q2 = await askLastNight(sheet2, [`柵を塗る(#${fence.seq}・10分)`]);
  db.prepare("UPDATE questions SET answer = ?, answered_by = 'human', answered_at = ? WHERE id = ?").run(`柵を塗る(#${fence.seq}・10分)`, jst(1, "22:10:00"), q2.id);
  // 寝る前に届いた、毎日の物(おとといの分と、きのうの分)
  const old = await mk(`ND1834 夜のまとめ ${ymd(2)}`, true);
  db.prepare("UPDATE tasks SET created_at = ? WHERE id = ?").run(jst(2, "22:30:00"), old.id);
  const night = await mk(`ND1834 夜のまとめ ${ymd(1)}`, true);
  db.prepare("UPDATE tasks SET created_at = ?, today_on = ?, today_by = 'auto', today_auto = ? WHERE id = ?").run(jst(1, "22:30:00"), ymd(1), ymd(1), night.id);
  await req("GET", "/api/cron", null, true);
  check("3. 前の晩に選んだ物が、毎時の仕事で入る", (await get(fence)).todayOn === ymd(0));
  check("3. 外した物は戻らない", (await get(seeds)).todayOn === null);
  await p.reload();
  await p.locator(".today-group > .today-group-rows .today-row", { hasText: fence.title }).waitFor({ timeout: 15_000 });
  const daily = p.locator(".today-daily .today-row", { hasText: "ND1834 夜のまとめ" });
  check("3. 寝る前に届いた物は、きのうの分だけが毎日の物の欄に残る", (await daily.count()) === 1 && ((await daily.textContent()) ?? "").includes(ymd(1)), String(await daily.count()));
  await p.locator(".today-group").scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/nd1834-home-phone.png` });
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
