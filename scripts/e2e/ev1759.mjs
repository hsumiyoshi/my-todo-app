import { chromium } from "playwright-core";
import { createRequire } from "node:module";
// #1759: 今夜の順番。20時から 23:45 まで、秘書が付けた順の、残り時間に入る分だけをホームの一番上に出す。
// run.sh が、この組だけ、今が夜の21時台になる時刻の地域で動かす。
// 確かめる事:
// - 順番が無い夜も、開くとすぐ順番が出る(日付と旗から分かる順)
// - 1件目だけが大きく出て、始める → 済んだ → 次の1件へ進む。済んだ物は元に戻せる
// - 「これを先にやる」「今夜はやらない」「考えが要る」が効き、時間に入らない物は件数だけになる
// - 選ぶだけの物は、選んでから「これに決める」で送る
// - AI の画面は、夜も昼と同じ一覧がすぐ出る(#1904)。順番が残っている間だけ、上に1行が出る。件数だけの札は出ない
// - 知らせから開いた1件(/ai?task=)は、一覧のその場所へ送る
// - 毎晩 AI が作る物は、順番の最後に置く。届く前も場所が出て、届いたら印が変わる。質問の付いた物は、AI の画面の一覧にも出る
// - 済んだら、済んだ数・夜の丸・残り時間で返せる物が出て、AI の画面の上の1行が消える
// - 幅 320・390・1280 で、横にはみ出さない
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
const Database = createRequire(import.meta.url)("better-sqlite3");
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const DEV = "claude-code:app-dev";
const pad = (n) => String(n).padStart(2, "0");
const local = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const DAY = local();

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": DEV, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const res = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const mk = async (title, extra = {}) => (await human("POST", "/api/tasks", { title: `EV1759 ${title}`, status: "todo", assigneeType: "human", ...extra })).json.task;
const report = async (title, extra = {}) => {
  const t = await mk(title, { assigneeType: "ai", assigneeId: DEV, ...extra });
  const r = await mcp("complete_task", { id: t.id, purpose: "夜の順番を試すため", report: "## 何の話か\n作り物の報告です。\n\n## あなたの分\nあなたの分は、ありません" });
  if (r.error) throw new Error(r.error);
  return t;
};
const db = new Database(process.env.E2E_DB);
db.pragma("busy_timeout = 5000");
// 種の台帳のタスクは、今夜の順番に混ざらないように寝かせておく
db.exec("UPDATE tasks SET status = 'backlog' WHERE status IN ('todo', 'doing', 'waiting', 'inbox')");

check("この組は、今が夜の21時台で動く", new Date().getHours() === 21, `${new Date().getHours()}時 ${process.env.TZ}`);

const paper = await mk("申し込みの紙を書く", { dueDate: DAY, steps: ["紙を出す", "名前を書く"] });
const parts = await mk("棚の部品を組み立てる", { steps: ["箱を開ける"] });
const lesson = await report("教材の1章を試す", { steps: ["教材を開く", "例を1つ動かす"] });
const pickOne = await mk("棚の置き場所を決める");
const big = await mk("物置を片付ける");
const shop = await mk("店で板を買う");
const after = await mk("申し込みを出す");
const urgent = await report("今日までの文面の確かめ", { dueDate: DAY });
const calm = await report("月のまとめの確かめ");
await human("PUT", `/api/tasks/${after.id}/deps`, { dependsOn: [paper.id] });

const api = async () => (await human("GET", "/api/evening")).json;
const first = await api();
check("順番が無い夜も、開くとすぐ順番が出る", first.evening?.items.length > 0 && !first.making && /日付と旗/.test(first.evening.note ?? ""), JSON.stringify([first.making, first.evening?.note]));

