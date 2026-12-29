import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1758(#1632・#1638・#1639 を引き継ぐ): 報告と質問の全文と返事を、PC は右のコメントの欄、スマホは下からせり上がる面に出す。
// 前は窓の左の上(スマホは一番上)に全文を出し、長い質問が説明を下へ押し出していた。
// 確かめる事: スマホは説明が見えて始まる・押すと全文と選択肢が出る・閉じると元の所に戻る・書きかけと選びかけが残る・次へで続ける時は開いて始まる・
// 文の中の番号から別のタスクを開いて戻ると、読んでいた所から続く・答えた後は面もボタンも消える・全文は1か所だけ・PC は説明が左の上に残り、返事がいつも見える・タスクのページは流れの中に出す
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
const TABLE = ["| いつ | する事 | かかる時間 |", "|---|---|---|", ...Array.from({ length: 8 }, (_, i) => `| 1/${i + 4} | 表の${i + 1}行目を片付ける | 1時間 |`)].join("\n");
const LAST = "ここが報告の最後の行です。";
const REPORT = `## 何の話か\n長い報告です。\n\n${TABLE}\n\n${LONG}\n\n## あなたの分\n${LAST}`;
const HEAD = { ask: "見出しは、どちらにするか", options: ["短い方", "長い方"], recommended: "短い方", recommended_reason: "読みやすいため" };
const PHOTO = { ask: "写真を替えるか", options: ["今のまま", "撮り直す", "外す"], recommended: "今のまま", recommended_reason: "後で替えられるため" };
const DESC = "これは説明の頭の行です。\n\nここまでが、いつも見えてほしい所です。";
async function reported(title, decisions, report = REPORT) {
  const t = (await req("POST", "/api/tasks", { title, description: DESC, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, true);
  const r = await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report, ...(decisions ? { decisions } : {}) }, true);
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
const T1 = await reported("AS1758 決める事なし");
const T2 = await reported("AS1758 2つ決める", [HEAD, PHOTO]);
const T3 = await reported("AS1758 文で返す");
const T4 = await reported("AS1758 勧めなし", [{ ask: "色", options: ["赤", "青"] }]);
const T5 = await reported("AS1758 5つ決める", ["色", "字の大きさ", "並び", "写真", "題名"].map((ask) => ({ ask, options: ["今のまま", "替える"], recommended: "今のまま", recommended_reason: "慣れているため" })));
const T6 = await reported("AS1758 高さを測る", [HEAD, PHOTO]);
const T7 = await reported("AS1758 PC で完了にする");
const T8 = await reported("AS1758 番号を含む報告", undefined, REPORT.replace(LAST, `#${T4.seq} を先に決めます。\n\n${LONG}\n\n${LAST}`));
async function asking(title, texts) {
  const t = (await req("POST", "/api/tasks", { title, description: DESC, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  for (const text of texts) await req("POST", "/api/questions", { taskId: t.id, text: `${LONG}\n\n${text}`, options: ["朝", "夕方"] }, true);
  return t;
}
const Q = await asking("AS1758 質問", ["会議はいつにしますか"]);
const Q2 = await asking("AS1758 質問が2つ", ["会議はいつにしますか", "写真はいつ撮りますか"]);
const answers = (id) => db.prepare("SELECT answer FROM questions WHERE task_id = ? ORDER BY id").all(id).map((r) => r.answer);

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
const show = async (p, t, queue, moved) => {
  if (await p.locator(".modal-overlay").count()) {
    await p.locator(".task-modal .modal-close").click();
    await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 });
  }
  await p.evaluate((detail) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail })), { id: t.id, queue: queue?.map((x) => x.id), moved });
  await p.locator(".task-modal .title-input").waitFor({ timeout: 10_000 });
};
/** 見える範囲にあり、真ん中を押すとその物に当たるか */
const reachable = (loc) =>
  loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return r.top >= 0 && r.bottom <= window.innerHeight + 0.5 && (at === el || el.contains(at));
  });
