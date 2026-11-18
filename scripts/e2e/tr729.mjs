import { chromium } from "playwright-core";
// #729: タイムラインの「未スケジュール」を選びやすくする。探す欄・計画とタグで絞るボタン・計画ごとの見出し(押すと開く)。
// カードに締切・予定日を出す。スマホの「置く物を選ぶ」にも同じ物を入れる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const later = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const errors = [];

async function open(options) {
  const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...options });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const api = async (method, path, data) =>
    (await ctx.request.fetch(`${B}${path}`, { method, data, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "e2e:seed" } })).json();
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, api, p };
}

// 計画2つ(3件と2件)・1件だけの計画・計画の無い物・この日の物
const { api, p } = await open({ viewport: { width: 1280, height: 900 } });
const add = async (title, extra = {}) => (await api("POST", "/api/tasks", { title, status: "todo", assigneeType: "human", ...extra })).task;
const k1 = await add("【TR家族】K1 口座を申し込む", { tags: ["TR家"] });
await add("【TR家族】K2 こども口座を申し込む", { tags: ["TR家"] });
await add("【TR家族】K3 積立を設定する");
await add("【TRロボ】R1 アームを注文する", { tags: ["TR機"] });
const r2 = await add("【TRロボ】R2 部品を組む", { tags: ["TR機"], estimateMin: 30 });
await add("【TR一回】ひとつだけ");
const hair = await add("TR単発 美容院へ行く", { dueDate: later(5), scheduledDate: later(3) });
await add("TR この日に読む", { scheduledDate: today });

await p.goto(`${B}/timeline?mode=day`);
const tray = p.locator(".unscheduled-tray");
await tray.locator(".tray-card").first().waitFor({ timeout: 10_000 });
const cardsWith = (text) => tray.locator(".tray-card", { hasText: text });
const head = (name) => tray.locator(".tray-plan-head", { hasText: name });

// 1. 見出しと絞るボタン
check("pc: the tray has a search box", (await tray.getByRole("searchbox", { name: /探す/ }).count()) === 1);
const chip = (label) => tray.locator(".tray-chip", { hasText: label });
check("pc: a plan button shows its count", ((await chip("【TR家族】").textContent()) ?? "").includes("3"), await chip("【TR家族】").textContent());
// はじめは6個まで。残りは「ほか N」を押すと出る
const shownChips = await tray.locator(".tray-chip:not(.more)").count();
check("pc: at most six buttons at first", shownChips <= 6, String(shownChips));
if ((await chip("#TR機").count()) === 0) await tray.locator(".tray-chip.more").click();
check("pc: a tag button is shown (after ほか if needed)", (await chip("#TR機").count()) === 1);
check("pc: a plan with one task gets no button", (await chip("【TR一回】").count()) === 0);
check("pc: each plan gets a heading, closed at first", (await head("【TR家族】").getAttribute("aria-expanded")) === "false" && (await head("【TRロボ】").getAttribute("aria-expanded")) === "false");
check("pc: a closed heading hides its cards", (await cardsWith("K1 口座を申し込む").count()) === 0);
check("pc: the heading shows the count", ((await head("【TR家族】").textContent()) ?? "").includes("3"));
check("pc: a plan with one task sits under 単発", (await tray.locator(".tray-group", { hasText: "単発" }).count()) === 1 && (await cardsWith("【TR一回】ひとつだけ").count()) === 1);
check("pc: today's task stays under この日", await cardsWith("TR この日に読む").evaluate((el) => {
  for (let n = el.previousElementSibling; n; n = n.previousElementSibling) if (n.classList.contains("tray-group")) return n.textContent === "この日";
  return false;
}));
// 2. 締切・予定日をカードに出す
const hairText = (await cardsWith("TR単発 美容院へ行く").textContent()) ?? "";
check("pc: a card shows the due date and the planned date", hairText.includes(`締切 ${md(later(5))}`) && hairText.includes(`予定 ${md(later(3))}`), hairText);
await p.screenshot({ path: `${SP}/tr729-closed.png` });

// 3. 見出しを押すと開き、題名から計画名を外して番号の順に並ぶ。開いた事は端末に覚える
await head("【TR家族】").click();
check("pc: clicking a heading opens it", (await head("【TR家族】").getAttribute("aria-expanded")) === "true");
const opened = await head("【TR家族】").evaluate((el) => {
  const out = [];
  for (let n = el.nextElementSibling; n && n.classList.contains("tray-card"); n = n.nextElementSibling) out.push(n.querySelector(".tray-card-title")?.textContent);
  return out;
});
check("pc: the plan's cards follow in order, without the plan name", JSON.stringify(opened) === JSON.stringify(["K1 口座を申し込む", "K2 こども口座を申し込む", "K3 積立を設定する"]), JSON.stringify(opened));
await p.screenshot({ path: `${SP}/tr729-open.png` });
await p.reload();
await tray.locator(".tray-card").first().waitFor({ timeout: 10_000 });
check("pc: an opened heading stays open after reload", (await head("【TR家族】").getAttribute("aria-expanded")) === "true" && (await head("【TRロボ】").getAttribute("aria-expanded")) === "false");
await head("【TR家族】").click();
check("pc: clicking again closes it", (await cardsWith("K1 口座を申し込む").count()) === 0);

