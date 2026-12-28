import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1625 の2つ目の段: 報告の「決める事」に、秘書の案を付ける。
// 確かめる事: 秘書の勧めと、足した選択肢が選択肢の上に出る・別の枠の案は出ない・秘書の案のとおりに1回で返せる・
// 案を1回で消せる(足した選択肢も消え、読み直しても戻らない)・足した選択肢を押すと意味も届く・
// 案と違う物を押しても訳の欄を出さない・決める事の無い報告の案も消せる・開いたままの窓に後から案が出る・
// スマホで横に動かず、押す所が小さすぎない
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
const AI = "claude-code:haruki";
const db = new Database(process.env.E2E_DB ?? "");
db.pragma("busy_timeout = 5000");

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b, ai) => {
  const r = await fetch(B + p, {
    method: m,
    headers: ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": AI } : { Cookie: COOKIE, "content-type": "application/json" },
    body: b ? JSON.stringify(b) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const REPORT = "## 何の話か\nトップの見出しを2つ作りました。\n\n## あなたの分\n決める事を、下から選んでください。";
const HEAD = { ask: "見出しは、どちらにするか", options: ["小さな力で動かす", "毎日を軽くする"], recommended: "小さな力で動かす", recommended_reason: "名前の由来と合うため" };
const PHOTO = { ask: "写真を撮り直すか", options: ["今の写真で出す", "撮り直す", "写真を外す"] };
const PHOTO_REC = { ...PHOTO, recommended: "今の写真で出す", recommended_reason: "後から替えられるため" };
async function reported(title, decisions) {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, true);
  const r = await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: REPORT, ...(decisions ? { decisions } : {}) }, true);
  if (r.status !== 200) throw new Error(JSON.stringify(r));
  return t;
}
const statusOf = (id) => db.prepare("SELECT status, reported_at FROM tasks WHERE id = ?").get(id);
const WHY = "前に同じ形で決めた(#12 の答え)";
const draft = (t, body) =>
  db
    .prepare("INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, created_at) VALUES ('report', ?, ?, ?, ?, ?, 'pending', ?) RETURNING id")
    .get(statusOf(t.id).reported_at, t.id, `ai:${AI}`, JSON.stringify(body), WHY, new Date().toISOString()).id;
