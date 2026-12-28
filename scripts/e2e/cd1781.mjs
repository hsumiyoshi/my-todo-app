import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1781: ホームの「今日やる」を一番上に置き、アプリが気づいた物を、その中に「候補」として3件まで出す。
// 前は、要対応・停滞・朝の報告が別の欄に出て、どれを見ればよいか分からなかった。朝の報告を開いて答える所は st1754 が見る。
// 確かめる事:
// - 3つの訳(前に決めて残った物・締切・待ちが長い物)から1件ずつ出る。AI の担当・AI の質問や報告を待つ物・前の段を待つ物は出ない
// - アプリは旗を立てない。「⚑ 今日やる」で次の番号が付き、空いた所に次の候補が出る。続けて当たった指は捨てる
// - 「きょうは出さない」は、元に戻せて、読み直しても出ない。決めた物が5件で、候補は1行になる
// - 旗を外すと、前に決めた日を思い出して候補に戻る。待ちの行に日数が出る。要対応・停滞の欄が無い。スマホと PC で横に動かない
// 候補は朝4時から20時まで出すので、この組は run.sh が10時台の時計で流す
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
const AI = "claude-code:haruki";
const req = async (m, p, b, ai) => {
  const headers = ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
  const r = await fetch(B + p, { method: m, headers, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const day = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const db = new Database(process.env.E2E_DB ?? "");
const row = (id) => db.prepare("SELECT status, today_on AS d, today_no AS n, today_skip AS s FROM tasks WHERE id = ?").get(id);
const add = async (title, extra = {}) => (await req("POST", "/api/tasks", { title: `CD1781 ${title}`, status: "todo", assigneeType: "human", ...extra })).json.task;
const textOf = async (loc) => ((await loc.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const today = day(0);
check("この組は、今が朝の10時台で動く", new Date().getHours() === 10, `${new Date().getHours()}時 ${process.env.TZ}`);

// 種のタスクを混ぜない
db.prepare("UPDATE tasks SET today_skip = ?").run(today);
const T = {
  mine: await add("発表の下書きを直す"),
  carried: await add("写真を選ぶ"),
  carried2: await add("古い机を片付ける"),
  late: await add("本を返す", { dueDate: day(-2) }),
  now: await add("申込書を出す", { dueDate: today }),
  wait: await add("修理の見積を受け取る", { dueDate: day(3) }),
  // ここから下は、候補に出さない
  ai: await add("AI がまとめる表", { assigneeType: "ai", assigneeId: AI, dueDate: day(-1) }),
  asked: await add("AI が聞いている物", { assigneeType: "ai", assigneeId: AI, dueDate: day(-1) }),
  blocked: await add("前の段を待つ物", { dueDate: day(-1) }),
  far: await add("まだ先の物", { dueDate: day(5) }),
  shortWait: await add("きのう頼んだ物", { dueDate: day(3) }),
};
await req("PATCH", `/api/tasks/${T.wait.id}`, { waitingFor: "修理の店" });
await req("PATCH", `/api/tasks/${T.shortWait.id}`, { waitingFor: "知り合い" });
const ago = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const since = (id, n) => db.prepare("UPDATE activity_log SET created_at = ? WHERE task_id = ? AND action = 'update' AND detail LIKE '%waitingFor%'").run(ago(n), id);
since(T.wait.id, 12);
since(T.shortWait.id, 1);
db.prepare("UPDATE tasks SET today_on = ?, today_at = ?, today_by = 'human', today_no = 1 WHERE id = ?").run(day(-1), ago(1), T.carried.id);
db.prepare("UPDATE tasks SET today_on = ?, today_at = ?, today_by = 'human', today_no = 2 WHERE id = ?").run(day(-2), ago(2), T.carried2.id);
db.prepare("INSERT INTO task_deps (task_id, depends_on, created_at, created_by) VALUES (?, ?, ?, 'human')").run(T.blocked.id, T.mine.id, new Date().toISOString());
await req("POST", "/api/questions", { taskId: T.asked.id, text: "**何の話か**: 表の件です。どちらにしますか。", options: ["左", "右"], purpose: "表を決めるため" }, AI);
await req("PATCH", `/api/tasks/${T.mine.id}`, { today: true });
await req("PATCH", `/api/tasks/${T.mine.id}`, { todayNo: "toggle" });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 0. AI は、読むのも選ぶのも断る
  const denied = [await req("GET", "/api/today", null, AI), await req("POST", "/api/today", { pick: { id: T.late.id } }, AI), await req("POST", "/api/today", { skip: { id: T.late.id } }, AI)].map((r) => r.status);
  check("0. AI の鍵は、候補を読めず、選べない", denied.every((s) => s === 403) && row(T.late.id).d === null && row(T.late.id).s === null, JSON.stringify(denied));

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: process.env.TZ, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await phone.newPage();
  m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await m.goto(`${B}/`);
  const box = m.locator(".today-group .cands");
  await box.waitFor({ timeout: 20_000 });
  const ids = () => box.locator(".cand").evaluateAll((els) => els.map((e) => e.getAttribute("data-cand")));
  const settled = async (want) => {
    const key = want.map((t) => t.id).join();
    for (let i = 0; i < 40; i++) {
      if ((await ids()).join() === key) return true;
      await m.waitForTimeout(200);
    }
    return false;
  };
  const candOf = (t) => box.locator(`.cand[data-cand="${t.id}"]`);
  const mineRows = m.locator(".today-group-rows .today-row:not(.daily)");

  // 1. 3つの訳から1件ずつ
  check("1. 前に決めた物・締切・待ちの順に、1件ずつ出る", await settled([T.carried, T.late, T.wait]), JSON.stringify(await box.locator(".cand-title").allTextContents()));
  check("1. 訳の1行", JSON.stringify(await box.locator(".cand-why").allTextContents()) === JSON.stringify([`${md(day(-1))} に決めて、残っています`, "締切を2日過ぎています", `相手を待って12日。締切は ${md(day(3))} です`]), JSON.stringify(await box.locator(".cand-why").allTextContents()));
  check("1. 出していない物は、数だけ(AI の物・前の段を待つ物・待ち始めた物は数えない)", (await textOf(box.locator(".cands-more"))) === "ほか 2件", await textOf(box.locator(".cands-head")));
  check("1. 決めた物は1件のまま。アプリは旗を立てない", (await mineRows.count()) === 1 && [T.carried, T.late, T.wait, T.now].every((t) => row(t.id).d !== today));
  check("1. 要対応・停滞・朝の報告の欄は無い", (await m.locator(".attention-strip, .radar, .stall-card, .chip-stale").count()) === 0);
  const tops = await m.evaluate(() => [".today-group", ".goals-card", ".horizon-group"].map((s) => document.querySelector(s)?.getBoundingClientRect().top ?? null));
  check("1. 今日やるが、目標と一覧より上", tops[0] !== null && tops.slice(1).every((t) => t === null || t > tops[0]), JSON.stringify(tops));
  check("1. スマホは横に動かない", (await noOverflow(m)) <= 0, String(await noOverflow(m)));
  await m.screenshot({ path: `${SP}/cd1781-phone.png` });

  // 2. 選ぶと、次の番号が付いて上へ移る。続けて当たった指は、上がってきた次の候補を選ばない
  await m.waitForTimeout(1600);
  const go = candOf(T.carried).locator(".cand-go");
  await go.scrollIntoViewIfNeeded();
  const at = await go.boundingBox();
  const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
  await m.touchscreen.tap(x, y);
  await m.waitForTimeout(500);
  await m.touchscreen.tap(x, y);
  check("2. 空いた所に、次の候補が出る", await settled([T.carried2, T.late, T.wait]), JSON.stringify(await box.locator(".cand-title").allTextContents()));
  check("2. 決めた物に移り、次の番号が付く", (await mineRows.count()) === 2 && row(T.carried.id).d === today && row(T.carried.id).n === 2, JSON.stringify(row(T.carried.id)));
  check("2. 続けて当たった指で、次の候補を選ばない", row(T.carried2.id).d !== today && row(T.late.id).d === null);

  // 3. きょうは出さない → 元に戻す → もう一度出さない → 読み直しても出ない
  await m.waitForTimeout(1600);
  await candOf(T.late).locator(".cand-skip").tap();
  check("3. 「きょうは出さない」で、次の締切の物に替わる", await settled([T.carried2, T.now, T.wait]), JSON.stringify(await box.locator(".cand-title").allTextContents()));
  await m.locator(".app-toast", { hasText: "きょうは出しません: CD1781 本を返す" }).getByRole("button", { name: "元に戻す" }).tap();
  check("3. 「元に戻す」で、また出る", (await settled([T.carried2, T.late, T.wait])) && row(T.late.id).s === null);
  await m.waitForTimeout(1600);
  await candOf(T.late).locator(".cand-skip").tap();
  await settled([T.carried2, T.now, T.wait]);
  await m.reload();
  await box.waitFor({ timeout: 20_000 });
  check("3. 読み直しても出ない。締切と状態は変わらない", (await settled([T.carried2, T.now, T.wait])) && row(T.late.id).s === today && row(T.late.id).status === "todo");

  // 4. 旗を外すと、前に決めた日を思い出して候補に戻る
  await mineRows.filter({ hasText: "写真を選ぶ" }).locator(".today-flag").tap();
  check("4. 旗を外すと、前に決めた日のまま候補に戻る", (await settled([T.carried, T.now, T.wait])) && row(T.carried.id).d === day(-1), JSON.stringify(row(T.carried.id)));

  // 5. 待ちの行の日数
  const waitLine = m.locator(".row-wrap", { hasText: "修理の見積を受け取る" }).locator(".waiting-days");
  check("5. 待ちの行に、待った日数が出る", (await textOf(waitLine)) === "12日", await textOf(waitLine));

  // 6. 決めた物が5件で、候補は1行
  for (const t of ["一つ目", "二つ目", "三つ目", "四つ目"]) await req("PATCH", `/api/tasks/${(await add(t)).id}`, { today: true });
  await m.reload();
  const line = m.locator(".cands-fold");
  await line.waitFor({ timeout: 20_000 }).catch(() => {});
  check("6. 決めた物が5件で、候補は1行と数だけ", (await textOf(line)).startsWith("候補 4件(アプリが出した物)") && (await m.locator(".cand").count()) === 0, await textOf(line));
  await line.tap();
  check("6. 「見る」で開き、「たたむ」で戻る", (await box.locator(".cand").count()) === 3 && (await box.getByRole("button", { name: "たたむ" }).tap().then(() => line.waitFor({ timeout: 5000 })).then(() => true, () => false)));
  await phone.close();

  // 7. PC。決めた物が無い日
  db.prepare("UPDATE tasks SET today_on = NULL, today_no = NULL WHERE today_on = ?").run(today);
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: process.env.TZ, deviceScaleFactor: 2 });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await pc.newPage();
  p.on("pageerror", (e) => errors.push(`PC: ${String(e)}`));
  await p.goto(`${B}/`);
  await p.locator(".cands").waitFor({ timeout: 20_000 });
  check("7. 何も決めていない日は、候補から選べると書く", (await textOf(p.locator(".today-group"))).includes("まだ決めていません。下の候補から選べます"), await textOf(p.locator(".today-group")));
  check("7. PC は横に動かない", (await noOverflow(p)) <= 0);
  await p.screenshot({ path: `${SP}/cd1781-PC.png` });
  await p.locator(".cand-title").first().click();
  check("7. 題名を押すと、タスクが開く", await p.locator(".detail-main").first().waitFor({ timeout: 10_000 }).then(() => true, () => false));
  await pc.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  db.prepare("UPDATE tasks SET status = 'archived' WHERE title LIKE 'CD1781%'").run();
  db.prepare("UPDATE tasks SET today_skip = NULL").run();
  db.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
