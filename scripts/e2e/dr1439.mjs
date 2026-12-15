import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1439: AI への返事に、任意の「一言の訳」の欄を足す。秘書の下書きと違う返事にした時だけ、画面の上に欄が出る。
// 確かめる事: 案どおりの返事には出ない・違う答え(AI の画面)で出る・書いて「残す」と訳が残り、あなたの言葉の決まりになる・
// 報告で案と違う「完了にする」でも出る・書かずに閉じてよい・スマホの質問箱でも出て、画面の中に収まり横に動かない・ページのエラーが無い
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

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => {
  const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const AI = "claude-code:haruki";
const db = new Database(process.env.E2E_DB ?? "");

async function quiz(title, text, options) {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  const q = (await req("POST", "/api/questions", { taskId: t.id, text, options }, AI)).json.question;
  return { ...t, qid: q.id };
}
async function reported(title, text) {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, AI);
  await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: text }, AI);
  return t;
}
/** 秘書の下書き(人間が選ぶ前)を、データベースに直に置く(偽の Claude API は使わない) */
const draftFor = (kind, targetId, taskId, body) =>
  db
    .prepare("INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?) RETURNING id")
    .get(kind, String(targetId), taskId, `ai:${AI}`, JSON.stringify(body), "前に同じ形で決めた", new Date().toISOString()).id;
