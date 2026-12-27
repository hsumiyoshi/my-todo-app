import { chromium } from "playwright-core";
// #1514: ホライズンに「進行中」の欄を作る。予定日も期限も無く、作業中(報告待ちを含む)の物を集める。
// 前は「日付なし」に、Inbox や手の付いていない物と混ざって出ていた。人間は、ここから今日やるの旗を続けて押したい。
// 確かめる事: 欄の名前と場所(「明日」の後・「日付なし」の前)・入る物と入らない物・並び(報告待ちが先、動いた新しい順)・
// 「日付なし」から抜ける・待ちの物は「待ち」のまま・この欄の旗を続けて押しても、指の下がずれない(#1512。Safari と同じ形で試す)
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
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const api = (path, init = {}, actor = "claude-code:e2e") =>
  fetch(`${B}${path}`, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", ...(init.headers ?? {}) } }).then((r) => r.json());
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
const BIZ = "claude-code:haruki";
const REPORT = "## 何の話か\nPG1514 の作業を終えました。\n\nあなたの分は、ありません。";
const make = async (title, extra = {}) => (await api("/api/tasks", { method: "POST", body: JSON.stringify({ title, status: "todo", assigneeType: "human", ...extra }) })).task;
const doing = async (t) => (await api(`/api/tasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ status: "doing" }) })).task;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 0. 種: 日付の無い作業中(人間)2件・AI の報告待ち1件・日付の無い Todo・Inbox・待ちの作業中・予定日のある作業中
  const w1 = await doing(await make("PG1514 作業中 古い"));
  await sleep(1100);
  const rep = await make("PG1514 報告待ち", { assigneeType: "ai", assigneeId: BIZ });
  await mcp(BIZ, "claim_task", { task_id: rep.id });
  await mcp(BIZ, "update_task", { id: rep.id, status: "doing" });
  const done = await mcp(BIZ, "complete_task", { purpose: "画面の流れを試すため", id: rep.id, report: REPORT });
  check("0. AI が報告した", !done.error, JSON.stringify(done).slice(0, 120));
  await sleep(1100);
  const w2 = await doing(await make("PG1514 作業中 新しい"));
  const todo = await make("PG1514 日付なしの Todo");
  const inbox = (await api("/api/tasks", { method: "POST", body: JSON.stringify({ title: "PG1514 Inbox", status: "inbox", assigneeType: "human" }) })).task;
  const waitT = (await api(`/api/tasks/${(await make("PG1514 待ちの作業")).id}`, { method: "PATCH", body: JSON.stringify({ status: "waiting_ext", waitingFor: "見積もりの返事" }) })).task;
  const now = new Date();
  const tomorrow = new Date(now.getTime() + 86400000);
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const dated = await doing(await make("PG1514 予定日のある作業中", { scheduledDate: ymd(tomorrow) }));
  check("0. 種を作る", [w1, rep, w2, todo, inbox, waitT, dated].every((t) => !!t?.id));

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  // iPhone の Safari と同じく、上の物が伸びた時に画面の位置を合わせる働きを切る(#1512 と同じ試し方)
  await p.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => {
      const st = document.createElement("style");
      st.textContent = "html, body, * { overflow-anchor: none !important; }";
      document.head.appendChild(st);
    })
  );
  await p.goto(`${B}/`);
  await p.locator(`[data-hold-row="${w1.id}"]`).waitFor({ timeout: 15000 });

  // 1. 欄の名前と場所
  const heads = await p.evaluate(() => Array.from(document.querySelectorAll(".horizon-head")).map((b) => b.classList[1]));
  const labels = await p.evaluate(() => Array.from(document.querySelectorAll(".horizon-head.progress")).map((b) => (b.textContent ?? "").match(/^\D+/)?.[0].trim()));
  check("1. 欄の名前は「進行中」", JSON.stringify(labels) === JSON.stringify(["進行中"]), JSON.stringify(labels));
  const iProg = heads.indexOf("progress");
  check("1. 「進行中」の欄がある", iProg >= 0, JSON.stringify(heads));
  check("1. 「進行中」は「日付なし」の直前", heads[iProg + 1] === "anytime", JSON.stringify(heads));
  check("1. 「進行中」は「明日」より後", heads.indexOf("tomorrow") >= 0 && heads.indexOf("tomorrow") < iProg, JSON.stringify(heads));

  // 2. 入る物・入らない物・並び
  const inGroup = await p.evaluate(() => {
    const out = {};
    for (const r of document.querySelectorAll("[data-hold-row]")) out[r.getAttribute("data-hold-row")] = r.closest(".horizon-group")?.querySelector(".horizon-head")?.classList[1] ?? "";
    return out;
  });
  const where = (t) => inGroup[t.id] ?? "(出ない)";
  check("2. 日付の無い作業中は「進行中」", where(w1) === "progress" && where(w2) === "progress", `${where(w1)} ${where(w2)}`);
  check("2. AI の報告待ちも「進行中」", where(rep) === "progress", where(rep));
  check("2. 日付の無い Todo と Inbox は「日付なし」のまま", where(todo) === "anytime" && where(inbox) === "anytime", `${where(todo)} ${where(inbox)}`);
  check("2. 待ちの物は「待ち」のまま", where(waitT) === "waiting", where(waitT));
  check("2. 予定日のある作業中は、その日の欄(明日)", where(dated) === "tomorrow", where(dated));
  const order = await p.evaluate(() => Array.from(document.querySelectorAll(".horizon-head.progress + .task-group [data-hold-row]")).map((r) => r.getAttribute("data-hold-row")));
  const ours = order.filter((id) => [w1.id, w2.id, rep.id].includes(id));
  check("2. 並びは、報告待ち → 動いた新しい作業中 → 古い作業中", JSON.stringify(ours) === JSON.stringify([rep.id, w2.id, w1.id]), JSON.stringify(ours));
  await p.locator(`[data-hold-row="${rep.id}"]`).scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/pg1514-phone-group.png` });

  // 3. この欄から、今日やるの旗を続けて押せる(同じ所を2回押すと、並んだ2件に付く)
  await p.evaluate((rid) => document.querySelector(`[data-hold-row="${rid}"]`).scrollIntoView({ block: "center" }), ours[0]);
  await sleep(300);
  const box = await p.locator(`[data-hold-row="${ours[0]}"] .today-flag`).boundingBox();
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  for (let i = 0; i < 2; i++) {
    await p.touchscreen.tap(at.x, at.y);
    await p.waitForFunction((rid) => !document.querySelector(`[data-hold-row="${rid}"]`), ours[i], { timeout: 10000 });
    await sleep(3000);
    const under = await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-hold-row]")?.getAttribute("data-hold-row") ?? null, [at.x, at.y]);
    check(`3. ${i + 1}回目に押した後、指の下は次の行`, under === ours[i + 1], `${under} / ${ours[i + 1]}`);
  }
  const flags = await Promise.all(ours.map(async (id) => !!(await api(`/api/tasks/${id}`)).task.todayOn));
  check("3. 旗が付いたのは、並んだ上の2件だけ", JSON.stringify(flags) === JSON.stringify([true, true, false]), JSON.stringify(flags));
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("3. 横に動かない", wide <= 0, String(wide));
  await p.screenshot({ path: `${SP}/pg1514-phone-after.png` });
  await ctx.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