// ここからは、秘書が並べた順にして確かめる
const at = (h) => {
  const d = new Date();
  d.setHours(h, 5, 0, 0);
  return d.toISOString();
};
db.exec("DELETE FROM evening_items; DELETE FROM evening_orders; DELETE FROM chief_consults");
db.prepare("INSERT INTO evening_orders (day, run_id, note, created_at) VALUES (?, 1, NULL, ?)").run(DAY, at(17));
const put = db.prepare("INSERT INTO evening_items (day, task_id, pos, kind, minutes, why, first_step) VALUES (?, ?, ?, ?, ?, ?, ?)");
[
  [paper, "hands", 15, "締切が今日で、済むと出しに行けるため", "引き出しから、申し込みの紙を出す"],
  [lesson, "hands", 20, "夜は勉強を先にする、と決めているため", "教材を開き、例を1つ動かす"],
  [parts, "hands", 10, "箱が届いてから3日たったため", "箱を開けて、ねじを数える"],
  [pickOne, "think", 5, "決まると、棚を組み立てられるため", null],
  [big, "hands", 180, "週末に人が来るため", "手前の箱を1つ出す"],
  [shop, "day", 30, null, null],
  [urgent, "reply", 5, null, null],
  [calm, "reply", 5, null, null],
].forEach(([t, kind, min, why, step], i) => put.run(DAY, t.id, i + 1, kind, min, why, step));
db.prepare("INSERT INTO chief_consults (task_id, ai_id, round, question, asked_at, answer, answered_at, kind, decision) VALUES (?, ?, 1, ?, ?, ?, ?, 'prep', ?)").run(
  pickOne.id,
  DEV,
  "置き場所を2つに絞ってください",
  at(17),
  "窓側と入口側で、使う回数を比べました",
  at(18),
  JSON.stringify({ decision: { ask: "棚をどこに置くか", options: [{ text: "窓側", note: "手が届きやすい" }, { text: "入口側", note: "" }], recommended: 0, reason: "毎日使う物が多い" }, first: null })
);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (width, scheme = "light", height = 844) => {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scheme, isMobile: width < 700, hasTouch: width < 700, timezoneId: process.env.TZ });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: B }]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  return p;
};
const seqOf = (t) => `#${t.seq}`;
const inside = (p) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
/** 続けて押した時の捨て(1.5秒)が明けるのを待つ */
const settle = (p) => p.waitForTimeout(1600);
const headIs = (p, t) => p.waitForFunction((s) => document.querySelector(".evening-now .evening-seq")?.textContent.trim() === s, seqOf(t), { timeout: 8000 }).then(() => true, () => false);

// ---- スマホ(390) ----
const p = await open(390);
await p.goto(`${B}/`);
await p.waitForSelector(".evening-now");
check("ホームの一番上に、今夜の順番が出る", await p.evaluate(() => {
  const all = [...document.querySelector(".page-header").parentElement.children];
  return all.indexOf(document.querySelector(".evening")) === all.indexOf(document.querySelector(".page-header")) + 1;
}));
check("1件目は、秘書が先頭に置いた物", await headIs(p, paper));
const text = await p.locator(".evening").innerText();
check("残り時間・訳・最初の一歩が出る", /23:45 まで/.test(text) && text.includes("締切が今日で") && text.includes("引き出しから、申し込みの紙を出す"));
check("この後の3件が、順番のとおりに出る", (await p.locator(".evening-rows > li b").allInnerTexts()).map((s) => s.slice(7)).join() === "教材の1章を試す,棚の部品を組み立てる,棚の置き場所を決める", (await p.locator(".evening-rows > li b").allInnerTexts()).join());
check("選ぶだけの物に、札が付く", (await p.locator(".evening-rows .evening-tag").count()) === 1);
const folds = (await p.locator(".evening-fold summary").allInnerTexts()).map((s) => s.replace(/\s+/g, " "));
check("時間に入らない物・昼の物・前の段を待つ物は、件数だけ", ["時間に入らない 1件", "昼や外でやる物 1件", "前のタスクが済むと始められる 1件"].every((s) => folds.some((f) => f.includes(s))), folds.join(" / "));
check("今日やるは、1行にたたまれる", (await p.locator(".today-group:not(.quiet)").count()) === 0);
check("夜は、今日やるの候補(#1781)を出さない", (await human("GET", "/api/today")).json.cands === null && (await p.locator(".cands, .cands-fold").count()) === 0);
check("390 で、横にはみ出さない", await inside(p));
await p.screenshot({ path: `${SP}/ev1759-home-390.png`, fullPage: true });

await p.click(".evening-main");
await p.waitForSelector(".evening-now ol");
check("始めると、やる順と「済んだ」が出る", /いま、やっている物/.test(await p.locator(".evening-kick").innerText()) && (await p.locator(".evening-main").innerText()) === "済んだ" && (await p.locator(".evening-now ol li").count()) === 3);
await p.screenshot({ path: `${SP}/ev1759-run-390.png` });
await settle(p);
await p.click(".evening-main");
check("済んだを押すと、次の1件に進む", await headIs(p, lesson));
check("押した結果は、札の中に1行で出る(下から出る知らせで、ボタンを隠さない)", (await p.locator(".evening-said").innerText()) === "済みました。次は、下の1件です" && (await p.locator(".toast").count()) === 0);
check("人間の担当のタスクは、完了になる", (await human("GET", `/api/tasks/${paper.id}`)).json.task.status === "done");
await settle(p);
await p.locator(".evening-fold", { hasText: "今夜、済んだ物" }).locator("summary").click();
await p.locator(".evening-fold", { hasText: "今夜、済んだ物" }).locator(".evening-undo").click();
check("元に戻すと、また1件目に戻る", (await headIs(p, paper)) && (await human("GET", `/api/tasks/${paper.id}`)).json.task.status === "todo");