const PHONE = [{ width: 390, height: 844 }, { isMobile: true, hasTouch: true }];
const names = async (loc) => (await loc.locator("button").allTextContents()).join("|");
/** 画面の幅からはみ出した分 */
const over = (p) => p.evaluate(() => Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, ...[...document.querySelectorAll(".modal-overlay, .ask-sheet-body")].map((o) => o.scrollWidth - o.clientWidth)));
/** 全文の終わりの行が出ている数(同じ全文を2か所に出さない) */
const copies = (p, text) => p.evaluate((t) => [...document.querySelectorAll(".modal-overlay p, .modal-overlay li")].filter((el) => el.textContent.includes(t)).length, text);
try {
  const { ctx, p } = await open(...PHONE);
  const bar = p.locator(".ask-bar-open");
  const sheet = p.locator(".ask-sheet");
  const dock = p.locator(".ask-sheet-dock .reply-dock");
  const btn = (name) => dock.getByRole("button", { name });
  const isOpen = () => sheet.evaluate((el) => el.classList.contains("open"));
  // 開いた指の真下に「続けて依頼する」が来る。続けての押下は1.5秒だけ捨てる決まり(components/tapGuard.ts)なので、過ぎてから押す
  const raise = async () => {
    await bar.tap();
    await p.waitForTimeout(1600);
  };
  const lower = async () => {
    await sheet.locator(".ask-sheet-close").tap();
    await p.waitForTimeout(500);
  };
  const desc = p.locator(".task-modal .detail-cols").getByText("これは説明の頭の行です。").first();

  // 1. 決める事の無い報告
  await show(p, T1);
  await bar.waitFor({ timeout: 10_000 });
  check("1. 開いた時は、面を出さず、説明が見える", !(await isOpen()) && (await reachable(desc)));
  check("1. 下の帯は「報告を読む」だけ", (await names(p.locator(".ask-bar"))) === "📦 報告を読む", await names(p.locator(".ask-bar")));
  check("1. 帯は、押すと当たり、高さ44px 以上", (await reachable(bar)) && (await bar.boundingBox()).height >= 43.5);
  await p.screenshot({ path: `${SP}/as1758-closed.png` });
  await p.evaluate(() => (document.querySelector(".modal-overlay").scrollTop = 99999));
  await p.waitForTimeout(300);
  const gap = await p.evaluate(() => document.querySelector(".ask-bar").getBoundingClientRect().top - document.querySelector(".task-modal .danger-zone").getBoundingClientRect().bottom);
  check("1. 窓の終わりは、下の帯に隠れない", gap >= 0, String(gap));
  const before = await p.evaluate(() => (document.querySelector(".modal-overlay").scrollTop = 120));
  await p.waitForTimeout(200);
  await raise();
  await lower();
  await bar.tap();
  await p.waitForTimeout(400);
  await btn("続けて依頼する").tap();
  await p.waitForTimeout(200);
  check("1. 開いた指で続けて押しても、下に来た物は押されない", (await dock.locator(".question-free").count()) === 0);
  await p.waitForTimeout(1500);
  check("1. 押すと、全文の面が開く", (await isOpen()) && (await sheet.getByText("長い報告です。").count()) === 1);
  const box = await sheet.boundingBox();
  check("1. 面は、上の帯の下から画面の端まで", box.y > 20 && box.y < 844 * 0.25 && Math.abs(box.y + box.height - 844) <= 1, JSON.stringify(box));
  check("1. 上の帯の × と面が重ならず、押せる", await reachable(p.locator(".task-modal .modal-close")));
  check("1. 返事は、よく押す2つと「ほか」だけの1行", (await names(dock)) === "完了にする|続けて依頼する|ほか ▴" && (await dock.boundingBox()).height <= 80, await names(dock));
  check("1. 報告の最後の行まであり、1か所だけに出る", (await copies(p, LAST)) === 1, String(await copies(p, LAST)));
  const table = await sheet.evaluate((el) => ({ rows: el.querySelectorAll("table tr").length, raw: (el.innerText.match(/^\s*\|.*$/gm) ?? []).length }));
  check("1. 表は、表のまま出る", table.rows >= 9 && table.raw === 0, JSON.stringify(table));
  await sheet.locator(".ask-sheet-body").evaluate((el) => (el.scrollTop = 1500));
  await p.waitForTimeout(200);
  check("1. 読み進めても、同じ所で押せる", (await reachable(btn("完了にする"))) && (await reachable(btn("続けて依頼する"))));
  await p.screenshot({ path: `${SP}/as1758-open.png` });
  await sheet.locator(".ask-sheet-body").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await p.waitForTimeout(200);
  const end = await sheet.evaluate((el, t) => {
    const tail = [...el.querySelectorAll("p")].filter((x) => x.textContent.includes(t)).pop();
    return el.querySelector(".ask-sheet-dock").getBoundingClientRect().top - tail.getBoundingClientRect().bottom;
  }, LAST);
  check("1. 最後の行は、返事の欄に隠れない", end >= 0, String(end));
  const small = await sheet.evaluate((el) => [...el.querySelectorAll(".ask-sheet-close, .ask-sheet-dock button")].filter((b) => b.getBoundingClientRect().height < 43.5).map((b) => b.textContent));
  check("1. 押す所は高さ44px 以上", small.length === 0, small.join("/"));
  check("1. 横に動かない", (await over(p)) <= 0, String(await over(p)));
  await btn("ほか").tap();
  check("1. 「ほか」で、4つとも出る", (await btn("自分で続ける").count()) === 1 && (await btn("取り下げる").count()) === 1);
  await btn("たたむ").tap();
  await lower();
  const after = await p.evaluate(() => document.querySelector(".modal-overlay").scrollTop);
  check("1. 閉じると、読んでいた所に戻る", !(await isOpen()) && Math.abs(after - before) < 3, `${before} → ${after}`);
  // 書きかけは、面を閉じても、窓を閉じて開き直しても残る
  await raise();
  await btn("続けて依頼する").tap();
  await dock.locator(".question-free input:not([type=file])").fill("色を青にして");
  await lower();
  await raise();
  check("1. 書きかけの文は、面を閉じても残る", (await dock.locator(".question-free input:not([type=file])").inputValue()) === "色を青にして");
  await show(p, T3);
  await bar.waitFor({ timeout: 10_000 });
  await raise();
  check("1. 別の報告には、書きかけを出さない", (await dock.locator(".question-free input:not([type=file])").count()) === 0 || (await dock.locator(".question-free input:not([type=file])").inputValue()) === "");
  await show(p, T1);
  await bar.waitFor({ timeout: 10_000 });
  await raise();
  await btn("ほか").tap();
  check("1. 書きかけの文は、窓を閉じて開き直しても残る", (await dock.locator(".question-free input:not([type=file])").inputValue()) === "色を青にして");
  await dock.locator(".question-free input:not([type=file])").fill("");
  await btn("完了にする").tap();
  await waitFor(() => statusOf(T1.id) === "done");
  check("1. 面から、そのまま完了にできる", statusOf(T1.id) === "done");
  await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
  check("1. 窓が閉じると、面も帯も消える", (await sheet.count()) === 0 && (await bar.count()) === 0);

  // 2. 決める事のある報告。選びかけは残り、4秒の間は取り消せる
  await show(p, T2);
  await bar.waitFor({ timeout: 10_000 });
  await raise();
  check("2. 畳んだ時は、勧めのとおり送るボタンと「選ぶ」", (await names(dock)) === "勧めのとおり送る|選ぶ ▴", await names(dock));
  await btn("選ぶ").tap();
  await dock.locator(".decision").first().waitFor();
  check("2. 開いても、報告が見える所を残す", (await dock.boundingBox()).y >= 844 * 0.3, String((await dock.boundingBox()).y));
  await dock.locator(".decision").nth(0).locator(".decision-option").nth(1).tap();
  await dock.locator(".decision").nth(1).locator(".decision-option").nth(2).scrollIntoViewIfNeeded();
  await dock.locator(".decision").nth(1).locator(".decision-option").nth(2).tap();
  await btn("たたむ").tap();
  await lower();
  await raise();
  check("2. 選びかけの物は、面を閉じても残る", (await dock.locator(".decisions-sum").innerText()).replace(/\s+/g, " ") === "1. 見出しは、どちらにするか → 長い方 2. 写真を替えるか → 外す", await dock.locator(".decisions-sum").innerText());
  await dock.locator(".decisions-send").tap();
  await dock.locator(".decisions.held").waitFor({ timeout: 2_000 });
  check("2. 取り消せる4秒の間も、同じ所に出る", (await reachable(btn("取り消す"))) && rejectText(T2.id) === null);
  await waitFor(() => rejectText(T2.id));
  check("2. 届く", (rejectText(T2.id) ?? "").startsWith("🔙 差し戻し: 1イ 2ウ\n"), String(rejectText(T2.id)));
  await bar.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  check("2. 返した後は、面も帯も消え、窓に戻る", (await sheet.count()) === 0 && (await bar.count()) === 0 && (await p.locator(".task-modal").count()) === 1);
  check("2. 後ろの窓は、また押せる", (await p.locator(".detail-cols[inert]").count()) === 0 && (await p.locator(".modal-overlay.ask-open").count()) === 0);

  // 3. 文で返す。書く欄はキーボードの上へ動く
  await show(p, T3);
  await bar.waitFor({ timeout: 10_000 });
  await raise();
  await btn("続けて依頼する").tap();
  const input = dock.locator(".question-free input:not([type=file])");
  await input.waitFor({ timeout: 5_000 });
  check("3. 押すと、書く欄が開いて書き始められる", await input.evaluate((el) => el === document.activeElement));
  await p.evaluate(() => document.documentElement.style.setProperty("--kb-inset", "300px"));
  await p.waitForTimeout(300);
  const up = await dock.boundingBox();
  check("3. キーボードの高さだけ、上へ動く", up.y + up.height <= 545 && up.y >= 0, JSON.stringify(up));
  await p.evaluate(() => document.documentElement.style.setProperty("--kb-inset", "0px"));
  await input.fill("色を青にして");
  await dock.locator(".question-free").getByRole("button", { name: "送る" }).tap();
  await waitFor(() => rejectText(T3.id));
  check("3. 文で返せる", rejectText(T3.id) === "🔙 差し戻し: 色を青にして", String(rejectText(T3.id)));

  // 4. 質問。答えた後は、質問と答えがコメントの並びに残る
  await show(p, Q);
  await bar.waitFor({ timeout: 10_000 });
  check("4. 質問は「質問に答える」を出し、説明が見える", (await bar.textContent()) === "❓ 質問に答える" && (await reachable(desc)), await bar.textContent());
  await raise();
  await dock.locator(".question-option", { hasText: "夕方" }).tap();
  await dock.locator(".question-option", { hasText: "夕方" }).tap();
  await waitFor(() => answers(Q.id)[0]);
  check("4. 面から答えられる", answers(Q.id)[0] === "夕方", String(answers(Q.id)[0]));
  await bar.waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  check("4. 答えた後は、面も帯も消える", (await sheet.count()) === 0 && (await bar.count()) === 0);
  const card = p.locator(".task-modal .comment-card", { hasText: "夕方" }).first();
  await card.waitFor({ timeout: 10_000 }).catch(() => {});
  check("4. 質問と答えが、コメントの並びに残る", (await card.count()) === 1);

  // 5. 質問が2件。上から順に答える
  await show(p, Q2);
  await bar.waitFor({ timeout: 10_000 });
  await waitFor(async () => (await bar.textContent()) === "❓ 質問に答える(2件)");
  check("5. 2件ある時は、件数を添える", (await bar.textContent()) === "❓ 質問に答える(2件)", await bar.textContent());
  await raise();
  await dock.locator(".question-option", { hasText: "朝" }).tap();
  await dock.locator(".question-option", { hasText: "朝" }).tap();
  await waitFor(() => answers(Q2.id).some(Boolean));
  await waitFor(async () => (await p.locator(".ask-sheet .question-text").count()) === 1);
  check("5. 1件に答えると、面は開いたまま、残りの1件になる", (await isOpen()) && answers(Q2.id).filter(Boolean).length === 1);

  // 6. 続けて片付ける: 次へで移ると、開いた形で始まる。一覧から開くと、説明から
  await show(p, T4, [T4, T5, T6]);
  await bar.waitFor({ timeout: 10_000 });
  check("6. 一覧から開くと、閉じて始まる", !(await isOpen()));
  await raise();
  await p.locator(".task-modal .modal-nav .btn", { hasText: "次へ" }).tap();
  await p.locator(".ask-sheet .decisions-send").waitFor({ timeout: 10_000 });
  check("6. 面を開いたまま「次へ」で移れ、次も開いて始まる", (await isOpen()) && (await dock.locator(".decisions-sum li").count()) === 5);
  await lower();
  await p.locator(".task-modal .modal-nav .btn", { hasText: "次へ" }).tap();
  await p.waitForTimeout(900);
  check("6. 閉じて移っても、次は開いて始まる", await isOpen());

  // 6b. 文の中の番号から別のタスクを開いて戻ると、面が開いたまま、読んでいた所から続く
  const sheetY = () => p.locator(".ask-sheet-body").evaluate((el) => Math.round(el.scrollTop));
  const viaRef = async (page, scope, press) => {
    const ref = page.locator(`${scope} .task-ref`, { hasText: `#${T4.seq}` }).first();
    await ref.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(400);
    await press(ref);
    const go = page.getByRole("button", { name: "タスクを開く" });
    await go.waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    await press(go);
    await page.waitForFunction((t) => document.querySelector(".task-modal .title-input")?.value === t, "AS1758 勧めなし", { timeout: 10_000 });
    await page.waitForTimeout(1600);
  };
  await show(p, T8);
  await raise();
  await viaRef(p, ".ask-sheet", (loc) => loc.tap());
  check("6b. 番号から開いた先は、説明から始まる", !(await isOpen()) && (await reachable(desc)));
  await p.getByRole("button", { name: "元のタスクへ戻る" }).tap();
  await p.locator(".ask-sheet.open").waitFor({ timeout: 10_000 }).catch(() => {});
  await waitFor(async () => (await sheetY()) > 300, 6_000);
  const seenRef = await p.locator(".ask-sheet .task-ref", { hasText: `#${T4.seq}` }).first().evaluate((el) => el.getBoundingClientRect().top);
  check("6b. 戻ると、面が開いたまま、押した番号が見える", (await isOpen()) && seenRef > 50 && seenRef < 760, `${await sheetY()} / ${seenRef}`);
  await lower();
  await p.getByRole("button", { name: "閉じる", exact: true }).first().tap();
  await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 });
  await show(p, T8);
  check("6b. 一覧から開き直すと、また説明から始まる", !(await isOpen()));
  await ctx.close();

  // 7. 返事の欄は、どの幅でも文字1行分の高さ(#1638)
  for (const [w, h] of [
    [320, 568],
    [375, 667],
    [430, 932],
  ]) {
    const { ctx: c7, p: p7 } = await open({ width: w, height: h }, { isMobile: true, hasTouch: true });
    const cdp = await c7.newCDPSession(p7);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
    const d7 = p7.locator(".ask-sheet-dock .reply-dock");
    const heights = () => d7.evaluate((el) => ({ dock: Math.round(el.getBoundingClientRect().height), buttons: [...el.querySelectorAll("button")].map((b) => Math.round(b.getBoundingClientRect().height)) }));
    await show(p7, T6, [T6, T5], true);
    await d7.locator(".decisions-send").waitFor({ timeout: 10_000 });
    const two = await heights();
    check(`7. 幅${w}: 決める事が2つの報告も、ボタンは1行分の高さ`, two.buttons.every((x) => x >= 44 && x <= 48), JSON.stringify(two));
    check(`7. 幅${w}: 横に動かない`, (await over(p7)) <= 0, String(await over(p7)));
    const body7 = await p7.locator(".ask-sheet-body").boundingBox();
    // 送る物の並び(#1788)が2行入る。いちばん低い窓でだけ、半分を少し切ってよい
    check(`7. 幅${w}: 全文を読む所が、画面の${h < 600 ? "44%" : "半分"}より広い`, body7.height >= h * (h < 600 ? 0.44 : 0.5), JSON.stringify(body7));
    await d7.locator(".decisions-send").tap();
    await d7.locator(".decisions.held").waitFor({ timeout: 3_000 });
    const held = await heights();
    check(`7. 幅${w}: 取り消せる4秒の間も、低いまま`, held.dock <= 160, JSON.stringify(held));
    await d7.getByRole("button", { name: "取り消す" }).tap();
    await c7.close();
  }

  // 8. PC: 説明は左の上のまま。全文と返事は右
  const pc = await open({ width: 1280, height: 800 }, {});
  const side = pc.p.locator(".task-modal .side-dock .reply-dock");
  await show(pc.p, T4);
  await side.waitFor({ timeout: 10_000 });
  const pcDesc = pc.p.locator(".task-modal .detail-cols").getByText("これは説明の頭の行です。").first();
  check("8. PC: 開いてすぐ、左に説明が見える", await reachable(pcDesc));
  check("8. PC: スマホの面と帯は出ない", (await pc.p.locator(".ask-sheet, .ask-bar").count()) === 0);
  const where = await pc.p.evaluate(() => {
    const d = document.querySelector(".task-modal .side-dock").getBoundingClientRect();
    const f = document.querySelector(".task-modal .ask-here").getBoundingClientRect();
    return { dock: d.x, full: f.x, half: document.querySelector(".task-modal").getBoundingClientRect().x + document.querySelector(".task-modal").getBoundingClientRect().width / 2 };
  });
  check("8. PC: 全文も返事も、右の欄にある", where.dock >= where.half - 80 && where.full >= where.half - 80, JSON.stringify(where));
  check("8. PC: 全文は、1か所だけに出る", (await copies(pc.p, LAST)) === 1, String(await copies(pc.p, LAST)));
  await pc.p.locator(".task-modal .activity-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await pc.p.waitForTimeout(200);
  check("8. PC: コメントの終わりまで送っても、返事が見えて押せる", await reachable(side.locator(".decision-option").first()));
  await pc.p.screenshot({ path: `${SP}/as1758-pc.png` });
  await side.getByRole("button", { name: "全文の頭へ" }).click();
  await waitFor(async () => (await pc.p.locator(".task-modal .activity-scroll").evaluate((el) => el.scrollTop)) === 0, 4_000);
  check("8. PC: 「全文の頭へ」で、報告の頭に戻る", (await pc.p.locator(".task-modal .activity-scroll").evaluate((el) => el.scrollTop)) === 0);
  await show(pc.p, T8);
  await side.waitFor({ timeout: 10_000 });
  await viaRef(pc.p, ".activity-scroll", (loc) => loc.click());
  await pc.p.getByRole("button", { name: "元のタスクへ戻る" }).click();
  await waitFor(async () => (await pc.p.locator(".task-modal .activity-scroll").evaluate((el) => el.scrollTop)) > 300, 6_000);
  const pcRef = await pc.p.locator(".activity-scroll .task-ref", { hasText: `#${T4.seq}` }).first().evaluate((el) => el.getBoundingClientRect().top);
  check("8. PC: 番号から開いて戻ると、右の欄で読んでいた所から続く", pcRef > 100 && pcRef < 700, String(pcRef));
  await show(pc.p, T7);
  await side.waitFor({ timeout: 10_000 });
  check("8. PC: 決める事の無い報告は、4つを1行に並べる", (await side.locator(".question-option").allTextContents()).join("/") === "完了にする/続けて依頼する/自分で続ける/取り下げる", (await side.locator(".question-option").allTextContents()).join("/"));
  await side.getByRole("button", { name: "完了にする" }).click();
  await waitFor(() => statusOf(T7.id) === "done");
  check("8. PC: 右の欄から、完了にできる", statusOf(T7.id) === "done");
  await pc.ctx.close();

  // 9. タスクのページ(窓でない所): 流れの中に出し、頭に案内を置く
  const pg = await open(...PHONE);
  await pg.p.goto(`${B}/tasks/${T4.id}`);
  await pg.p.locator(".ask-jump .btn").waitFor({ timeout: 10_000 });
  check("9. ページ: 頭に案内があり、全文は1か所", (await pg.p.locator(".detail-question.report").count()) === 1 && (await pg.p.locator(".ask-sheet, .reply-dock").count()) === 0);
  // 開いてすぐ押す。画面のずれを直す 1px の送り(ViewportHeal。開いて 0.3秒と1秒)が、移動を途中で止めない
  const topOf = () => pg.p.locator(".ask-here").evaluate((el) => el.getBoundingClientRect().top);
  await pg.p.locator(".ask-jump .btn").tap();
  await waitFor(async () => (await topOf()) < 400, 4_000);
  await pg.p.waitForTimeout(1_200);
  const top = await topOf();
  check("9. ページ: 開いてすぐ押しても、報告の頭へ移る", top >= -5 && top < 400, String(top));
  await pg.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 300));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
