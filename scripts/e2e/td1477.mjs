import { chromium } from "playwright-core";
// #1477: 今日やる。今日の3つと夜の締めをやめ、一覧で旗(⚑)を付ける形にした。
// 旗を付けた物はホームの一番上の「今日やる」に上がり、丸を押した順に 1, 2, 3… が付く。番号を外すと後ろが詰まる。
// 番号の順と時間枠の順が食い違う行に印。見積の合計と空き。タスクの窓・タスク一覧・ほかの画面の上の1行・右の列の番号。
// 目標のカードは残る。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

// 今日やるの日は朝4時で区切る。サーバーとブラウザは同じ時計(本物の時刻)で動かす
const now = new Date();
const jstHour = Number(now.toLocaleString("en-US", { timeZone: "Asia/Tokyo", hour: "numeric", hour12: false })) % 24;
const day = new Date(now.getTime() - (jstHour < 4 ? 86_400_000 : 0)).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const made = [];
const mk = async (title, extra = {}) => {
  const t = (await human("POST", "/api/tasks", { title, status: "todo", ...extra })).json.task;
  made.push(t);
  return t;
};
try {
  const A = await mk("TD1477 提案を直す", { estimateMin: 90, scheduledDate: day, timeBlockStart: `${day}T13:00:00`, timeBlockEnd: `${day}T14:30:00` });
  const Bt = await mk("TD1477 見積の比較表", { estimateMin: 45, scheduledDate: day, timeBlockStart: `${day}T10:30:00`, timeBlockEnd: `${day}T11:15:00` });
  const C = await mk("TD1477 振り返りを書く");
  // 目標のカードは残る(今年の目標を1つ置く。今週の目標は計画の節目から出す。#1776)
  const three = (await human("GET", `/api/three?date=${day}`)).json;
  const theme = three?.themes?.[0]?.id ?? null;
  if (theme) await human("PUT", "/api/three/goals", { kind: "year", period: day.slice(0, 4), category: theme, text: "TD1477 提案を出し切る" });

  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  const group = p.locator(".today-group");
  await group.first().waitFor({ timeout: 15_000 });
  // 0. 今日の3つのカードは無い。目標は残る
  check("0. 今日の3つのカード・これでいくは無い", (await p.locator(".today-three .three-list, .three-row").count()) === 0 && (await p.getByRole("button", { name: "これでいく" }).count()) === 0);
  // 目標は、今日やるとは別に読む。届くまで待つ
  if (theme) check("0. 目標のカードは残る", await p.locator(".goals-card", { hasText: "TD1477 提案を出し切る" }).waitFor({ timeout: 10_000 }).then(() => true, () => false));
  check("0. 旗の無い日は、今日やるに一言の案内", /行の ⚑ を押すと|まだ決めていません。下の候補から選べます/.test((await group.textContent()) ?? "")); // 候補(#1781)がある時は、候補から選べると書く

  // 1. 一覧の行の旗を押すと、一番上の「今日やる」に上がる。下の欄からは消える
  const rowOf = (title) => p.locator(".horizon-group .row", { hasText: title });
  for (const t of [A, Bt, C]) {
    await rowOf(t.title).locator(".today-flag").click();
    await p.locator(".today-row", { hasText: t.title }).waitFor({ timeout: 10_000 });
  }
  // 題名の頭のタスクの番号(#37 など)は外して比べる
  const titles = async () => (await p.locator(".today-row .today-row-title").allTextContents()).map((s) => s.trim().replace(/^#\d+\s*/, ""));
  check("1. 旗を付けた順に、今日やるに上がる", JSON.stringify(await titles()) === JSON.stringify([A.title, Bt.title, C.title]), JSON.stringify(await titles()));
  // 上の「今日やる」と下の欄は、別々に読み直す。下の欄が追いつくまで待つ
  const left = p.locator(".horizon-group .row", { hasText: /TD1477 (提案を直す|振り返りを書く)/ });
  check("1. 下の欄からは消える", await left.first().waitFor({ state: "detached", timeout: 10_000 }).then(() => true, () => false));

  // 2. 丸を押した順に 1, 2。番号の順と時間枠の順が食い違う行に印
  const no = (title) => p.locator(".today-row", { hasText: title }).locator(".today-no");
  await no(A.title).click();
  await p.waitForFunction((t) => [...document.querySelectorAll(".today-row")].some((r) => r.textContent.includes(t) && r.querySelector(".today-no.set")?.textContent === "1"), A.title);
  await no(Bt.title).click();
  await p.waitForFunction((t) => [...document.querySelectorAll(".today-row")].some((r) => r.textContent.includes(t) && r.querySelector(".today-no.set")?.textContent === "2"), Bt.title);
  const mism = p.locator(".today-row", { hasText: Bt.title }).locator(".today-mismatch");
  check("2. 1番(13:00)より早い時刻の2番(10:30)に「時間の順と違う」", (await mism.count()) === 1 && (await p.locator(".today-mismatch").count()) === 1);
  check("2. 見積の合計と、見積の無い物の数え方", ((await p.locator(".today-group-sum").textContent()) ?? "").includes("見積の無い1件は、1時間で数えた"));
  // 右の列のタイムラインに、番号が出る
  const railNos = await p.waitForFunction(() => document.querySelectorAll(".rail-today-no").length >= 2, null, { timeout: 10_000 }).then(() => true, () => false);
  check("2. 右の列の時間枠に、今日やるの番号", railNos, String(await p.locator(".rail-today-no").count()));
  await p.screenshot({ path: `${SP}/td1477-home.png`, fullPage: false });
  // 日のタイムラインの画面(左のメニューの「タイムライン」)の時間枠にも、番号の丸が出る。
  // 人間は「タイムラインにも順番印が出るようにして」と書いた
  const tl = await ctx.newPage();
  tl.on("pageerror", (e) => errors.push(String(e)));
  await tl.goto(`${B}/timeline`);
  const tlNos = await tl.waitForFunction(() => document.querySelectorAll(".time-block .rail-today-no").length >= 2, null, { timeout: 15_000 }).then(() => true, () => false);
  const tlNo = async (title) => ((await tl.locator(".time-block", { hasText: title }).locator(".rail-today-no").textContent().catch(() => null)) ?? "").trim();
  check("2. 日のタイムラインの時間枠にも、今日やるの番号", tlNos && (await tlNo(A.title)) === "1" && (await tlNo(Bt.title)) === "2", `${await tlNo(A.title)} ${await tlNo(Bt.title)}`);
  await tl.screenshot({ path: `${SP}/td1477-timeline.png` });
  await tl.close();
  // 時間枠の無い今日やるの物は、日のタイムラインの「未スケジュール」の列(PC)と「置く物を選ぶ」(スマホ)にも番号の丸を出す。
  // 人間は「置くものを選ぶとかにもでてる？」と書いた(差し戻し)
  const D = await mk("TD1477 置く物の番号");
  await human("PATCH", `/api/tasks/${D.id}`, { today: true });
  await human("PATCH", `/api/tasks/${D.id}`, { todayNo: "toggle" });
  const pc = await ctx.newPage();
  pc.on("pageerror", (e) => errors.push(String(e)));
  await pc.goto(`${B}/timeline`);
  const card = pc.locator(".unscheduled-tray .tray-card", { hasText: D.title });
  await card.waitFor({ timeout: 15_000 });
  check("2b. 未スケジュールの列の行にも、今日やるの番号", ((await card.locator(".rail-today-no").textContent().catch(() => null)) ?? "").trim() === "3");
  check("2b. 番号の無い物には丸を出さない", (await pc.locator(".unscheduled-tray .tray-card", { hasText: C.title }).locator(".rail-today-no").count()) === 0);
  await pc.close();
  const ps = await ctx.newPage();
  ps.on("pageerror", (e) => errors.push(String(e)));
  await ps.setViewportSize({ width: 390, height: 844 });
  await ps.goto(`${B}/timeline`);
  await ps.getByRole("button", { name: /置く物を選ぶ/ }).click();
  const sheetRow = ps.locator(".tray-sheet-row", { hasText: D.title });
  await sheetRow.waitFor({ timeout: 15_000 });
  check("2b. スマホの「置く物を選ぶ」の行にも、今日やるの番号", ((await sheetRow.locator(".rail-today-no").textContent().catch(() => null)) ?? "").trim() === "3");
  await ps.screenshot({ path: `${SP}/td1477-tray-sheet.png` });
  await ps.close();
  // 後の確かめ(済みの数・並び)に入れないよう、旗を外す
  await human("PATCH", `/api/tasks/${D.id}`, { today: false });

  // 3. 1番を外すと、2番が1番に詰まる。外した物は番号の無い物の先頭(旗を付けた順)。印も消える
  await no(A.title).click();
  await p.waitForFunction((t) => [...document.querySelectorAll(".today-row")].some((r) => r.textContent.includes(t) && r.querySelector(".today-no.set")?.textContent === "1"), Bt.title);
  check("3. 外すと後ろの番号が詰まり、番号の物が先頭", JSON.stringify(await titles()) === JSON.stringify([Bt.title, A.title, C.title]), JSON.stringify(await titles()));
  check("3. 食い違いが無くなると印も消える", (await p.locator(".today-mismatch").count()) === 0);
  const api = (await human("GET", "/api/today")).json;
  check("3. 一覧の口も同じ並び", JSON.stringify(api.tasks.map((t) => [t.title, t.todayNo])) === JSON.stringify([[Bt.title, 1], [A.title, null], [C.title, null]]), JSON.stringify(api.tasks.map((t) => [t.title, t.todayNo])));

  // 4. 「番号を消す」で全部外れる(旗は残る)
  await p.getByRole("button", { name: "番号を消す" }).click();
  await p.waitForFunction(() => document.querySelectorAll(".today-no.set").length === 0);
  check("4. 番号を消すと、番号は無く旗は残る", (await p.locator(".today-row").count()) === 3);

  // 5. ほかの画面の上の1行。済んだ数と次の1つ。今日やるのホームには出さない
  check("5. ホームには上の1行を出さない", (await p.locator(".today-banner").count()) === 0);
  await human("PATCH", `/api/tasks/${Bt.id}`, { status: "done" });
  await p.goto(`${B}/inbox`);
  const banner = p.locator(".today-banner");
  await banner.waitFor({ timeout: 10_000 });
  const btext = (await banner.textContent()) ?? "";
  check("5. ほかの画面の上に「今日やる 1 / 3 済み ・ 次: …」", btext.includes("今日やる") && btext.includes("1 / 3 済み") && btext.includes(`次: ${A.title}`), btext);

  // 6. タスク一覧(置き場)では、旗の物を一番上の「今日やる」に上げる
  await p.goto(`${B}/todo`);
  const sec = p.locator('.list-section[data-section="today"]');
  await sec.waitFor({ timeout: 10_000 });
  const secText = (await sec.textContent()) ?? "";
  check("6. タスク一覧の一番上に「今日やる」", secText.includes("今日やる") && secText.includes(A.title) && secText.includes(C.title), secText.slice(0, 120));

  // 7. タスクの窓の「今日やる」で外す。ホームの今日やるから消え、下の欄に戻る
  await p.goto(`${B}/`);
  await p.locator(".today-row", { hasText: C.title }).locator(".today-row-main").click();
  const flag = p.locator(".today-flag.labeled");
  await flag.waitFor({ timeout: 10_000 });
  check("7. タスクの窓の旗は「今日やる ✓」", ((await flag.textContent()) ?? "").includes("今日やる ✓"));
  await flag.click();
  await p.waitForFunction(() => document.querySelector(".today-flag.labeled")?.getAttribute("aria-pressed") === "false");
  await p.keyboard.press("Escape");
  await p.waitForFunction((t) => ![...document.querySelectorAll(".today-row")].some((r) => r.textContent.includes(t)), C.title);
  const back = await rowOf(C.title).first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
  check("7. 外した物は今日やるから消え、下の欄に戻る", back && (await rowOf(C.title).count()) === 1);
  const doneRow = p.locator(".today-row.done", { hasText: Bt.title });
  check("7. 済んだ物は今日やるに残り、済みの印", (await doneRow.count()) === 1 && ((await p.locator(".today-group-count").textContent()) ?? "").includes("1件済み"));

  // 7b. 行にタスクの番号(ID)。「済みを隠す」で済んだ行を隠し、読み直しても隠したまま(端末に覚える)。「済みを出す」で戻る
  check("7b. 今日やるの行にタスクの番号(ID)", ((await p.locator(".today-row", { hasText: A.title }).locator(".today-row-id").textContent()) ?? "") === `#${A.seq}`);
  await p.getByRole("button", { name: "済みを隠す" }).click();
  await p.waitForFunction((t) => ![...document.querySelectorAll(".today-row")].some((r) => r.textContent.includes(t)), Bt.title);
  check("7b. 済みを隠すと、済んだ行が消え、件数はそのまま", (await p.locator(".today-row").count()) === 1 && ((await p.locator(".today-group-count").textContent()) ?? "").includes("1件済み"));
  await p.reload();
  await p.locator(".today-row", { hasText: A.title }).waitFor({ timeout: 10_000 });
  await p.waitForTimeout(500);
  check("7b. 読み直しても隠したまま", (await p.locator(".today-row.done").count()) === 0 && (await p.getByRole("button", { name: "済みを出す" }).count()) === 1);
  await p.getByRole("button", { name: "済みを出す" }).click();
  await p.locator(".today-row.done", { hasText: Bt.title }).waitFor({ timeout: 10_000 });
  check("7b. 済みを出すと戻る", (await p.locator(".today-row.done").count()) === 1);

  // 8. スマホの幅: 今日やるが横にはみ出さない。旗と丸は押せる大きさ
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.setViewportSize({ width: 390, height: 844 });
  await m.goto(`${B}/`);
  await m.locator(".today-row").first().waitFor({ timeout: 15_000 });
  const over = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const box = await m.locator(".today-group").boundingBox();
  check("8. スマホ: 横にはみ出さない", !over && !!box && box.x + box.width <= 390.5, JSON.stringify(box));
  await m.screenshot({ path: `${SP}/td1477-phone.png`, fullPage: false });
  await m.close();
} finally {
  for (const t of made) await human("DELETE", `/api/tasks/${t.id}`);
}
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
