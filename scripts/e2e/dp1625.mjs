import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1625: AI の報告の「決める事」を、文を打たずに押して返す。
// 確かめる事: 題名の上に「何のため」が出る・決める事ごとに押すと下のボタンに短い返事が出る・送る前の4秒は取り消せる・
// 待つ間はほかの返し方を隠す・画面には短い返事だけ、データベースには意味も残る・決める事が1つなら1回で送る・
// 待つ間に画面を離れても届く・勧めのとおりは1回で送れる・タスクの窓でも同じ・一言を添えられる・
// 選択肢の無い報告は前のまま・スマホで横に動かず、押す所が小さすぎない・質問箱にも「何のため」が出る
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
const GROUND = { background: "名前が決まり、トップに置く言葉が要る", if_undecided: "ほかのページを作り始められない" };
const HEAD = { ...GROUND, ask: "見出しは、どちらにするか", options: ["小さな力で動かす", "毎日を軽くする"], recommended: "小さな力で動かす", recommended_reason: "名前の由来と合うため" };
const PHOTO = { ask: "写真を撮り直すか", options: ["今の写真で出す", "撮り直す", "写真を外す"] };
const PHOTO_REC = { ...PHOTO, recommended: "今の写真で出す", recommended_reason: "後から替えられるため" };
async function reported(title, decisions, purpose) {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, true);
  const r = await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: REPORT, ...(decisions ? { decisions } : {}), ...(purpose ? { purpose } : {}) }, true);
  if (r.status !== 200) throw new Error(JSON.stringify(r));
  return t;
}
const rejectText = (id) => {
  const r = db.prepare("SELECT detail FROM activity_log WHERE task_id = ? AND action = 'comment' AND json_extract(detail, '$.kind') = 'reject' ORDER BY id DESC LIMIT 1").get(id);
  return r ? JSON.parse(r.detail).text : null;
};
const rejects = (id) => db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE task_id = ? AND action = 'comment' AND json_extract(detail, '$.kind') = 'reject'").get(id).n;
const statusOf = (id) => db.prepare("SELECT status, reported_at FROM tasks WHERE id = ?").get(id);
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