// 入れ替え
await settle(p);
await p.locator(".evening-row", { hasText: "棚の部品" }).click();
await p.locator(".evening-pull .evening-first").click();
check("「これを先にやる」で、一番上に来る", await headIs(p, parts));
await settle(p);
await p.click(".evening-later");
check("「今夜はやらない」で、次の1件に進む", await headIs(p, paper));

// 考えが要る
await settle(p);
await p.click(".evening-stuck");
await p.locator(".evening-chips button", { hasText: "材料が" }).click();
await p.fill(".evening-stuck-box textarea", "判子が見つからない");
await p.screenshot({ path: `${SP}/ev1759-stuck-390.png` });
await p.click(".evening-ask");
check("「考えが要る」で、AI の下ごしらえに回り、次へ進む", await headIs(p, lesson));
const consults = (await mcp("start_session", { peek: true })).consults ?? [];
check("担当の AI に、止まった所の一言が届く", consults.some((c) => c.kind === "prep" && c.question.includes("判子が見つからない")) || db.prepare("SELECT question FROM chief_consults WHERE task_id = ? ORDER BY id DESC").get(paper.id).question.includes("判子が見つからない"));

// ---- AI の画面は、夜も昼と同じ一覧(#1904) ----
const a = await open(390);
const gone = (w) => w.locator("text=/それでも、いま開く|件数だけに戻す|AI から届いている物/").count().then((n) => n === 0);
const tabIs = (w, id) => w.addInitScript((v) => localStorage.getItem("todo:ai-tab") || localStorage.setItem("todo:ai-tab", v), id);
await tabIs(a, DEV);
await a.goto(`${B}/ai`);
await a.waitForSelector(".ai-cols");
await a.waitForSelector(".evening.strip");
check("順番が残っていても、届いた物の一覧がすぐ出る", (await a.locator(`#ai-thread-${urgent.id}`).isVisible()) && (await a.locator(`#ai-thread-${calm.id}`).count()) === 1);
check("件数だけの札も、それを開くボタンも出ない", await gone(a));
const strip = (await a.locator(".evening.strip").innerText()).replace(/\s+/g, " ");
check("上の1行に、残りの件数・次の1件・かかる分が出る", /今夜の順番・あと\d+件/.test(strip) && strip.includes("教材の1章を試す") && /20分/.test(strip), strip);
const box = await a.locator(".evening.strip").boundingBox();
check("390 で、上の1行は低い(54px まで)。題名は1行で切る", box.height <= 54, `${box.height}px`);
check("「やる」は、指で押せる大きさ", await a.locator(".evening-back").boundingBox().then((b) => b.height >= 44 && b.width >= 44));
check("相手ごとのタブは、昼と同じに並ぶ", (await a.locator(".ai-tabs button").count()) >= 2 && !(await a.locator(".ai-tabs").innerText()).includes("AI から届いた物"));
check("見た列は、読んだ事になる(昼と同じ)", await a.waitForFunction(() => !!localStorage.getItem("todo:ai-seen"), null, { timeout: 4000 }).then(() => true, () => false));
check("390 で、AI の画面も横にはみ出さない", await inside(a));
await a.screenshot({ path: `${SP}/ev1759-ai-390.png` });
await a.locator(".ai-tabs button").first().click();
check("秘書のタブには、上の1行を出さない", await a.waitForSelector("section.ai-chat", { timeout: 8000 }).then(() => a.locator(".evening.strip").count().then((n) => n === 0), () => false));
await a.goto(`${B}/ai?task=${calm.id}`);
check("知らせから開いた1件は、一覧のその場所へ送る", await a.waitForSelector(`#ai-thread-${calm.id}`, { timeout: 8000 }).then(() => a.waitForTimeout(900)).then(() => a.locator(`#ai-thread-${calm.id}`).evaluate((el) => { const r = el.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }), () => false));
await a.goto(`${B}/ai`);
await a.waitForSelector(".evening.strip");
await a.click(".evening-back");
check("「やる」で、ホームの今夜の順番に移る", await a.waitForSelector(".evening-now", { timeout: 8000 }).then(() => new URL(a.url()).pathname === "/", () => false));