const picksBody = (picks, extras, short) => ({ action: "reject", rejectText: short, picks, extras, words: "" });
const draftStatus = (id) => db.prepare("SELECT status FROM clone_drafts WHERE id = ?").get(id).status;
const rejectText = (id) => {
  const r = db.prepare("SELECT detail FROM activity_log WHERE task_id = ? AND action = 'comment' AND json_extract(detail, '$.kind') = 'reject' ORDER BY id DESC LIMIT 1").get(id);
  return r ? JSON.parse(r.detail).text : null;
};
// 文を残した少し後に、案が閉じる。返した事を待つ所は、両方を待つ
const waitFor = async (fn, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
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

const T1 = await reported("SG1625 秘書の案", [HEAD, PHOTO]);
const D1 = draft(T1, picksBody([1, 3], [{ no: 1, option: "知人に頼む" }], "1イ 2エ"));
const T2 = await reported("SG1625 案を消す", [HEAD, PHOTO_REC]);
const D2 = draft(T2, picksBody([0, 3], [{ no: 1, option: "知人に頼む" }], "1ア 2エ"));
const T3 = await reported("SG1625 違う物を押す", [HEAD, PHOTO_REC]);
const D3 = draft(T3, picksBody([0, 0], [], "1ア 2ア"));
const T4 = await reported("SG1625 決める事なし");
const D4 = draft(T4, { action: "approve", rejectText: null });
const T5 = await reported("SG1625 後から届く", [HEAD]);
const T6 = await reported("SG1625 スマホ", [HEAD, PHOTO]);
const D6 = draft(T6, picksBody([0, 3], [{ no: 1, option: "知人に頼む" }], "1ア 2エ"));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`pc: ${String(e)}`));
  await p.goto(`${B}/ai`);
  const th = (t) => p.locator(`#ai-thread-${t.id}`);
  const send = (t) => th(t).locator(".decisions-send");
  const sum = async (t) => (await th(t).locator(".decisions-sum li").allTextContents()).join(" ");
  const opt = (t, i, k) => th(t).locator(".decision").nth(i).locator(".decision-option").nth(k);
  await th(T1).locator(".decision").first().waitFor({ timeout: 15_000 });
  await listSettled(p);

  // 1. 秘書の案が、選択肢の上に出る
  check("1. AI の勧めと秘書の勧めを分けて出す", ((await opt(T1, 0, 0).textContent()) ?? "").endsWith("AI の勧め") && ((await opt(T1, 0, 1).textContent()) ?? "").endsWith("秘書の勧め"), await opt(T1, 0, 1).textContent());
  check("1. 秘書が足した選択肢が最後に出る", (await opt(T1, 1, 3).textContent()) === "エ知人に頼む秘書が足した選択肢秘書の勧め", await opt(T1, 1, 3).textContent());
  check("1. 同じ案を、別の枠では出さない", (await th(T1).locator(".clone-draft").count()) === 0);
  check("1. 秘書の訳が出る", ((await th(T1).locator(".decisions-advice").textContent()) ?? "").includes(`秘書の訳: ${WHY}`));
  check("1. 秘書の案のとおりに、1回で送れる", (await send(T1).textContent()) === "秘書の勧めのとおり送る" && (await sum(T1)) === "1.毎日を軽くする 2.知人に頼む", `${await send(T1).textContent()} ${await sum(T1)}`);
  await th(T1).scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SP}/sg1625-pc.png` });
  await send(T1).click();
  await waitFor(() => rejectText(T1.id) && draftStatus(D1) !== "pending");
  check("1. 足した選択肢も、意味が AI に届く", (rejectText(T1.id) ?? "").includes("2. 写真を撮り直すか → エ「知人に頼む」で進める"), String(rejectText(T1.id)));
  check("1. 案は「そのまま」と数える", draftStatus(D1) === "used", draftStatus(D1));

  // 2. 案を消す
  await listSettled(p);
  await opt(T2, 1, 3).click();
  check("2. 足した選択肢を押せる", (await send(T2).textContent()) === "あと1つ選んでください", await send(T2).textContent());
  await th(T2).getByRole("button", { name: "秘書の案を消す" }).click();
  await waitFor(() => draftStatus(D2) === "dismissed");
  await th(T2).locator(".decisions-advice").waitFor({ state: "detached", timeout: 5_000 });
  check("2. 1回押すと消える。足した選択肢も消える", draftStatus(D2) === "dismissed" && (await th(T2).locator(".decision").nth(1).locator(".decision-option").count()) === 3);
  check("2. 報告した AI の勧めに戻る", (await send(T2).textContent()) === "勧めのとおり送る" && (await sum(T2)) === "1.小さな力で動かす 2.今の写真で出す", await sum(T2));
  check("2. 報告は人間の番のまま", rejectText(T2.id) === null && !!statusOf(T2.id).reported_at);

  // 3. 案と違う物を押しても、訳を聞かない
  await listSettled(p);
  check("3. 2人の勧めが同じ時は、1つの札で出す", ((await opt(T3, 0, 0).textContent()) ?? "").endsWith("AI と秘書の勧め") && (await send(T3).textContent()) === "勧めのとおり送る", await opt(T3, 0, 0).textContent());
  await opt(T3, 0, 1).click();
  await opt(T3, 1, 1).click();
  await send(T3).click();
  await waitFor(() => rejectText(T3.id) && draftStatus(D3) !== "pending");
  await p.waitForTimeout(800);
  check("3. 案と違っても、一言の訳の欄を出さない", draftStatus(D3) === "other" && (await p.locator(".draft-reason").count()) === 0, draftStatus(D3));

  // 4. 決める事の無い報告の案も、消せる
  await listSettled(p);
  check("4. 決める事の無い報告は、前のとおり枠で出す", (await th(T4).locator(".clone-draft").count()) === 1);
  await th(T4).getByRole("button", { name: "案を消す" }).click();
  await th(T4).locator(".clone-draft").waitFor({ state: "detached", timeout: 5_000 });
  check("4. 案だけが消え、報告は残る", draftStatus(D4) === "dismissed" && (await th(T4).getByRole("button", { name: "完了にする" }).count()) === 1);
  await p.reload();
  await th(T4).locator(".ai-options").first().waitFor({ timeout: 15_000 });
  check("4. 読み直しても戻らない", (await th(T4).locator(".clone-draft").count()) === 0 && (await th(T2).locator(".decisions-advice").count()) === 0);

  // 5. 開いたままの窓に、後から案が出る
  await p.goto(`${B}/tasks/${T5.id}`);
  const panel = p.locator(".detail-question.report");
  await panel.locator(".decision").first().waitFor({ timeout: 15_000 });
  check("5. 案が届く前は、選択肢だけ", (await panel.locator(".decisions-advice").count()) === 0 && (await panel.locator(".decision-option").count()) === 2);
  const D5 = draft(T5, picksBody([2], [{ no: 0, option: "2つとも載せる" }], "1ウ"));
  await panel.locator(".decisions-advice").waitFor({ timeout: 25_000 });
  check("5. 窓を開いたままで、案が出る", (await panel.locator(".decision-option").count()) === 3);
  await panel.locator(".decision-option").nth(2).click();
  await waitFor(() => rejectText(T5.id) && draftStatus(D5) !== "pending");
  check("5. 1つだけの時は、足した選択肢を押すだけで届く", (rejectText(T5.id) ?? "").startsWith("🔙 差し戻し: 1ウ\n") && draftStatus(D5) === "used", String(rejectText(T5.id)));
  await pc.close();

  // 6. スマホ
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/ai`);
  const mt = m.locator(`#ai-thread-${T6.id}`);
  await mt.locator(".decisions-advice").waitFor({ timeout: 15_000 });
  await listSettled(m);
  await mt.locator(".decision-option").first().scrollIntoViewIfNeeded();
  const small = await mt.evaluate((el) => [...el.querySelectorAll(".decisions button")].filter((b) => b.getBoundingClientRect().height < 43.5).map((b) => b.textContent));
  check("6. 押す所は、どれも高さ44px 以上", small.length === 0, small.join(" / "));
  check("6. 横に動かない", (await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await m.screenshot({ path: `${SP}/sg1625-phone.png` });
  await mt.locator(".decisions-send").tap();
  await waitFor(() => rejectText(T6.id) && draftStatus(D6) !== "pending");
  check("6. スマホで、秘書の案のとおりに1回で返せる", (rejectText(T6.id) ?? "").startsWith("🔙 差し戻し: 1ア 2エ\n") && draftStatus(D6) === "used", String(rejectText(T6.id)));
  await phone.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
