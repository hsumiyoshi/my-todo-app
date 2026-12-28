import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1486: 秘書の画面の並び(A。1枚のまま、上を「あなたの番」にして残りを畳む。質問657)。
// 人間は「どういう情報があるのか・何をみたらいいのか・どう活かせばいいのか・秘書がどう動いてるのか分からなくなった」と書いた。
// 確かめる事: 欄の順(あなたの番 → 秘書の今週 → 秘書の動き方 → 畳んだ3つ)・あなたの番の中身(任せますか・案・決まりの案・
// 窓で答える質問・ホームで答える仕分け)と件数・今週した事の数・した事の並び(新しい順)・動き方の7行としない事・
// 畳んだ欄は閉じて件数だけ・開いた欄は読み直しても開いたまま・前の名前(クローン・秘書長・1日に3つ)を出さない・スマホの幅。
// Claude API は呼ばない(週の回は済んだ事にする)。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const textOf = async (loc) => ((await loc.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

const db = new Database(process.env.E2E_DB ?? "");
const nowMs = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60_000;

// ---- 種まき ----
// 週の回は済んだ事にする(画面を開いても、週の回を動かさない)
for (const kind of ["review", "wants"]) db.prepare("INSERT INTO clone_runs (kind, trigger, status, started_at, finished_at, usd) VALUES (?, 'weekly', 'ok', ?, ?, 0)").run(kind, iso(nowMs), iso(nowMs));
// やりたい事: 決めた物1つ・案1つ
const want = db.prepare(
  "INSERT INTO clone_wants (text, reason, weight, status, original_text, original_weight, edited, run_id, created_by, created_at, updated_at, decided_at) VALUES (?, ?, 'mid', ?, ?, 'mid', 0, NULL, 'clone', ?, ?, ?)"
);
want.run("CP1486 家族と出かける日を増やす", "#12 のコメント", "decided", "CP1486 家族と出かける日を増やす", iso(nowMs), iso(nowMs), iso(nowMs));
want.run("CP1486 毎朝15分歩く", "12/10 の聞き取り", "proposed", "CP1486 毎朝15分歩く", iso(nowMs), iso(nowMs), null);
// 決まり: 採った物1つ・案1つ
const note = db.prepare("INSERT INTO clone_notes (text, why, status, created_by, created_at, updated_at) VALUES (?, '訳', ?, 'clone', ?, ?)");
note.run("CP1486 平日の夜は家の用事を先にする", "adopted", iso(nowMs), iso(nowMs));
note.run("CP1486 家族の予定は先に聞く", "proposed", iso(nowMs), iso(nowMs));
// 秘書からの質問(答えていない物1つ)
db.prepare("INSERT INTO clone_asks (text, options, why, status, created_at) VALUES (?, ?, '訳', 'open', ?)").run("CP1486 週末の朝は何から始めますか", JSON.stringify(["短い用事", "長い用事"]), iso(nowMs - 4 * MIN));
// 任せますか: 開発AI の質問の下書きを10件(9件そのまま)
const draft = db.prepare(
  "INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, created_at, resolved_at) VALUES ('question', ?, ?, 'ai:claude-code:app-dev', '{}', '訳', ?, ?, ?)"
);
for (let i = 0; i < 10; i++) draft.run(String(860000 + i), `cp1486-${i}`, i === 0 ? "other" : "used", iso(nowMs - 3 * MIN), iso(nowMs - 3 * MIN));
// 秘書がした事: 代わりに答えた物1つ(新しい)と、朝の報告で聞いた物1つ(古い)
const tA = (await req("POST", "/api/tasks", { title: "CP1486 並びを決める", status: "todo", assigneeType: "ai" })).json.task;
const tN = (await req("POST", "/api/tasks", { title: "CP1486 止まっている用事", status: "todo", assigneeType: "ai" })).json.task;
db.prepare("INSERT INTO clone_answers (question_id, task_id, kind, option, reason, at) VALUES (0, ?, 'ai:claude-code:app-dev|question', '新しい順', '前に同じ形で決めた', ?)").run(tA.id, iso(nowMs - 1 * MIN));
// 朝の報告は1日に1つ。ほかの組が残した今日の報告は消して、作り直す
for (const t of ["stall_items", "stall_reports"]) db.prepare(`DELETE FROM ${t}`).run();
const report = db.prepare("INSERT INTO stall_reports (day, made_by, created_at) VALUES (?, 'ai', ?)").run(new Date(nowMs).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }), iso(nowMs - 2 * MIN)).lastInsertRowid;
db.prepare("INSERT INTO stall_items (report_id, pos, task_id, facts, why, plan, step) VALUES (?, 1, ?, '予定日 12/1 を過ぎた', '並びが決まっていない', 'go', '1つ選ぶ')").run(report, tN.id);
// 日付なしの仕分けの下書き(答えていない物1つ)
const tT = (await req("POST", "/api/tasks", { title: "CP1486 日付の無い用事", status: "todo" })).json.task;
db.prepare("INSERT INTO triage_drafts (task_id, dest, why, created_at, status) VALUES (?, 'later', '急がない', ?, 'pending')").run(tT.id, iso(nowMs - 3 * MIN));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`PC: ${String(e)}`));
  await p.goto(`${B}/clone`);
  const turn = p.locator("section.clone-turn");
  await turn.waitFor({ timeout: 15_000 });

  // 1. 欄の順
  const order = await p.locator(".clone-page > section.clone-sec").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  check(
    "1. 欄の順: あなたの番 → 秘書の今週 → 秘書の動き方 → 覚えている事 → 任せる種類と費用 → 数とふり返り",
    JSON.stringify(order) === JSON.stringify(["あなたの番", "秘書の今週", "秘書の動き方", "秘書が覚えている事", "任せる種類と費用", "数とふり返り"]),
    JSON.stringify(order)
  );
  check("1. 前の名前(クローン・秘書長・1日に3つ)を出さない", !/クローン|秘書長|1日に3つ/.test((await p.locator("main").textContent()) ?? ""));

  // 2. あなたの番: 任せますか・やりたい事の案・決まりの案・質問(窓で答える)・仕分け(ホームで答える)。件数は5
  check("2. あなたの番は5件(任せますか1・案1・決まりの案1・質問1・仕分け1)", (await textOf(turn.locator(".clone-turn-n"))) === "5件", await textOf(turn.locator(".clone-turn-n")));
  const parts = await turn.locator(":scope > .clone-part").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? e.getAttribute("data-turn")));
  check("2. 中の順: 任せますか → 案 → 決まりの案 → 質問 → 仕分け", JSON.stringify(parts) === JSON.stringify(["任せますか", "案", "決まりの案", "asks", "triage"]), JSON.stringify(parts));
  check("2. 任せますか", (await textOf(turn.locator(".clone-offer-q"))) === "開発AIの質問を任せますか");
  check("2. やりたい事の案に「決める」", (await turn.locator("section[aria-label='案'] .clone-row", { hasText: "CP1486 毎朝15分歩く" }).getByRole("button", { name: "決める" }).count()) === 1);
  check("2. 決まりの案に「採る」", (await turn.locator("section[aria-label='決まりの案'] .clone-row", { hasText: "CP1486 家族の予定は先に聞く" }).getByRole("button", { name: "採る" }).count()) === 1);
  const askLine = turn.locator("[data-turn='asks']");
  check("2. 質問は「秘書からの質問 1件。答えるのは、秘書の窓です」", (await textOf(askLine)).includes("秘書からの質問 1件。答えるのは、秘書の窓です"), await textOf(askLine));
  const triLine = turn.locator("[data-turn='triage']");
  check("2. 仕分けは「日付なしの仕分けの下書き 1件」と、ホームへの入口", (await textOf(triLine)).includes("日付なしの仕分けの下書き 1件") && (await triLine.locator("a").getAttribute("href")) === "/");
  await askLine.getByRole("button", { name: "窓で答える" }).click();
  const chat = p.locator("section.ai-chat");
  const chatOpen = await chat.waitFor({ timeout: 8000 }).then(() => true, () => false);
  check("2. 「窓で答える」で秘書の窓が開く", chatOpen);
  await p.screenshot({ path: `${SP}/cp1486-top-PC.png` });
  // 決まりの案を採ると、あなたの番から消え、覚えている事の決まりが1つ増える
  await turn.locator("section[aria-label='決まりの案'] .clone-row").getByRole("button", { name: "採る" }).click();
  await p.waitForFunction(() => !document.querySelector("section[aria-label='決まりの案']"), null, { timeout: 8000 }).catch(() => {});
  check("2. 採ると、あなたの番は4件", (await textOf(turn.locator(".clone-turn-n"))) === "4件", await textOf(turn.locator(".clone-turn-n")));

  // 3. 秘書の今週: 合った割合・今週した事の数・した事(新しい順。答えた物が先)
  const week = p.locator("section.clone-growth");
  const done = await textOf(week.locator(".clone-week-done"));
  check("3. 今週した事の数(下書き10・代わりに答えた1・質問1・朝に聞いた1・仕分けの下書き1)", /下書き 10/.test(done) && /代わりに答えた 1/.test(done) && /質問 1/.test(done) && /朝に聞いた 1/.test(done) && /仕分けの下書き 1/.test(done), done);
  const doneRows = week.locator("section[aria-label='秘書がした事'] .clone-list > li");
  check("3. した事は新しい順(代わりに答えた → 朝に聞いた)", (await doneRows.count()) === 2 && (await doneRows.nth(0).getAttribute("class"))?.includes("clone-answer") && (await doneRows.nth(1).getAttribute("class"))?.includes("clone-chief"));
  check("3. 代わりに答えた行は、取り消せない事と「違う」", (await textOf(doneRows.nth(0))).includes("取り消せません") && (await doneRows.nth(0).locator("button.clone-wrong").count()) === 1);

  // 4. 秘書の動き方: 7行(質問・報告が来たら/毎日の質問/毎朝の報告/今夜の順番/毎日の仕分け/週に1回/窓で話した時)と、しない事
  const how = p.locator("section[aria-label='秘書の動き方']");
  const rows = await how.locator(".clone-how-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-how")));
  check("4. 動き方は7行", JSON.stringify(rows) === JSON.stringify(["drafts", "asks", "stall", "evening", "triage", "weekly", "chat"]), JSON.stringify(rows));
  check("4. 下書きと質問は、今すぐ動かすボタン", (await how.locator("button.clone-drafts-run").count()) === 1 && (await how.locator("button.clone-asks-run").count()) === 1);
  check("4. 仕分けの行に、答えていない数", (await textOf(how.locator("[data-how='triage']"))).includes("答えていない仕分けの下書き 1件"));
  const not = await how.locator(".clone-how-not li").allTextContents();
  check("4. しない事(本番・報告・家族・趣味・仕分け・通知)", not.length === 6 && not.some((t) => t.includes("本番")) && not.some((t) => t.includes("通知")), JSON.stringify(not));

  // 5. 畳んだ欄: 閉じて件数だけ。開くと中身。読み直しても開いたまま
  const fold = (id) => p.locator(`section[data-fold='${id}'] > details`);
  const openOf = async (id) => fold(id).evaluate((el) => el.open);
  check("5. 3つとも閉じている", !(await openOf("memory")) && !(await openOf("kinds")) && !(await openOf("numbers")));
  check("5. 覚えている事の件数(やりたい事 1・決まり 2)", (await textOf(fold("memory").locator(".clone-big-count"))) === "やりたい事 1・決まり 2", await textOf(fold("memory").locator(".clone-big-count")));
  check("5. 任せる種類と費用の件数", (await textOf(fold("kinds").locator(".clone-big-count"))).startsWith("任せている 0種類・今月 "), await textOf(fold("kinds").locator(".clone-big-count")));
  check("5. 閉じている間は、中身が見えない", !(await p.locator("section[aria-label='やりたい事']").isVisible()));
  await fold("memory").locator(":scope > summary").click();
  await p.locator("section[aria-label='やりたい事'] .clone-row", { hasText: "CP1486 家族と出かける日を増やす" }).waitFor({ timeout: 8000 });
  check("5. 開くと、やりたい事と採った決まりが見える", await p.locator("section[aria-label='採った決まり'] .clone-row", { hasText: "CP1486 家族の予定は先に聞く" }).isVisible());
  await p.reload();
  await turn.waitFor({ timeout: 15_000 });
  await p.waitForFunction(() => document.querySelector("section[data-fold='memory'] > details")?.open === true, null, { timeout: 8000 }).catch(() => {});
  check("5. 読み直しても、開いた欄は開いたまま(ほかは閉じたまま)", (await openOf("memory")) && !(await openOf("kinds")));
  await fold("kinds").locator(":scope > summary").click();
  await p.locator(".clone-kind[data-kind='ai:claude-code:app-dev|question']").waitFor({ timeout: 8000 });
  check(
    "5. 任せる種類は1か所に、質問の種類と札の種類(振り分け・順番決め)が並ぶ",
    (await p.locator(".clone-kind").count()) === 3 && (await p.locator("section[aria-label='任せる種類'] .clone-kind").count()) === 3,
    String(await p.locator(".clone-kind").count())
  );
  await p.screenshot({ path: `${SP}/cp1486-PC.png`, fullPage: true });
  check("PC: 横に動かない", (await noOverflow(p)) <= 0);
  await pc.close();

  // 6. スマホの幅
  const W = 390;
  const phone = await browser.newContext({ viewport: { width: W, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/clone`);
  await m.locator("section.clone-turn").waitFor({ timeout: 15_000 });
  for (const id of ["memory", "kinds", "numbers"]) await m.locator(`section[data-fold='${id}'] > details > summary`).tap();
  await m.locator(".clone-growth-table").waitFor({ timeout: 8000 });
  check("6. スマホは横に動かない(全部開いても)", (await noOverflow(m)) <= 0, String(await noOverflow(m)));
  const inside = await m.locator(".clone-page button, .clone-page a").evaluateAll((els) => els.every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
  check("6. ボタンとリンクは画面の中", inside);
  const how0 = await m.locator(".clone-how-row").first().evaluate((el) => {
    const a = el.querySelector(".clone-how-when").getBoundingClientRect();
    const b = el.querySelector(".clone-how-what").getBoundingClientRect();
    return b.top >= a.bottom - 1;
  });
  check("6. 動き方の行は、いつ・何を を縦に並べる", how0);
  await m.screenshot({ path: `${SP}/cp1486-phone.png`, fullPage: true });
  await phone.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  // 朝の報告が残ると、後に流す組のホームの頭に札が出る
  for (const t of ["stall_items", "stall_reports"]) db.prepare(`DELETE FROM ${t}`).run();
  db.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