// 順番が後から読めても、一覧は待たない。1行が出て一覧が動いた直後の押下は、捨てる
const late = await open(390);
await tabIs(late, DEV);
let letGo;
const held = new Promise((r) => (letGo = r));
await late.route("**/api/evening", async (r) => {
  await held;
  await r.continue();
});
await late.goto(`${B}/ai`);
check("順番が読めなくても、一覧は待たずに出る", await late.waitForSelector(`#ai-thread-${urgent.id}`, { timeout: 8000 }).then(() => late.locator(".evening.strip").count().then((n) => n === 0), () => false));
await late.waitForTimeout(900);
await late.evaluate((id) => {
  const done = [...document.querySelectorAll(`#ai-thread-${id} button`)].find((b) => b.textContent.trim().startsWith("完了にする"));
  window.__found = !!done;
  new MutationObserver((_, o) => {
    if (!document.querySelector(".evening.strip")) return;
    o.disconnect();
    setTimeout(() => done?.click(), 60);
  }).observe(document.body, { childList: true, subtree: true });
}, urgent.id);
letGo();
await late.waitForSelector(".evening.strip");
await late.waitForTimeout(1200);
check("1行が出た直後の押下は、捨てる", (await late.evaluate(() => window.__found)) && !(await human("GET", `/api/tasks/${urgent.id}`)).json.task.reviewedAt && (await human("GET", `/api/tasks/${urgent.id}`)).json.task.status === "doing");
await late.context().close();

// ---- AI が続きをする物・選ぶだけの物 ----
await settle(p);
await p.click(".evening-main");
await p.waitForSelector(".evening-now .evening-text");
await p.fill(".evening-now .evening-text", "例の3行目で止まった");
await settle(p);
await p.click(".evening-main");
check("AI が続きをする物は、済んだ事を AI に渡して次へ進む", await headIs(p, pickOne));
const act = JSON.stringify((await human("GET", `/api/tasks/${lesson.id}`)).json);
check("渡した言葉が、タスクに残る", act.includes("例の3行目で止まった"));
check("選ぶ前は「これに決める」を押せない", await p.locator(".evening-main").isDisabled());
await p.screenshot({ path: `${SP}/ev1759-choose-390.png` });
await settle(p);
await p.locator(".evening-opt", { hasText: "入口側" }).click();
await p.click(".evening-main");
await p.waitForSelector(".evening.finished");
const fin = await p.locator(".evening").innerText();
check("済むと、済んだ数と、夜の丸と、残り時間で返せる物が出る", /今夜は、もう入る物がありません/.test(fin) && /2件・合わせて/.test(fin) && (await p.locator(".evening-nights .on").count()) === 1 && fin.includes("今日までの文面の確かめ"), fin.replace(/\s+/g, " ").slice(0, 200));
await p.screenshot({ path: `${SP}/ev1759-done-390.png`, fullPage: true });
await a.goto(`${B}/ai`);
await a.waitForSelector(".ai-cols");
await a.waitForTimeout(800);
check("済んだ後は、AI の画面の上の1行が消える", (await a.locator(".evening.strip").count()) === 0);

