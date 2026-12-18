import { chromium } from "playwright-core";
// #1531: 今日の現況。今日やるの行に、今どこまで進んだかの1行(上書き。60字まで)。人間は行を押して書き、AI は報告・コメントと一緒に書く。
// 確かめる事: 「＋ 現況」で欄が開き Enter で残る・名前の札(自分)と時刻・AI が add_comment の today_status で書くと AI の札に変わる・
// 文を押すと書いた文のまま欄が開き、空で Enter なら消える・タスクの窓にも出て、窓から書ける・済んだ物は直せない・
// 旗の無いタスクには書けず、コメントは残る・スマホの幅で60字の文が折り返し、横に動かない。scripts/e2e/run.sh から起動する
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

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const call = async (method, path, data, ai) => {
  const headers = ai ? { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ai, "content-type": "application/json" } : { Cookie: cookie, "content-type": "application/json" };
  const r = await fetch(`${B}${path}`, { method, headers, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
/** MCP の道具を、HTTP の口から1回呼ぶ(AI の書き方) */
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const AI = "claude-code:haruki";
const hhmm = /^\d{2}:\d{2}$/;

const made = [];
try {
  const A = (await call("POST", "/api/tasks", { title: "TS1531 見積もりを集める", status: "todo", project: "company" })).json.task;
  const M = (await call("POST", "/api/tasks", { title: "TS1531 歯医者を予約する", status: "todo" })).json.task;
  const N = (await call("POST", "/api/tasks", { title: "TS1531 今日やるでない物", status: "todo" })).json.task;
  made.push(A, M, N);
  for (const t of [A, M]) await call("PATCH", `/api/tasks/${t.id}`, { today: true });
  await call("POST", "/api/today", { note: { id: A.id, text: "3社の値段をそろえる" } });

  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  const rowA = p.locator(".today-row", { hasText: A.title });
  const rowM = p.locator(".today-row", { hasText: M.title });
  await rowA.waitFor({ timeout: 15_000 });

  // 1. 「＋ 現況」で1行の欄。Enter で残る。名前の札は「自分」、時刻つき。今日やりたい事の下に出る
  check("1. まだ無い時は「＋ 現況」", (await rowA.getByRole("button", { name: "＋ 現況" }).count()) === 1);
  await rowA.getByRole("button", { name: "＋ 現況" }).click();
  const inA = rowA.getByRole("textbox", { name: "今日の現況" });
  check("1. 欄は60字まで", (await inA.getAttribute("maxlength")) === "60");
  await inA.fill("A社に電話した。折り返し待ち");
  await inA.press("Enter");
  const stA = rowA.locator(".today-status");
  await stA.waitFor({ timeout: 10_000 });
  check("1. 現況の文が出る", ((await stA.locator(".today-status-text").textContent()) ?? "").trim() === "A社に電話した。折り返し待ち");
  check("1. 名前の札は「自分」", ((await stA.locator(".actor-badge.human").textContent()) ?? "").trim() === "自分");
  check("1. 時刻が出る", hhmm.test(((await stA.locator(".today-status-time").textContent()) ?? "").trim()));
  const order = await rowA.locator(".today-row-body > *").evaluateAll((els) => els.map((e) => e.className));
  check("1. 今日やりたい事の下に出る", order.indexOf("today-wish") >= 0 && order.findIndex((c) => c.includes("today-status")) === order.indexOf("today-wish") + 1, JSON.stringify(order));
  const saved = (await call("GET", `/api/tasks/${A.id}`)).json.task;
  check("1. 書いた人は human", saved.todayStatus === "A社に電話した。折り返し待ち" && saved.todayStatusBy === "human", JSON.stringify([saved.todayStatus, saved.todayStatusBy]));

  // 2. AI がコメントと一緒に書くと、上書きされ、AI の札に変わる
  const res = await mcp(AI, "add_comment", { id: A.id, text: "B社から見積もりが届きました。", today_status: "2社から届いた。残りはC社だけ" });
  check("2. AI が add_comment の today_status で書ける", res.ok === true && res.todayStatusNote === undefined, JSON.stringify(res));
  await p.reload();
  await rowA.locator(".today-status .actor-badge.ai").waitFor({ timeout: 10_000 });
  check("2. 上書きされ、AI の札に変わる", ((await stA.locator(".today-status-text").textContent()) ?? "").trim() === "2社から届いた。残りはC社だけ" && (await stA.locator(".actor-badge.human").count()) === 0);
  await p.screenshot({ path: `${SP}/ts1531-home.png` });

  // 3. 旗の無いタスクには書けない。コメントは残り、訳が返る。添え忘れは一言が返る
  const off = await mcp(AI, "add_comment", { id: N.id, text: "調べ始めました。", today_status: "調べ始めた" });
  check("3. 旗の無いタスクには書かず、訳を返す", /^現況は残しませんでした/.test(off.todayStatusNote ?? ""), JSON.stringify(off));
  const forgot = await mcp(AI, "add_comment", { id: A.id, text: "C社に催促しました。" });
  check("3. 今日やるのタスクに添え忘れると、一言が返る", /today_status に現況の1行/.test(forgot.todayStatusNote ?? ""), JSON.stringify(forgot));
  check("3. 添え忘れでは現況は変わらない", (await call("GET", `/api/tasks/${A.id}`)).json.task.todayStatus === "2社から届いた。残りはC社だけ");

  // 4. 文を押すと書いた文のまま欄が開く。空で Enter なら消え、「＋ 現況」に戻る
  await rowA.locator(".today-status-text").click();
  const inA2 = rowA.getByRole("textbox", { name: "今日の現況" });
  check("4. 書いた文のまま欄が開く", (await inA2.inputValue()) === "2社から届いた。残りはC社だけ");
  await inA2.fill("");
  check("4. 空の時のボタンは「消す」", (await rowA.getByRole("button", { name: "消す" }).count()) === 1);
  await inA2.press("Enter");
  await rowA.getByRole("button", { name: "＋ 現況" }).waitFor({ timeout: 10_000 });
  check("4. 消えて「＋ 現況」に戻る", (await rowA.locator(".today-status").count()) === 0 && (await call("GET", `/api/tasks/${A.id}`)).json.task.todayStatus === null);
  // Escape でやめると、何も変えない
  await rowA.getByRole("button", { name: "＋ 現況" }).click();
  await rowA.getByRole("textbox", { name: "今日の現況" }).fill("書きかけ");
  await rowA.getByRole("textbox", { name: "今日の現況" }).press("Escape");
  check("4. Escape でやめると残さない", (await rowA.locator(".today-status").count()) === 0 && (await call("GET", `/api/tasks/${A.id}`)).json.task.todayStatus === null);

  // 5. タスクの窓: 今日やりたい事の無いタスクにも、現況の1行(「＋ 現況」)。窓から書くと、窓とホームの行の両方に出る
  await rowM.locator(".today-row-main").click();
  const solo = p.locator(".today-status-solo");
  await solo.waitFor({ timeout: 10_000 });
  await solo.getByRole("button", { name: "＋ 現況" }).click();
  await solo.getByRole("textbox", { name: "今日の現況" }).fill("電話した。木曜の10時で取れた");
  await solo.getByRole("button", { name: "残す" }).click();
  await solo.locator(".today-status").waitFor({ timeout: 10_000 });
  check("5. タスクの窓から書ける", ((await solo.locator(".today-status-text").textContent()) ?? "").trim() === "電話した。木曜の10時で取れた");
  await p.keyboard.press("Escape");
  await rowM.locator(".today-status").waitFor({ timeout: 10_000 });
  check("5. ホームの行にも出る", ((await rowM.locator(".today-status-text").textContent()) ?? "").trim() === "電話した。木曜の10時で取れた");
  // 今日やりたい事のあるタスクは、その箱の中に出る
  await mcp(AI, "add_comment", { id: A.id, text: "C社からも届きました。", today_status: "3社そろった。表にする" });
  await p.reload();
  await rowA.locator(".today-row-main").click();
  const box = p.locator(".today-wish-box");
  await box.waitFor({ timeout: 10_000 });
  check("5. タスクの窓の今日やりたい事の箱に、現況も出る", ((await box.locator(".today-status-text").textContent()) ?? "").trim() === "3社そろった。表にする" && (await box.locator(".actor-badge.ai").count()) === 1);
  await p.keyboard.press("Escape");

  // 6. 済んだ物は、出すだけで直さない
  await call("PATCH", `/api/tasks/${M.id}`, { status: "done" });
  await p.reload();
  await rowM.locator(".today-status").waitFor({ timeout: 10_000 });
  check("6. 済んだ物の現況は、押して直せない(ボタンでない)", (await rowM.locator("button.today-status-text").count()) === 0 && (await rowM.locator(".today-status-text").count()) === 1);

  // 7. スマホの幅: 60字の文が折り返し、横に動かない
  const long = "2社から届いた。残りはC社だけ".repeat(4);
  const w = await call("POST", "/api/today", { status: { id: A.id, text: long } });
  check("7. 60字ちょうどは書ける", w.status === 200 && long.length === 60, String(w.status));
  check("7. 61字は断る", (await call("POST", "/api/today", { status: { id: A.id, text: long + "サ" } })).status === 400);
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.setViewportSize({ width: 390, height: 844 });
  await m.goto(`${B}/`);
  const mRow = m.locator(".today-row", { hasText: A.title });
  await mRow.locator(".today-status").waitFor({ timeout: 15_000 });
  const over = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("7. スマホ: 横に動かない", !over);
  const rowBox = await mRow.boundingBox();
  const stBox = await mRow.locator(".today-status").boundingBox();
  check("7. スマホ: 現況は行の幅に収まる", !!rowBox && !!stBox && stBox.x >= rowBox.x && stBox.x + stBox.width <= rowBox.x + rowBox.width + 1, JSON.stringify([rowBox, stBox]));
  await mRow.locator(".today-status-text").click();
  await mRow.getByRole("textbox", { name: "今日の現況" }).waitFor();
  check("7. スマホ: 欄を開いても横に動かない", !(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await mRow.getByRole("button", { name: "やめる" }).click();
  await m.screenshot({ path: `${SP}/ts1531-phone.png` });
  await m.close();
} finally {
  for (const t of made.reverse()) await call("DELETE", `/api/tasks/${t.id}`);
}
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