// 4. 探す: 当たった物だけを、たたまずに出す。件数は「当たった数/全部」
const search = tray.getByRole("searchbox", { name: /探す/ });
const total = Number(((await tray.locator(".tray-head").textContent()) ?? "").match(/\((\d+)\)/)?.[1]);
await search.fill("部品");
check("pc: searching shows only the hits, even inside a closed plan", (await tray.locator(".tray-card").count()) === 1 && (await cardsWith("R2 部品を組む").count()) === 1);
check("pc: the heading counts hits out of all", ((await tray.locator(".tray-head").textContent()) ?? "").includes(`(1/${total})`), await tray.locator(".tray-head").textContent());
await search.fill(`#${hair.seq}`);
check("pc: a task number finds the task", (await tray.locator(".tray-card").count()) === 1 && (await cardsWith("美容院").count()) === 1);
await search.fill("ＴＲ単発");
check("pc: full-width letters match", (await cardsWith("美容院").count()) === 1);
await search.fill("見つからない語");
check("pc: no hits says so", ((await tray.textContent()) ?? "").includes("当たる物がありません"));
await search.fill("");

// 5. 絞るボタン: 押すとその計画だけ。もう一度押すと戻る
await chip("【TRロボ】").click();
check("pc: a plan button narrows the list to that plan", (await tray.locator(".tray-card").count()) === 2 && (await chip("【TRロボ】").getAttribute("aria-pressed")) === "true");
await chip("#TR家").click();
check("pc: another button switches to it", (await tray.locator(".tray-card").count()) === 2 && (await cardsWith("K3").count()) === 0);
await chip("#TR家").click();
check("pc: pressing again shows everything", Number(((await tray.locator(".tray-head").textContent()) ?? "").match(/\((\d+)\)/)?.[1]) === total);

// 6. 絞った後も、カードを時間の格子へ運べる
await search.fill("部品");
const scroller = await p.locator(".timeline-scroll").boundingBox();
const body = await p.locator(".timeline-body").boundingBox();
await cardsWith("R2 部品を組む").dragTo(p.locator(".timeline-body"), { targetPosition: { x: 200, y: scroller.y + scroller.height / 2 - body.y } });
await p.locator(".time-block", { hasText: "【TRロボ】R2 部品を組む" }).waitFor({ timeout: 10_000 }).catch(() => {});
await p.waitForTimeout(1500);
const saved = (await api("GET", `/api/tasks/${r2.id}`)).task;
check("pc: a found card can still be dragged onto the hours", !!saved.timeBlockStart?.startsWith(today), String(saved.timeBlockStart));
check("pc: no horizontal page scroll", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 1280);
await search.fill("");

// 7. スマホ: 「置く物を選ぶ」にも、探す欄・絞るボタン・計画の見出しが出る
{
  const { p: q } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await q.goto(`${B}/timeline?mode=day`);
  await q.locator(".tray-open").click();
  const sheet = q.locator(".tray-sheet");
  await sheet.waitFor({ timeout: 10_000 });
  check("phone: the sheet has the search box", (await sheet.getByRole("searchbox", { name: /探す/ }).count()) === 1);
  check("phone: the sheet has the plan buttons", (await sheet.locator(".tray-chip", { hasText: "【TR家族】" }).count()) === 1);
  const sheetHead = sheet.locator(".tray-plan-head", { hasText: "【TR家族】" });
  check("phone: plans are headings, closed at first", (await sheetHead.getAttribute("aria-expanded")) === "false" && (await sheet.locator(".tray-sheet-row", { hasText: "K1 口座" }).count()) === 0);
  await sheetHead.tap();
  check("phone: tapping a heading opens it", (await sheet.locator(".tray-sheet-row", { hasText: "K1 口座を申し込む" }).count()) === 1);
  const headBox = await sheetHead.boundingBox();
  check("phone: the heading is easy to tap", !!headBox && headBox.height >= 40, JSON.stringify(headBox));
  // R2 は PC で置いたので、#TR機 は R1 だけになり、ボタンは出ない(2件未満)
  check("phone: a tag left with one task loses its button", (await sheet.locator(".tray-chip", { hasText: "#TR機" }).count()) === 0);
  await sheet.locator(".tray-chip", { hasText: "#TR家" }).tap();
  const rows = await sheet.locator(".tray-sheet-row").count();
  check("phone: a button narrows the sheet", rows === 2, String(rows));
  check("phone: the sheet heading counts hits out of all", /\(2\/\d+\)/.test((await sheet.locator(".tray-sheet-head").textContent()) ?? ""), await sheet.locator(".tray-sheet-head").textContent());
  check("phone: no horizontal overflow", (await q.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await q.screenshot({ path: `${SP}/tr729-phone.png` });
  // 行を押すと、置く時刻を選ぶ状態になる(今までどおり)
  await sheet.locator(".tray-sheet-pick", { hasText: "K1 口座を申し込む" }).tap();
  check("phone: picking a row closes the sheet to choose a time", (await q.locator(".tray-sheet").count()) === 0);
}

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