// ---- 夜の締めに読む物(毎晩、AI が作る物)。順番の最後に置く ----
const HARU = "claude-code:haruki";
const ai = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": HARU, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return r.json();
};
const sheet = async (d) => (await ai("POST", "/api/tasks", { title: `夜の便り ${local(d)}`, status: "todo", assigneeType: "human", steps: ["便りを読む"], description: "きょうの1枚です(作り物)" })).task;
const last = new Date(Date.now() - 86_400_000);
last.setHours(23, 4, 0, 0);
const before = await sheet(last);
db.prepare("UPDATE tasks SET created_at = ?, status = 'archived' WHERE id = ?").run(last.toISOString(), before.id);
await p.goto(`${B}/`);
await p.waitForSelector(".evening-last .wait");
check("届く前も、最後に読む物の場所と、きのうの時刻が出る", /夜の便り/.test(await p.locator(".evening-last").innerText()) && /まだ届いていません。きのうは 23:04/.test(await p.locator(".evening-last").innerText()));
check("届く前は、押せる物にしない", (await p.locator(".evening-last button").count()) === 0);
await p.locator(".evening-last").scrollIntoViewIfNeeded();
await p.screenshot({ path: `${SP}/ev1759-last-wait-390.png` });
const tonight = await sheet(new Date());
await ai("POST", "/api/questions", { taskId: tonight.id, text: "明日の一手は、どれにしますか", options: ["本を読む", "明日は休む"], purpose: "夜の締めを決めるため" });
check("届いたら、開いたままの画面でも、読む印に変わる", await p.waitForSelector(".evening-last .here", { timeout: 25_000 }).then(() => true, () => false));
check("締めに読む物は、返事の欄に重ねて出さない", !(await p.locator(".evening-replies").allInnerTexts()).join().includes("夜の便り"));
await p.screenshot({ path: `${SP}/ev1759-last-here-390.png` });
db.prepare("UPDATE evening_items SET state = NULL, state_at = NULL WHERE task_id = ?").run(parts.id);
await a.goto(`${B}/ai`);
await a.waitForSelector(".evening.strip");
await a.locator(".ai-tabs button", { hasText: "事業AI" }).click();
check("締めに読む物に質問が付くと、AI の画面の一覧にも出る", await a.waitForSelector(`#ai-thread-${tonight.id}`, { timeout: 8000 }).then(() => true, () => false), (await a.locator(".ai-tabs").innerText()).replace(/\s+/g, " "));
await a.screenshot({ path: `${SP}/ev1759-last-ai-390.png` });
const q = (await human("GET", `/api/tasks/${tonight.id}`)).json;
const open1 = db.prepare("SELECT id FROM questions WHERE task_id = ? AND answered_at IS NULL").get(tonight.id);
await human("POST", `/api/questions/${open1.id}/answer`, { answer: "明日は休む" });
check("選ぶと、読んだ物になる", !!q.task && (await p.waitForSelector(".evening-last .read", { timeout: 25_000 }).then(() => true, () => false)));

// ---- 休む・ほかの幅 ----
db.prepare("UPDATE evening_items SET state = NULL, state_at = NULL WHERE task_id = ?").run(parts.id);
for (const [width, scheme] of [[320, "dark"], [1280, "light"], [1280, "dark"]]) {
  const w = await open(width, scheme, width > 700 ? 900 : 700);
  await w.goto(`${B}/`);
  await w.waitForSelector(".evening-now");
  check(`${width}(${scheme})で、ホームが横にはみ出さない`, await inside(w));
  await w.screenshot({ path: `${SP}/ev1759-home-${width}-${scheme}.png` });
  await w.goto(`${B}/ai`);
  await w.waitForSelector(".evening.strip");
  await w.waitForSelector(".ai-cols");
  const low = await w.locator(".evening.strip").boundingBox();
  check(`${width}(${scheme})で、一覧が出て、上の1行は低い`, (await gone(w)) && low.height <= (width > 700 ? 44 : 54), `${low.height}px`);
  if (width > 700) {
    const fit = await w.locator(".ai-cols").evaluate((el) => [Math.round(el.getBoundingClientRect().top + scrollY), parseInt(el.style.getPropertyValue("--ai-top"), 10), document.documentElement.scrollHeight <= innerHeight]);
    check(`${width}(${scheme})で、1行が出た後も、列の高さが測り直される(画面の下へはみ出さない)`, fit[0] === fit[1] && fit[2], fit);
  }
  check(`${width}(${scheme})で、残り時間は PC だけに出る`, (await w.locator(".evening-until").isVisible()) === width > 700);
  check(`${width}(${scheme})で、AI の画面が横にはみ出さない`, await inside(w));
  await w.screenshot({ path: `${SP}/ev1759-ai-${width}-${scheme}.png` });
  await w.context().close();
}
await p.goto(`${B}/`);
await p.waitForSelector(".evening-now");
await p.click(".evening-rest");
check("「今夜は休む」で、1行になる", await p.waitForSelector(".evening.resting").then(() => true, () => false));
await a.goto(`${B}/ai`);
await a.waitForSelector(".ai-cols");
await a.waitForTimeout(800);
check("休む夜は、AI の画面の上の1行を出さない", (await a.locator(".evening.strip").count()) === 0);
await p.click(".evening-wake");
check("「やっぱり順番を出す」で戻る", await p.waitForSelector(".evening-now").then(() => true, () => false));

check("画面のエラーが無い", errors.length === 0, errors.join(" / ").slice(0, 300));
await browser.close();
db.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
