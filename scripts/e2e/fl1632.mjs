import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1632: スマホの窓で、報告と質問への返事を画面の下に浮かせる。長い報告を読んだ後、返す所まで送り直していた。
// 確かめる事: 読み進めても押せる・畳む/開く・選びかけは畳んでも残る・4秒の取り消しも下に出る・書く欄を開いて返せる・
// 質問にも答えられる・窓の終わりを隠さない・キーボードの上へ動く・PC では前のとおり流れの中に出す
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
const LONG = Array.from({ length: 70 }, (_, i) => `${i + 1}つ目の段落です。報告の中身が続きます。`).join("\n\n");
const REPORT = `## 何の話か\n長い報告です。\n\n${LONG}\n\n## あなたの分\n下から選んでください。`;
const HEAD = { ask: "見出しは、どちらにするか", options: ["短い方", "長い方"], recommended: "短い方", recommended_reason: "読みやすいため" };
const PHOTO = { ask: "写真を替えるか", options: ["今のまま", "撮り直す", "外す"], recommended: "今のまま", recommended_reason: "後で替えられるため" };
async function reported(title, decisions) {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, true);
  const r = await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: REPORT, ...(decisions ? { decisions } : {}) }, true);
  if (r.status !== 200) throw new Error(JSON.stringify(r));
  return t;
}
const rejectText = (id) => {
  const r = db.prepare("SELECT detail FROM activity_log WHERE task_id = ? AND action = 'comment' AND json_extract(detail, '$.kind') = 'reject' ORDER BY id DESC LIMIT 1").get(id);
  return r ? JSON.parse(r.detail).text : null;
};
const statusOf = (id) => db.prepare("SELECT status FROM tasks WHERE id = ?").get(id).status;
const waitFor = async (fn, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((ok) => setTimeout(ok, 150));
  }
};
const T1 = await reported("FL1632 決める事なし");
const T2 = await reported("FL1632 2つ決める", [HEAD, PHOTO]);
const T3 = await reported("FL1632 文で返す");
const T4 = await reported("FL1632 勧めなし", [{ ask: "色", options: ["赤", "青"] }]);
const T6 = await reported("FL1638 2つ決める", [HEAD, PHOTO]);
const T5 = await reported("FL1638 5つ決める", ["色", "字の大きさ", "並び", "写真", "題名"].map((ask) => ({ ask, options: ["今のまま", "替える"], recommended: "今のまま", recommended_reason: "慣れているため" })));
const Q = (await req("POST", "/api/tasks", { title: "FL1632 質問", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await req("POST", "/api/questions", { taskId: Q.id, text: `${LONG}\n\n会議はいつにしますか`, options: ["朝", "夕方"] }, true);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, extra) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/todo`);
  await p.waitForTimeout(700);
  return { ctx, p };
};
const show = async (p, t) => {
  if (await p.locator(".modal-overlay").count()) {
    await p.locator(".task-modal .modal-close").click();
    await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 });
  }
  await p.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), t.id);
  await p.locator(".task-modal .title-input").waitFor({ timeout: 10_000 });
};
const scrollTo = (p, y) =>
  p.evaluate((v) => {
    const o = document.querySelector(".modal-overlay");
    o.scrollTop = v === "end" ? o.scrollHeight : v;
    return o.scrollTop;
  }, y);
/** 見える範囲にあり、真ん中を押すとその物に当たるか */
const reachable = (loc) =>
  loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return r.top >= 0 && r.bottom <= window.innerHeight + 0.5 && (at === el || el.contains(at));
  });
try {
  const { ctx, p } = await open({ width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  const dock = p.locator(".reply-dock");
  const btn = (name) => dock.getByRole("button", { name });

  // 1. 決める事の無い報告
  await show(p, T1);
  await dock.waitFor({ timeout: 10_000 });
  check("1. 開いてすぐ、下に返事が出る", await reachable(btn("完了にする")));
  check("1. 畳んだ時は、よく押す2つと「ほか」だけ", (await dock.locator("button").allTextContents()).join("|") === "完了にする|続けて依頼する|ほか ▴", (await dock.locator("button").allTextContents()).join("|"));
  const h = (await dock.boundingBox()).height;
  check("1. 畳んだ欄は低い(報告を隠しすぎない)", h <= 80, String(h));
  await scrollTo(p, 1500);
  await p.waitForTimeout(200);
  check("1. 読み進めても、同じ所で押せる", (await reachable(btn("完了にする"))) && (await reachable(btn("続けて依頼する"))));
  await p.screenshot({ path: `${SP}/fl1632-closed.png` });
  const small = await dock.evaluate((el) => [...el.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().height < 43.5).map((b) => b.textContent));
  check("1. 押す所は高さ44px 以上", small.length === 0, small.join("/"));
  await scrollTo(p, "end");
  await p.waitForTimeout(300);
  const gap = await p.evaluate(() => document.querySelector(".reply-dock").getBoundingClientRect().top - document.querySelector(".task-modal .danger-zone").getBoundingClientRect().bottom);
  check("1. 窓の終わりは、下の欄に隠れない", gap >= 0, String(gap));
  await btn("ほか").tap();
  check("1. 開くと、4つとも出る", (await btn("自分で続ける").count()) === 1 && (await btn("取り下げる").count()) === 1);
  await btn("たたむ").tap();
  check("1. たたむと戻る", (await btn("取り下げる").count()) === 0);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("1. 横に動かない", overflow <= 0, String(overflow));
  const comment = p.locator(".task-modal .comment-box textarea").first();
  const seen = () => dock.evaluate((el) => getComputedStyle(el).visibility);
  await comment.tap();
  await p.waitForTimeout(200);
  check("1. ほかの欄に書いている間は、下の欄を隠す", (await seen()) === "hidden", await seen());
  await comment.evaluate((el) => el.blur());
  await p.waitForTimeout(700);
  check("1. 書き終えると、下の欄が戻る", (await seen()) === "visible" && (await reachable(btn("完了にする"))), await seen());
  await btn("完了にする").tap();
  await waitFor(() => statusOf(T1.id) === "done");
  check("1. 読んだ所から、そのまま完了にできる", statusOf(T1.id) === "done");
  await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
  check("1. 窓が閉じると、下の欄も消える", (await dock.count()) === 0);

  // 2. 決める事のある報告
  await show(p, T2);
  await dock.waitFor({ timeout: 10_000 });
  await scrollTo(p, 1500);
  check("2. 畳んだ時は、勧めのとおり送るボタンだけ", (await dock.locator("button").allTextContents()).join("|") === "勧めのとおり送る: 1ア 2ア|選ぶ ▴", (await dock.locator("button").allTextContents()).join("|"));
  await btn("選ぶ").tap();
  await dock.locator(".decision").first().waitFor();
  const box = await dock.boundingBox();
  check("2. 開いても、報告が見える所を残す", box.y >= 844 * 0.3, String(box.y));
  await p.screenshot({ path: `${SP}/fl1632-open.png` });
  await dock.locator(".decision").nth(0).locator(".decision-option").nth(1).tap();
  await dock.locator(".decision").nth(1).locator(".decision-option").nth(2).scrollIntoViewIfNeeded();
  await dock.locator(".decision").nth(1).locator(".decision-option").nth(2).tap();
  await btn("たたむ").tap();
  check("2. 選びかけの物は、畳んでも残る", (await dock.locator(".decisions-send").textContent()) === "送る: 1イ 2ウ", await dock.locator(".decisions-send").textContent());
  await dock.locator(".decisions-send").tap();
  await dock.locator(".decisions.held").waitFor({ timeout: 2_000 });
  check("2. 取り消せる4秒の間も、下に出る", (await reachable(btn("取り消す"))) && rejectText(T2.id) === null);
  await waitFor(() => rejectText(T2.id));
  check("2. 届く", (rejectText(T2.id) ?? "").startsWith("🔙 差し戻し: 1イ 2ウ\n"), String(rejectText(T2.id)));
  await dock.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  check("2. 返した後は、下の欄が消える", (await dock.count()) === 0);

  // 3. 文で返す。書く欄はキーボードの上へ動く
  await show(p, T3);
  await dock.waitFor({ timeout: 10_000 });
  await scrollTo(p, 1500);
  await btn("続けて依頼する").tap();
  const input = dock.locator(".question-free input");
  await input.waitFor({ timeout: 5_000 });
  check("3. 押すと、書く欄が開いて書き始められる", await input.evaluate((el) => el === document.activeElement));
  const at = await p.evaluate(() => document.querySelector(".modal-overlay").scrollTop);
  await p.waitForTimeout(900);
  check("3. 書き始めても、読んでいた所は動かない", Math.abs((await p.evaluate(() => document.querySelector(".modal-overlay").scrollTop)) - at) < 5);
  await p.evaluate(() => document.documentElement.style.setProperty("--kb-inset", "300px"));
  const up = await dock.boundingBox();
  check("3. キーボードの高さだけ、上へ動く", Math.abs(up.y + up.height - 544) <= 1 && up.y >= 0, JSON.stringify(up));
  await p.evaluate(() => document.documentElement.style.setProperty("--kb-inset", "0px"));
  await input.fill("色を青にして");
  await btn("たたむ").tap();
  await btn("ほか").tap();
  check("3. 書きかけの文は、畳んでも残る", (await input.inputValue()) === "色を青にして");
  await dock.locator(".question-free").getByRole("button", { name: "送る" }).tap();
  await waitFor(() => rejectText(T3.id));
  check("3. 文で返せる", rejectText(T3.id) === "🔙 差し戻し: 色を青にして", String(rejectText(T3.id)));

  // 4. 勧めの無い報告は、「選ぶ」だけ
  await show(p, T4);
  await dock.waitFor({ timeout: 10_000 });
  check("4. 勧めが無い時は「選ぶ」だけを広く出す", (await dock.locator("button").allTextContents()).join("|") === "選ぶ ▴" && (await btn("選ぶ").boundingBox()).width > 300);

  // 5. 質問
  await show(p, Q);
  await dock.waitFor({ timeout: 10_000 });
  await scrollTo(p, 1200);
  check("5. 質問は「答える」を出す", (await dock.locator("button").allTextContents()).join("|") === "答える ▴" && (await reachable(btn("答える"))));
  await btn("答える").tap();
  await dock.locator(".question-option", { hasText: "夕方" }).tap();
  await dock.locator(".question-option", { hasText: "夕方" }).tap();
  const answered = await waitFor(() => db.prepare("SELECT answer FROM questions WHERE task_id = ?").get(Q.id).answer);
  check("5. 読んだ所から答えられる", answered === "夕方", String(answered));
  await dock.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  check("5. 答えた後は、下の欄が消える", (await dock.count()) === 0);
  await ctx.close();

  // 7. 畳んだ欄は、どの形でも文字1行分の高さ(#1638。「勧めのとおり送る」だけ、高さが200px になっていた)
  for (const [w, h] of [
    [320, 568],
    [375, 667],
    [393, 852],
    [430, 932],
  ]) {
    const { ctx: c7, p: p7 } = await open({ width: w, height: h }, { isMobile: true, hasTouch: true });
    // iPhone の下の帯(34px)がある画面として測る
    const cdp = await c7.newCDPSession(p7);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
    const d7 = p7.locator(".reply-dock");
    const heights = () => d7.evaluate((el) => ({ dock: Math.round(el.getBoundingClientRect().height), buttons: [...el.querySelectorAll("button")].map((b) => Math.round(b.getBoundingClientRect().height)) }));
    await show(p7, T6);
    await d7.locator(".decisions-send").waitFor({ timeout: 10_000 });
    const two = await heights();
    check(`7. 幅${w}: 決める事が2つの報告も、ボタンは1行分の高さ`, two.buttons.every((x) => x >= 44 && x <= 48), JSON.stringify(two));
    check(`7. 幅${w}: 畳んだ欄は、下の安全な余白を入れて100px まで`, two.dock <= 100 && two.dock >= 44 + 8 + 34, JSON.stringify(two));
    if (w === 393) await p7.screenshot({ path: `${SP}/fl1638-closed.png` });
    await show(p7, T5);
    await d7.locator(".decisions-send").waitFor({ timeout: 10_000 });
    const five = await heights();
    check(`7. 幅${w}: 文が長い時だけ、折り返しの分だけ伸びる`, five.buttons.every((x) => x >= 44 && x <= (w === 320 ? 72 : 60)), JSON.stringify(five));
    // 送る前に待つ4秒の間
    await show(p7, T6);
    await d7.locator(".decisions-send").tap();
    await d7.locator(".decisions.held").waitFor({ timeout: 3_000 });
    const held = await heights();
    check(`7. 幅${w}: 取り消せる4秒の間も、低いまま`, held.dock <= 160, JSON.stringify(held));
    if (w === 393) await p7.screenshot({ path: `${SP}/fl1638-held.png` });
    await d7.getByRole("button", { name: "取り消す" }).tap();
    // 開いた時
    await d7.getByRole("button", { name: "選ぶ" }).tap();
    await d7.locator(".decision").first().waitFor();
    const opened = await d7.locator(".decisions-send").evaluate((el) => Math.round(el.getBoundingClientRect().height));
    check(`7. 幅${w}: 開いた時の「送る」も、1行分の高さ`, opened >= 44 && opened <= 60, String(opened));
    await d7.getByRole("button", { name: "たたむ" }).tap();
    await c7.close();
  }

  // 6. PC は前のとおり
  const pc = await open({ width: 1280, height: 900 }, {});
  await show(pc.p, T4);
  await pc.p.locator(".detail-question.report .decision").first().waitFor({ timeout: 10_000 });
  check("6. PC では、報告の欄の中に出す", (await pc.p.locator(".reply-dock").count()) === 0 && (await pc.p.locator(".detail-question.report").getByRole("button", { name: "取り下げる" }).count()) === 1);
  await pc.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 300));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
