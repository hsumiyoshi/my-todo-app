import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1754: 秘書の朝の報告。止まっているタスクから、きょう人間に聞く事を多くて3件、ホームの頭に出す。
// 確かめる事: 3件の中身(後ろで待つ物・訳・案の文・あなたの分・AI の分・押すと起きる事(#1775))・案のボタン・「返事を書く」「もう聞かない」「元に戻す」・AI に返事を頼む案・
// AI の質問を待つ物は「質問に答える」だけ・答えた後は1行・たたむと覚える・報告の無い日は何も出さない・AI の鍵は 403・
// 見立ての無い朝(鍵が無い)の札・PC とスマホ(390px)で横に動かない・ページのエラーが無い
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
const req = async (m, p, b, ai) => {
  const headers = ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
  const r = await fetch(B + p, { method: m, headers, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const db = new Database(process.env.E2E_DB ?? "");
const waitFor = async (fn, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((ok) => setTimeout(ok, 200));
  }
};
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const textOf = async (loc) => ((await loc.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
const AI = "claude-code:haruki";
const add = async (title, extra = {}) => (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "human", ...extra })).json.task;
const statusOf = (id) => db.prepare("SELECT status FROM tasks WHERE id = ?").get(id).status;

// 種まき。報告は、5時に秘書の回が作る。ここでは、できた報告を置く
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const T = {
  go: await add("ST1754 本棚の置き場を決める", { scheduledDate: "2026-01-05" }),
  rest: await add("ST1754 古い机を直す"),
  question: await add("ST1754 棚板の色を決める", { assigneeType: "ai", assigneeId: AI }),
};
const waits = [];
for (const t of ["ST1754 棚板を買う", "ST1754 本を運ぶ", "ST1754 箱を捨てる", "ST1754 照明を付ける"]) waits.push(await add(t));
for (const w of waits) db.prepare("INSERT INTO task_deps (task_id, depends_on, created_at, created_by) VALUES (?, ?, ?, 'human')").run(w.id, T.go.id, new Date().toISOString());
db.prepare("UPDATE tasks SET status = 'waiting' WHERE id = ?").run(T.question.id);
const wipe = () => {
  for (const t of ["stall_items", "stall_reports"]) db.prepare(`DELETE FROM ${t}`).run();
};
const seed = (items, over = {}) => {
  wipe();
  const id = db.prepare("INSERT INTO stall_reports (day, made_by, note, ai_only, waiting, created_at) VALUES (?, 'ai', ?, ?, ?, ?)").run(today, over.note ?? null, over.aiOnly ?? 4, over.waiting ?? 6, new Date().toISOString()).lastInsertRowid;
  items.forEach((it, i) =>
    db
      .prepare("INSERT INTO stall_items (report_id, pos, task_id, facts, why, plan, into_id, step, ai_part, ai_id, asked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, i + 1, it.task.id, it.facts, it.why ?? null, it.plan ?? null, null, it.step ?? null, it.aiPart ?? null, it.aiId ?? null, it.asked ?? 0)
  );
};
const THREE = [
  { task: T.go, facts: "予定日 1/5 を過ぎた・後ろで4件が待つ・6日 進んでいない", why: "置ける壁の幅を測っていないので、棚の大きさが決まらない", plan: "go", step: "窓の横の壁の幅を測り、数字を1つ返す", aiPart: "幅に入る棚を3つ比べる", aiId: AI, asked: 1 },
  { task: T.rest, facts: "予定日を4回動かした・12日 進んでいない", why: "直す部品がまだ売られていないかもしれない", plan: "rest", step: "部品の名前を写真に撮る" },
  { task: T.question, facts: "予定日 1/5 を過ぎた", why: "白と黒の見本を見ていない", plan: "go", step: "写真を見て、どちらかを選ぶ" },
];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  // 朝7時より前は、報告があっても出さない(サーバーの時計で見る)。この組は、昼の時刻に流す
  const hour = Number(new Date().toLocaleString("en-US", { timeZone: "Asia/Tokyo", hour: "2-digit", hourCycle: "h23" }));
  seed(THREE);
  const aiGet = await req("GET", "/api/stall", null, AI);
  const aiPost = await req("POST", "/api/stall", { id: 1, act: "use" }, AI);
  check("0. AI の鍵は 403", aiGet.status === 403 && aiPost.status === 403, `${aiGet.status} ${aiPost.status}`);
  const noKey = await fetch(`${B}/api/stall`);
  check("0. 鍵なしは 401", noKey.status === 401, String(noKey.status));
  if (hour < 7) {
    check("0. 朝7時より前は、報告を返さない", (await req("GET", "/api/stall")).json.report === null);
    console.log("朝7時より前なので、画面は確かめない");
  } else {
    const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo", deviceScaleFactor: 2 });
    await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await pc.newPage();
    p.on("pageerror", (e) => errors.push(`PC: ${String(e)}`));

    // 1. 3件の中身
    await p.goto(`${B}/`);
    const card = p.locator(".stall-card");
    await card.waitFor({ timeout: 15_000 });
    check("1. 見出しは「きょう、あなたに聞くのは3件です」", (await textOf(card.locator(".stall-title"))) === "きょう、あなたに聞くのは3件です");
    const item = (n) => card.locator(".stall-item").nth(n);
    const first = await textOf(item(0));
    for (const s of ["ST1754 本棚の置き場を決める", "後ろで4件が待つ", "待っている物: ST1754 棚板を買う / ST1754 本を運ぶ / ST1754 箱を捨てる", "止まっている訳", "置ける壁の幅を測っていない", "きょう始める。事業AIにも手伝いを頼む", "あなたの分", "窓の横の壁の幅を測り", "事業AIの分", "幅に入る棚を3つ比べる"])
      check(`1. 1件目に「${s}」`, first.includes(s), first);
    check("1. 担当の AI に聞いた物と、秘書の見立てだけの物を書き分ける", first.includes("(担当の AI に聞いた)") && !first.includes("の見立て") && (await textOf(item(1))).includes("の見立て"), await textOf(item(1)));
    check("1. ボタンは、案ごとに何が起きるかを書く", (await textOf(item(0).locator(".stall-use"))) === "きょう始めて、事業AIにも頼む" && (await textOf(item(1).locator(".stall-use"))) === "「いつか」に移す");
    check("1. 押すと起きる事を、ボタンのすぐ下に書く", (await textOf(item(0).locator(".stall-press"))) === "押すと、このタスクがホームの「今日やる」に入ります。事業AIには、手伝いの頼みが届きます" && (await textOf(item(1).locator(".stall-press"))).startsWith("押すと、このタスクは「いつか」(Backlog)に移り"), await textOf(item(0).locator(".stall-press")));
    const gap = await item(0).evaluate((el) => el.querySelector(".stall-press").getBoundingClientRect().top - el.querySelector(".stall-use").getBoundingClientRect().bottom);
    check("1. 説明は、案のボタンのすぐ下", gap >= 0 && gap <= 12, String(gap));
    check("1. 一語の案(進める・分ける)と「違う」を出さない", (await card.locator("dd, button").allTextContents()).every((s) => !["進める", "分ける", "違う", "合流する", "寝かせる"].includes(s.trim())));
    check("1. AI の質問を待つ物は「質問に答える」と「もう聞かない」だけ", JSON.stringify(await item(2).locator(".stall-acts button").allTextContents()) === JSON.stringify(["質問に答える", "もう聞かない"]), JSON.stringify(await item(2).locator(".stall-acts button").allTextContents()));
    check("1. 終わりの1行に、AI だけで進む物と前の段を待つ物の数", (await textOf(card.locator(".stall-foot"))).includes("AI だけで進む 4件・前の段が済めば動く 6件"));
    check("1. PC は横に動かない", (await noOverflow(p)) <= 0);
    await card.screenshot({ path: `${SP}/st1754-PC.png` });

    // 2. 進める: 今日やるに上がり、AI に頼むコメントが付く
    await item(0).locator(".stall-use").click();
    await item(0).locator(".stall-done").waitFor({ timeout: 10_000 });
    check("2. 答えた物は1行になる", (await textOf(item(0).locator(".stall-done"))) === "「今日やる」に入れました。事業AIに頼みました" && (await item(0).locator(".stall-acts").count()) === 0, await textOf(item(0)));
    check("2. 今日やるに上がる", !!db.prepare("SELECT today_on FROM tasks WHERE id = ?").get(T.go.id).today_on);
    const said = db.prepare("SELECT actor, detail FROM activity_log WHERE task_id = ? AND action = 'comment' ORDER BY id DESC LIMIT 1").get(T.go.id);
    check("2. AI あてのコメントを、人間として書く", said?.actor === "human" && JSON.parse(said.detail).to === AI && JSON.parse(said.detail).text.includes("AI がする事: 幅に入る棚を3つ比べる"), JSON.stringify(said));
    check("2. 見出しの数が減る", (await textOf(card.locator(".stall-title"))) === "きょう、あなたに聞くのは2件です");

    // 3. 寝かせる → 元に戻す → 返事を書く
    await item(1).locator(".stall-use").click();
    await waitFor(() => statusOf(T.rest.id) === "backlog");
    check("3. 「いつかに移す」で Backlog になる", statusOf(T.rest.id) === "backlog");
    await item(1).locator(".stall-undo").click();
    await waitFor(() => statusOf(T.rest.id) === "todo");
    await item(1).locator(".stall-reply").waitFor({ timeout: 10_000 });
    check("3. 「元に戻す」で Todo に戻り、また答えられる", statusOf(T.rest.id) === "todo");
    await item(1).locator(".stall-reply").click();
    check("3. 空のままでは送れない", await item(1).locator(".stall-send").isDisabled());
    await item(1).locator("textarea").fill("部品は1月に入る。それまで待つ");
    await item(1).locator(".stall-send").click();
    await item(1).locator(".stall-done").waitFor({ timeout: 10_000 });
    const back = db.prepare("SELECT detail FROM activity_log WHERE task_id = ? AND action = 'comment' ORDER BY id DESC LIMIT 1").get(T.rest.id);
    check("3. 返事は、タスクのコメントになる", JSON.parse(back?.detail ?? "{}").text === "部品は1月に入る。それまで待つ", JSON.stringify(back));

    // 4. 質問の物は、タスクが開く。「もう聞かない」を押すと、もう聞かない
    await item(2).locator(".stall-answer").click();
    const detail = p.locator(".detail-main").first();
    check("4. 「質問に答える」でタスクが開く", await detail.waitFor({ timeout: 10_000 }).then(() => true, () => false));
    await p.goto(`${B}/`);
    await card.waitFor({ timeout: 15_000 });
    await item(2).locator(".stall-wrong").click();
    await item(2).locator(".stall-done").waitFor({ timeout: 10_000 });
    check("4. 「もう聞かない」で「この物は、もう聞きません」", (await textOf(item(2).locator(".stall-done"))).startsWith("この物は、もう聞きません"));
    check("4. 全部答えると「きょう聞く事は、終わりました」", (await textOf(card.locator(".stall-title"))) === "きょう聞く事は、終わりました");
    await card.screenshot({ path: `${SP}/st1754-done-PC.png` });

    // 5. たたむと、読み直してもたたんだまま
    await card.locator(".stall-fold").click();
    await p.reload();
    await card.waitFor({ timeout: 15_000 });
    check("5. たたむと、読み直してもたたんだまま", (await card.locator(".stall-item").count()) === 0 && (await textOf(card.locator(".stall-fold"))) === "開く");
    await card.locator(".stall-fold").click();
    check("5. 開くと、また出る", (await card.locator(".stall-item").count()) === 3);

    // 6. 聞く物の無い日は、何も出さない
    seed([]);
    await p.reload();
    await p.locator(".view-title").waitFor({ timeout: 15_000 });
    await p.waitForLoadState("networkidle").catch(() => {});
    check("6. 聞く物の無い日は、札を出さない", (await p.locator(".stall-card").count()) === 0);
    await pc.close();

    // 7. スマホ: 見立ての無い朝の札と、中身のある札
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await phone.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const m = await phone.newPage();
    m.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
    seed([{ task: T.rest, facts: "予定日を4回動かした・12日 進んでいない" }], { note: "秘書の見立てを作れませんでした。数えて分かる事だけを出します" });
    db.prepare("DELETE FROM activity_log WHERE task_id = ? AND action = 'comment'").run(T.rest.id);
    await m.goto(`${B}/`);
    const mc = m.locator(".stall-card");
    await mc.waitFor({ timeout: 15_000 });
    check("7. 見立ての無い朝は、訳の1行と「「今日やる」に入れる」", (await textOf(mc.locator(".stall-note"))).startsWith("秘書の見立てを作れませんでした") && (await textOf(mc.locator(".stall-use"))) === "「今日やる」に入れる" && (await mc.locator(".stall-body dt").count()) === 0, await textOf(mc));
    seed(THREE);
    db.prepare("DELETE FROM activity_log WHERE task_id = ? AND action = 'comment'").run(T.go.id);
    await m.reload();
    await mc.locator(".stall-item").nth(2).waitFor({ timeout: 15_000 });
    check("7. スマホは横に動かない", (await noOverflow(m)) <= 0, String(await noOverflow(m)));
    const inside = await mc.evaluate((el) => [...el.querySelectorAll("button, dd, p")].every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
    check("7. 文とボタンは画面の中", inside);
    const stacked = await mc.locator(".stall-body").first().evaluate((el) => el.querySelector("dd").getBoundingClientRect().top >= el.querySelector("dt").getBoundingClientRect().bottom - 1);
    check("7. 名前と文を縦に積む", stacked);
    await mc.screenshot({ path: `${SP}/st1754-phone.png` });

    // 8. AI の返事を待つ物(#1775): 案は「返事を頼む」。押すと、AI あてのコメントだけが付く
    seed([{ task: T.rest, facts: "予定日を4回動かした・3日 進んでいない", why: "コメントに「始める」と書いたのに、AI の案内がまだ無い", plan: "nudge", step: "案内が届いたら、写真を1枚撮る", aiPart: "直す手順を、3つに分けて書く", aiId: AI }]);
    await m.reload();
    await mc.locator(".stall-item").first().waitFor({ timeout: 15_000 });
    const nudge = await textOf(mc);
    for (const s of ["事業AIに、返事を頼む", "事業AIの分", "直す手順を、3つに分けて書く", "あなたの分", "案内が届いたら、写真を1枚撮る", "「返事をください」というコメントが事業AIに届きます"]) check(`8. 返事を頼む案に「${s}」`, nudge.includes(s), nudge);
    const rows = (await mc.locator(".stall-who").allTextContents()).map((s) => s.trim());
    check("8. 先に動く AI の分が上", JSON.stringify(rows) === JSON.stringify(["事業AIの分", "あなたの分"]), JSON.stringify(rows));
    await mc.screenshot({ path: `${SP}/st1754-nudge-phone.png` });
    await m.waitForTimeout(1600);
    await mc.locator(".stall-use").click();
    await mc.locator(".stall-done").waitFor({ timeout: 10_000 });
    const asked = JSON.parse(db.prepare("SELECT detail FROM activity_log WHERE task_id = ? AND action = 'comment' ORDER BY id DESC LIMIT 1").get(T.rest.id)?.detail ?? "{}");
    check("8. 押すと、AI あてに「返事をください」と書く", asked.to === AI && asked.text.startsWith("返事をください。") && (await textOf(mc.locator(".stall-done"))) === "事業AIに、返事を頼みました", JSON.stringify(asked));
    check("8. 担当・状態は変わらず、今日やるにも入らない", JSON.stringify(db.prepare("SELECT status, assignee_type AS a, today_on AS d FROM tasks WHERE id = ?").get(T.rest.id)) === JSON.stringify({ status: "todo", a: "human", d: null }));
    await phone.close();
  }
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  // 後に流す組のホームに札と段を残さない
  wipe();
  db.prepare("UPDATE tasks SET status = 'archived' WHERE title LIKE 'ST1754%'").run();
  db.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