const T1 = await reported("DP1625 2つ決める", [HEAD, PHOTO], "会社のページを春に公開するため");
const T2 = await reported("DP1625 1つ決める", [HEAD]);
const T3 = await reported("DP1625 全部に勧め", [HEAD, PHOTO_REC]);
const T4 = await reported("DP1625 選択肢なし");
const T5 = await reported("DP1625 窓で返す", [HEAD, PHOTO], "窓で確かめるため");
const T6 = await reported("DP1625 スマホ", [HEAD, PHOTO], "スマホで確かめるため");
const T7 = await reported("DP1625 要求が捨てられる", [HEAD]);
const T8 = await reported("DP1625 取り消して読み直す", [HEAD]);
const Q = (await req("POST", "/api/tasks", { title: "DP1625 質問", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
const qid = (await req("POST", "/api/questions", { taskId: Q.id, text: "会議はいつにしますか", options: ["朝", "夕方"], purpose: "引っ越しの日を決めるため" }, true)).json.question.id;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`pc: ${String(e)}`));
  await p.goto(`${B}/ai`);
  const th = (t) => p.locator(`#ai-thread-${t.id}`);
  const send = (t) => th(t).locator(".decisions-send");
  /** 送る物の並び(#1788)。記号でなく、選んだ文が出る */
  const sum = async (t) => (await th(t).locator(".decisions-sum li").allTextContents()).join(" ");
  const opt = (t, i, k) => th(t).locator(".decision").nth(i).locator(".decision-option").nth(k);

  // 1. 2つ決める報告
  await th(T1).locator(".decision").first().waitFor({ timeout: 15_000 });
  await listSettled(p);
  check("1. 題名の上に「何のため」が出る", ((await th(T1).locator(".purpose-line").textContent()) ?? "").includes("会社のページを春に公開するため"));
  const above = await th(T1).evaluate((el) => el.querySelector(".purpose-line").getBoundingClientRect().bottom <= el.querySelector(".ai-thread-title").getBoundingClientRect().top + 1);
  check("1. 「何のため」は題名より上にある", above);
  check("1. 記号と勧めの印と訳が出る", ((await opt(T1, 0, 0).textContent()) ?? "") === "ア小さな力で動かす名前の由来と合うため勧め", await opt(T1, 0, 0).textContent());
  // 背景と、決めないとどうなるか(#1742)。選択肢の上に出る。書いていない決める事(前の記録)には出ない
  const ground = await th(T1).locator(".decision").evaluateAll((els) => els.map((el) => el.querySelector(".decision-ground")?.innerText.replace(/\s+/g, " ") ?? null));
  check("1. 背景と、決めないとどうなるかが、決める事の下に出る", ground[0] === `背景 ${GROUND.background} 決めないと ${GROUND.if_undecided}` && ground[1] === null, JSON.stringify(ground));
  check("1. 背景は、選択肢より上にある", await th(T1).evaluate((el) => el.querySelector(".decision-ground").getBoundingClientRect().bottom <= el.querySelector(".decision-options").getBoundingClientRect().top));
  check("1. 勧めの無い決める事があると、まとめて送れない", (await send(T1).isDisabled()) && (await send(T1).textContent()) === "1つずつ選んでください");
  await opt(T1, 0, 0).click();
  check("1. 1つ押すと、残りの数が出る", (await send(T1).isDisabled()) && (await send(T1).textContent()) === "あと1つ選んでください", await send(T1).textContent());
  await opt(T1, 1, 2).click();
  check("1. 全部押すと、選んだ文を見て送れる", (await send(T1).isEnabled()) && (await send(T1).textContent()) === "送る" && (await sum(T1)) === "1.小さな力で動かす 2.写真を外す", await sum(T1));
  await th(T1).locator(".decision").nth(1).locator(".decision-chip", { hasText: "違いは何?" }).click();
  check("1. 押し直すと入れ替わる(聞き返す)", (await sum(T1)) === "1.小さな力で動かす 2.聞き返す「違いは何?」", await sum(T1));
  await p.screenshot({ path: `${SP}/dp1625-pc.png` });
  await send(T1).click();
  check("1. 送る前に、取り消せる間を置く", ((await th(T1).locator(".decisions.held").textContent()) ?? "").includes("返します: 1. 小さな力で動かす 2. 聞き返す「違いは何?」"), await th(T1).locator(".decisions").textContent());
  check("1. 待つ間は、ほかの返し方を隠す", (await th(T1).getByRole("button", { name: "完了にする" }).count()) === 0);
  await th(T1).getByRole("button", { name: "取り消す" }).click();
  await p.waitForTimeout(5_000);
  check("1. 取り消すと送らない。選んだ物は残る", rejectText(T1.id) === null && !!statusOf(T1.id).reported_at && (await sum(T1)) === "1.小さな力で動かす 2.聞き返す「違いは何?」", String(rejectText(T1.id)));
  await send(T1).click();
  // 文を残した少し後に、置き場が変わる
  await waitFor(() => rejectText(T1.id) && statusOf(T1.id).status === "todo");
  const saved = rejectText(T1.id) ?? "";
  check("1. 待つと届き、AI には意味も渡る", saved.startsWith("🔙 差し戻し: 1ア 2「違いは何?」\n\n【記号の意味】\n1. 見出しは、どちらにするか → ア「小さな力で動かす」で進める") && statusOf(T1.id).status === "todo", saved);
  const mine = th(T1).locator(".ai-msg.kind-reject .ai-msg-body");
  await mine.waitFor({ timeout: 10_000 });
  check("1. 人間の画面には、短い返事だけが出る", ((await mine.textContent()) ?? "").trim() === "1ア 2「違いは何?」", await mine.textContent());

  // 2. 1つだけの報告は、押すとそのまま送る。待つ間に画面を離れても届く
  await listSettled(p);
  check("2. 1つだけの時は、送るボタンが無い", (await send(T2).count()) === 0);
  await opt(T2, 0, 1).click();
  await th(T2).locator(".decisions.held").waitFor({ timeout: 2_000 });
  check("2. 押した直後は、まだ送っていない", rejectText(T2.id) === null);
  await p.goto(`${B}/timeline`);
  await waitFor(() => rejectText(T2.id));
  check("2. 待つ間に画面を離れても届く", (rejectText(T2.id) ?? "").startsWith("🔙 差し戻し: 1イ\n"), String(rejectText(T2.id)));
  await p.waitForTimeout(1_500);
  check("2. 二重には届かない", rejects(T2.id) === 1, String(rejects(T2.id)));

  // 2b. 離れる時の要求を、ブラウザが捨てる事がある(読み直しと URL での移動で、32回のうち7回)。次のページが送り直す
  const lossy = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await lossy.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  await lossy.addInitScript(() => {
    const real = window.fetch.bind(window);
    window.fetch = (u, i) => {
      if (!i?.keepalive || !String(u).includes("/api/review/")) return real(u, i);
      sessionStorage.setItem("swallowed", "1");
      return new Promise(() => {});
    };
  });
  const lp = await lossy.newPage();
  lp.on("pageerror", (e) => errors.push(`lossy: ${String(e)}`));
  await lp.goto(`${B}/ai`);
  const lopt = (t, k) => lp.locator(`#ai-thread-${t.id} .decision-option`).nth(k);
  await lopt(T7, 0).waitFor({ timeout: 15_000 });
  await listSettled(lp);
  // 取り消した物は、読み直しても送らない
  await lopt(T8, 0).click();
  await lp.locator(`#ai-thread-${T8.id}`).getByRole("button", { name: "取り消す" }).click();
  await lopt(T7, 1).click();
  await lp.locator(`#ai-thread-${T7.id} .decisions.held`).waitFor({ timeout: 2_000 });
  await lp.reload();
  await waitFor(() => rejectText(T7.id));
  check("2b. 捨てられた返事を、次のページが送り直す", (await lp.evaluate(() => sessionStorage.getItem("swallowed"))) === "1" && (rejectText(T7.id) ?? "").startsWith("🔙 差し戻し: 1イ\n"), String(rejectText(T7.id)));
  const told = lp.locator(".app-toast", { hasText: `#${T7.seq} に返しました(前の画面で押した返事): 毎日を軽くする` });
  await told.waitFor({ timeout: 5_000 }).catch(() => {});
  check("2b. 送り直した事を知らせる", (await told.count()) === 1);
  await lp.waitForTimeout(1_000);
  check("2b. 控えを残さない・取り消した物は送らない", (await lp.evaluate(() => localStorage.getItem("todo:held-replies"))) === null && rejects(T7.id) === 1 && rejects(T8.id) === 0);
  await lossy.close();

  // 3. 全部に勧めがあれば、1回で送れる
  await p.goto(`${B}/ai`);
  await send(T3).waitFor({ timeout: 15_000 });
  await listSettled(p);
  check("3. 勧めのとおり送るボタンが出る", (await send(T3).textContent()) === "勧めのとおり送る" && (await sum(T3)) === "1.小さな力で動かす 2.今の写真で出す", await sum(T3));
  await send(T3).click();
  await waitFor(() => rejectText(T3.id));
  check("3. 1回押すだけで届く", (rejectText(T3.id) ?? "").startsWith("🔙 差し戻し: 1ア 2ア\n"), String(rejectText(T3.id)));

  // 4. 選択肢の無い報告は、前のまま
  check("4. 選択肢の無い報告には出ない", (await th(T4).locator(".decisions").count()) === 0 && (await th(T4).getByRole("button", { name: "完了にする" }).count()) === 1);

  // 5. タスクの窓でも同じ。一言を添えられる
  await p.goto(`${B}/tasks/${T5.id}`);
  const panel = p.locator(".detail-question.report");
  await panel.locator(".decision").first().waitFor({ timeout: 15_000 });
  check("5. 窓でも「何のため」が出る", ((await panel.locator(".purpose-line").textContent()) ?? "").includes("窓で確かめるため"));
  await panel.locator(".decision").nth(0).locator(".decision-option").nth(1).click();
  await panel.locator(".decision").nth(1).locator(".decision-chip", { hasText: "あとで" }).click();
  await panel.getByRole("button", { name: "一言添える" }).click();
  await panel.getByLabel("選んだ物に添える一言").fill("色は青で");
  await panel.locator(".decisions-send").click();
  await waitFor(() => rejectText(T5.id));
  check("5. 窓から、一言を添えて返せる", (rejectText(T5.id) ?? "").startsWith("🔙 差し戻し: 1イ 2あとで\n色は青で\n\n【記号の意味】\n"), String(rejectText(T5.id)));
  const comment = p.locator(".comment-card", { hasText: "1イ 2あとで" });
  await comment.first().waitFor({ timeout: 10_000 });
  check("5. 窓のコメントにも、意味は出さない", !((await comment.first().textContent()) ?? "").includes("記号の意味"), await comment.first().textContent());
  await pc.close();

  // 6. スマホ
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/ai`);
  const mt = m.locator(`#ai-thread-${T6.id}`);
  await mt.locator(".decision").first().waitFor({ timeout: 15_000 });
  await listSettled(m);
  await mt.locator(".decision-option").first().scrollIntoViewIfNeeded();
  const small = await mt.evaluate((el) => [...el.querySelectorAll(".decisions button")].filter((b) => b.getBoundingClientRect().height < 43.5).map((b) => b.textContent));
  check("6. 押す所は、どれも高さ44px 以上", small.length === 0, small.join(" / "));
  check("6. 横に動かない", (await noOverflow(m)) <= 0);
  await mt.locator(".decision").nth(0).locator(".decision-option").nth(0).tap();
  await mt.locator(".decision").nth(1).locator(".decision-option").nth(1).tap();
  await m.screenshot({ path: `${SP}/dp1625-phone.png` });
  await mt.locator(".decisions-send").tap();
  await waitFor(() => rejectText(T6.id));
  check("6. スマホで押して届く", (rejectText(T6.id) ?? "").startsWith("🔙 差し戻し: 1ア 2イ\n"), String(rejectText(T6.id)));
  await m.goto(`${B}/?q=${qid}`);
  const body = m.locator(".question-body");
  await body.waitFor({ timeout: 15_000 });
  check("6. 質問箱にも「何のため」が出る", ((await body.locator(".purpose-line").textContent()) ?? "").includes("引っ越しの日を決めるため"));
  await phone.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