const draftRow = (id) => db.prepare("SELECT status, human_reason, reason_note_id FROM clone_drafts WHERE id = ?").get(id);
const waitFor = async (fn, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v || Date.now() > end) return v;
    await new Promise((ok) => setTimeout(ok, 200));
  }
};
/** AI の画面の並びが、1.2秒替わらなくなるまで待つ(替わった直後の押下は、画面が捨てる) */
const listSettled = async (page, ms = 15_000) => {
  const order = () => page.evaluate(() => [...document.querySelectorAll('[id^="ai-thread-"]')].map((e) => e.id).join(","));
  const end = Date.now() + ms;
  let last = await order();
  let since = Date.now();
  while (Date.now() < end) {
    await page.waitForTimeout(200);
    const now = await order();
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= 1200) return;
  }
};
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// ---- 種まき ----
const Q1 = await quiz("DR1439 並びを決める", "一覧の並びはどちらにしますか", ["新しい順", "古い順"]);
const D1 = draftFor("question", Q1.qid, Q1.id, { answer: "新しい順", option: 1 });
const Q2 = await quiz("DR1439 案どおり", "色はどちらにしますか", ["青", "赤"]);
const D2 = draftFor("question", Q2.qid, Q2.id, { answer: "青", option: 1 });
const R1 = await reported("DR1439 報告", "直しました");
const R1at = db.prepare("SELECT reported_at FROM tasks WHERE id = ?").get(R1.id).reported_at;
const D3 = draftFor("report", R1at, R1.id, { action: "reject", rejectText: "テストも足してください" });
const Q3 = await quiz("DR1439 スマホ", "会議はいつにしますか", ["朝", "夕方"]);
const D4 = draftFor("question", Q3.qid, Q3.id, { answer: "朝", option: 1 });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`pc: ${String(e)}`));
  await p.goto(`${B}/ai`);
  const card = p.locator(".draft-reason");

  // 1. 案どおりの返事には出ない
  const t2 = p.locator(`#ai-thread-${Q2.id}`);
  await t2.locator(".clone-draft").waitFor({ timeout: 15_000 });
  await listSettled(p);
  await t2.locator(".clone-draft").getByRole("button", { name: "この答えで送る" }).click();
  await waitFor(() => draftRow(D2).status === "used");
  await p.waitForTimeout(800);
  check("1. 案どおりの返事には、訳の欄を出さない", draftRow(D2).status === "used" && (await card.count()) === 0, draftRow(D2).status);

  // 2. 案と違う答え(AI の画面の選択肢)で出る。書いて「残す」
  await listSettled(p);
  const t1 = p.locator(`#ai-thread-${Q1.id}`);
  await t1.locator(".ai-options button", { hasText: "古い順" }).click();
  await t1.locator(".ai-confirm button", { hasText: "送る" }).click();
  await card.waitFor({ timeout: 10_000 });
  check("2. 案と違う答えで、画面の上に欄が出る", ((await card.locator(".draft-reason-title").textContent()) ?? "").includes(`#${Q1.seq} は、`), await card.textContent());
  check("2. 書かずに閉じてよいと書く", ((await card.locator(".draft-reason-sub").textContent()) ?? "").includes("書かずに閉じてもかまいません"));
  check("2. 何も書かないうちは「残す」を押せない", await card.getByRole("button", { name: "残す" }).isDisabled());
  await p.screenshot({ path: `${SP}/dr1439-pc.png` });
  await card.locator("input.draft-reason-input").fill("古い物から片付けたいから");
  await card.getByRole("button", { name: "残す" }).click();
  await p.locator(".app-toast", { hasText: "訳を残しました" }).waitFor({ timeout: 8000 });
  await card.waitFor({ state: "detached", timeout: 8000 });
  const r1 = draftRow(D1);
  check("2. 訳が下書きの行に残る", r1.status === "other" && r1.human_reason === "古い物から片付けたいから", JSON.stringify(r1));
  const note = db.prepare("SELECT source, status, text FROM clone_notes WHERE id = ?").get(r1.reason_note_id);
  check("2. 訳は、あなたの言葉の決まり(出どころ reply)になる", note?.source === "reply" && note?.status === "adopted" && note.text.includes("訳: 古い物から片付けたいから"), JSON.stringify(note));

  // 3. 報告: 案は「続けて依頼する」、人間は「完了にする」。欄は出て、書かずに閉じてよい
  await listSettled(p);
  const r = p.locator(`#ai-thread-${R1.id}`);
  await r.locator(".ai-options button", { hasText: "完了にする" }).click();
  await card.waitFor({ timeout: 10_000 });
  check("3. 報告で案と違う「完了にする」でも出る", ((await card.textContent()) ?? "").includes(`#${R1.seq} は、`), await card.textContent());
  await card.getByRole("button", { name: "書かずに閉じる" }).click();
  await card.waitFor({ state: "detached", timeout: 5000 });
  const r3 = draftRow(D3);
  check("3. 書かずに閉じると、訳は残らない(返事はそのまま)", r3.status === "other" && r3.human_reason === null && db.prepare("SELECT status FROM tasks WHERE id = ?").get(R1.id).status === "done", JSON.stringify(r3));
  await pc.close();

  // 4. スマホの幅: 質問箱で違う答え。欄は画面の中に収まり、横に動かない
  const W = 390;
  const phone = await browser.newContext({ viewport: { width: W, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/?q=${Q3.qid}`);
  const opt = m.locator(".question-option", { hasText: "夕方" });
  await opt.waitFor({ timeout: 15_000 });
  await opt.tap();
  await m.waitForTimeout(300);
  await opt.tap();
  const mc = m.locator(".draft-reason");
  await mc.waitFor({ timeout: 10_000 });
  const box = await mc.boundingBox();
  check("4. スマホでも欄が出て、画面の中に収まる", !!box && box.x >= 0 && box.x + box.width <= W + 0.5 && box.y >= 0, JSON.stringify(box));
  check("4. スマホで横に動かない", (await noOverflow(m)) <= 0, String(await noOverflow(m)));
  await m.screenshot({ path: `${SP}/dr1439-phone.png` });
  await mc.locator("input.draft-reason-input").fill("朝は送りがある");
  await mc.getByRole("button", { name: "残す" }).tap();
  await mc.waitFor({ state: "detached", timeout: 8000 });
  check("4. スマホから残した訳も残る", draftRow(D4).human_reason === "朝は送りがある", JSON.stringify(draftRow(D4)));
  await phone.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  // 置いた下書きと、訳から作った決まりを片付ける(後の e2e が、秘書の画面の空の表示を確かめる)
  const ids = [D1, D2, D3, D4];
  for (const id of ids) {
    const row = db.prepare("SELECT reason_note_id FROM clone_drafts WHERE id = ?").get(id);
    if (row?.reason_note_id) db.prepare("DELETE FROM clone_notes WHERE id = ?").run(row.reason_note_id);
    db.prepare("DELETE FROM clone_drafts WHERE id = ?").run(id);
  }
  db.close();
}
check("画面のエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
