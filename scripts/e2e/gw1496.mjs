import { chromium } from "playwright-core";
// #1496: 「今週の目標を選ぶ」の「決めた」をデータベースに残す(A)。人間は「今週の目標が、スマホとWebで同期していないように見える」と書いた。
// 前は「決めた」が押した端末にだけ残り、押していない端末では選ぶ欄が出続けた。
// 確かめる事: PC で「決めた」を押すと、押していないスマホでも太い枠の「今週の目標」になる・前に端末にだけ残した印は、開いた時にサーバーへ送る・
// 「あとで」はその日だけ。どちらも、ブラウザの時計を日中に止めて見る(夜は選ぶ欄を出さないため)。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
// 日中(正午)に止める。夜(22時〜翌4時)は、日曜でなければ選ぶ欄を出さない
const NOON = new Date(`${day}T12:00:00+09:00`);
const open = async (viewport, phone) => {
  const ctx = await browser.newContext({ viewport, timezoneId: "Asia/Tokyo", ...(phone ? { isMobile: true, hasTouch: true } : {}) });
  // #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
  await ctx.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
  await ctx.clock.setFixedTime(NOON);
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  return ctx;
};
const pc = await open({ width: 1280, height: 900 }, false);
const cookie = (await pc.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const api = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const strong = (pg) => pg.locator(".goals-card.strong .goals-title");
const picker = (pg) => pg.locator("section.three-week");
const goals = [];
try {
  const three = (await api("GET", `/api/three?date=${day}&evening=0`)).json;
  const theme = ((await api("GET", "/api/today")).json.themes ?? [])[0]?.id;
  await api("PUT", "/api/three/goals", { kind: "week", period: three.weekStart, category: theme, text: "GW1496 提案を出し切る" });
  goals.push({ period: three.weekStart, category: theme });
  check("0. 押す前は、選ぶ欄を出す(サーバー)", !!(await api("GET", `/api/three?date=${day}&evening=0`)).json.weekPrompt);

  // 1. PC で「決めた」を押す
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`PC: ${String(e)}`));
  await p.goto(`${B}/`);
  await picker(p).waitFor({ timeout: 15_000 });
  await picker(p).getByRole("button", { name: "決めた" }).click();
  await strong(p).waitFor({ timeout: 10_000 });
  check("1. PC: 押すと、太い枠の「今週の目標」", (await picker(p).count()) === 0);
  const after = (await api("GET", `/api/three?date=${day}&evening=0`)).json;
  check("1. サーバーも、選ぶ欄を出さなくなる", after.weekPrompt === null);

  // 2. 押していないスマホ(別の端末)でも、太い枠の「今週の目標」
  const ph = await open({ width: 390, height: 844 }, true);
  const m = await ph.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/`);
  await strong(m).waitFor({ timeout: 15_000 });
  check("2. スマホ: 押していなくても、太い枠の「今週の目標」と同じ目標", (await picker(m).count()) === 0 && ((await m.locator(".goals-card.strong").textContent()) ?? "").includes("GW1496 提案を出し切る"));
  check("2. スマホは横に動かない", await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await m.locator(".goals-card").first().screenshot({ path: `${SP}/gw1496-phone.png` });
  await ph.close();

  // 3. 前に端末にだけ残した印(#1496 より前): 開くとサーバーへ送り、ほかの端末でも閉じる
  const nextSun = new Date(new Date(`${three.weekStart}T00:00:00Z`).getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
  const old = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await old.clock.setFixedTime(new Date(`${nextSun}T12:00:00+09:00`));
  await old.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  await old.addInitScript((w) => localStorage.setItem(`todo:three:week:${w}`, "done"), nextSun);
  check("3. 次の週は、まだサーバーが選ぶ欄を出す", !!(await api("GET", `/api/three?date=${nextSun}&evening=0`)).json.weekPrompt);
  const o = await old.newPage();
  o.on("pageerror", (e) => errors.push(`old: ${String(e)}`));
  await o.goto(`${B}/`);
  await o.locator(".goals-card").first().waitFor({ timeout: 15_000 }).catch(() => {});
  let synced = false;
  for (let i = 0; i < 20 && !synced; i++) {
    synced = (await api("GET", `/api/three?date=${nextSun}&evening=0`)).json.weekPrompt === null;
    if (!synced) await new Promise((ok) => setTimeout(ok, 300));
  }
  check("3. 端末にだけ残した「決めた」を、開いた時にサーバーへ送る", synced);
  await old.close();

  // 4. 「あとで」はその日だけ(口で確かめる)
  const tue = new Date(new Date(`${nextSun}T00:00:00Z`).getTime() + 9 * 86_400_000).toISOString().slice(0, 10);
  await api("POST", "/api/three/prompt", { scope: "today", date: tue });
  const nextDay = new Date(new Date(`${tue}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
  check(
    "4. 「あとで」はその日だけ閉じる",
    (await api("GET", `/api/three?date=${tue}&evening=0`)).json.weekPrompt === null && !!(await api("GET", `/api/three?date=${nextDay}&evening=0`)).json.weekPrompt
  );
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  for (const g of goals) await api("PUT", "/api/three/goals", { kind: "week", period: g.period, category: g.category, text: "" });
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
