import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1429: 秘書からの質問の中のタスクの番号を、押せばそのタスクが開くリンクにし、横に短い題名を出す。
// 確かめる事: 窓の上の質問の文と聞く訳の番号がリンクになる・番号の横に題名・文に題名がある番号には重ねない・
// 押すとそのタスクの詳細が開く(PC とスマホ)・スマホの幅で横に動かない・ページのエラーが無い
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const db = new Database(process.env.E2E_DB ?? "");
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const textOf = async (loc) => ((await loc.textContent().catch(() => "")) ?? "").trim();

// ---- 種まき: 開くタスク2つと、番号を書いた質問1つ ----
const t1 = (await req("POST", "/api/tasks", { title: "RF1429 窓で開くタスク", status: "todo" })).json.task;
const t2 = (await req("POST", "/api/tasks", { title: "RF1429 題名を書いた方", status: "todo" })).json.task;
const ASK = `#${t1.seq} を今週に入れますか`;
db.prepare("INSERT INTO clone_asks (text, options, why, status, created_at) VALUES (?, ?, ?, 'open', ?)").run(
  ASK,
  JSON.stringify(["入れる", "入れない"]),
  `#${t2.seq}「RF1429 題名を書いた方」と重なるため`,
  new Date().toISOString()
);
const api = await req("GET", "/api/chat");
const ref = api.json?.chief?.asks?.[0]?.refs?.[String(t1.seq)];
check("0. 窓の口が、番号の題名と ID を添える", ref?.title === "RF1429 窓で開くタスク" && ref?.id === t1.id, JSON.stringify(ref));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 1. PC: AI の画面の窓
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`pc: ${String(e)}`));
  await p.goto(`${B}/ai`);
  const chat = p.locator("section.ai-chat");
  const btn = p.locator(".header-tools button", { hasText: "秘書と話す" });
  await btn.waitFor({ timeout: 15_000 });
  await p.waitForTimeout(500);
  if (!(await chat.isVisible().catch(() => false))) await btn.click();
  await chat.waitFor({ timeout: 8000 });
  const asks = chat.locator("section.ai-chat-asks");
  await asks.waitFor({ timeout: 8000 });
  if ((await asks.locator(".ai-chat-asks-bar").count()) > 0) await asks.locator(".ai-chat-asks-bar").click();
  const ask = asks.locator(".ai-chat-ask", { hasText: "を今週に入れますか" });
  await ask.waitFor({ timeout: 8000 });
  const link = ask.locator(".ai-chat-ask-text .task-ref");
  check("1. 質問の文の番号がリンクになる", (await link.count()) === 1);
  check("1. 番号の横に題名", (await textOf(link)).startsWith(`#${t1.seq}「RF1429 窓で開くタスク」`), await textOf(link));
  const whyLink = ask.locator(".ai-chat-ask-why .task-ref");
  check("1. 聞く訳の番号もリンクになる", (await textOf(whyLink)) === `#${t2.seq}`, await textOf(whyLink));
  check("1. 文に題名がある番号には、題名を重ねない", (await whyLink.locator(".task-ref-title").count()) === 0 && (await textOf(ask.locator(".ai-chat-ask-why"))).includes("「RF1429 題名を書いた方」と重なるため"));
  await ask.screenshot({ path: `${SP}/rf1429-ask-PC.png` });
  await link.click();
  await p.locator(".ref-peek-open").click();
  await p.locator(".task-modal .title-input").waitFor({ timeout: 8000 });
  check("1. 押すと、そのタスクの詳細が開く", (await p.locator(".task-modal .title-input").inputValue()) === "RF1429 窓で開くタスク");
  await p.locator(".task-modal .modal-close").click();
  await pc.close();

  // 2. スマホの幅: 丸いボタンから窓を開き、番号を押す
  const W = 390;
  const phone = await browser.newContext({ viewport: { width: W, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/`);
  const fab = m.locator(".chat-fab");
  await fab.waitFor({ timeout: 15_000 });
  await fab.tap();
  const mc = m.locator("section.ai-chat");
  await mc.waitFor({ timeout: 8000 });
  const mAsks = mc.locator("section.ai-chat-asks");
  await mAsks.waitFor({ timeout: 8000 });
  if ((await mAsks.locator(".ai-chat-asks-bar").count()) > 0) await mAsks.locator(".ai-chat-asks-bar").tap();
  const mLink = mAsks.locator(".ai-chat-ask-text .task-ref");
  await mLink.waitFor({ timeout: 8000 });
  const box = await mLink.boundingBox();
  check("2. スマホでも番号と題名は画面の中", !!box && box.x >= 0 && box.x + box.width <= W + 0.5, JSON.stringify(box));
  check("2. スマホの窓は横に動かない", (await noOverflow(m)) <= 0, String(await noOverflow(m)));
  await m.screenshot({ path: `${SP}/rf1429-ask-phone.png` });
  await mLink.tap();
  await m.locator(".ref-peek-open").tap();
  await m.locator(".task-modal .title-input").waitFor({ timeout: 8000 });
  check("2. スマホでも押すと、そのタスクの詳細が開く", (await m.locator(".task-modal .title-input").inputValue()) === "RF1429 窓で開くタスク");
  await phone.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  db.close();
}
check("画面のエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
