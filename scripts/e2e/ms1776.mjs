import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1776: 「今週の目標」を、計画の節目(いつまでに、何ができているか)から自動で出す。
// 確かめる事:
// - 担当の AI が set_plan_milestones で書いた案を、「節目の案を見る」→ 窓の「この節目でよい」で決める
// - ホームのカードに、今の節目・締切・段の数・棒が出る。遅れた計画には、日を直す案。「よい」で動き、「元に戻す」で戻る
// - 「違う」で日はそのまま。訳を書くと、担当の AI の start_session に戻る
// - 節目の無い計画は、今週の段を仮に出す。上に出すのは3つまでで、残りの計画と、計画に入っていない物は1行にたたむ
// - 「計画の日程」の窓に、節目ごとの棒・はじめに決めた日・今日の線。スマホで横にはみ出さない
// 計画の名前と節目は、作り物。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json", origin: B }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const DEV = "claude-code:app-dev";
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": DEV, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const res = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
// 今週の目標の「今日」は朝4時で区切る
const now = new Date();
const jstHour = Number(now.toLocaleString("en-US", { timeZone: "Asia/Tokyo", hour: "numeric", hour12: false })) % 24;
const TODAY = new Date(now.getTime() - (jstHour < 4 ? 86_400_000 : 0)).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const D = (n) => new Date(new Date(`${TODAY}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

// ---- 種まき ----
const db = new Database(process.env.E2E_DB ?? "");
const made = [];
const plan = async (label, steps) => {
  const list = [];
  for (const [title, extra = {}] of steps) {
    const { doneOn, ...rest } = extra;
    const t = (await req("POST", "/api/tasks", { title: `【${label}】${title}`, status: "todo", ...rest })).json.task;
    if (doneOn) {
      await req("PATCH", `/api/tasks/${t.id}`, { status: "done" });
      db.prepare("UPDATE tasks SET completed_at = ? WHERE id = ?").run(`${doneOn}T03:00:00.000Z`, t.id);
    }
    db.prepare("UPDATE tasks SET created_at = ? WHERE id = ?").run(`${D(-20)}T03:00:00.000Z`, t.id);
    list.push(t);
    made.push(t);
  }
  return { key: `label:${label}`, label, ref: (i) => `#${list[i].seq}`, steps: list };
};
const ai = { assigneeType: "ai", assigneeId: DEV };
// 棚: 節目が今日まで。段が1つ、締切を1日過ぎている。1段に6日の速さ
const shelf = await plan("MS 棚づくり", [
  ["置き場所を測る", { ...ai, doneOn: D(-14) }],
  ["板の種類を選ぶ", { ...ai, doneOn: D(-8) }],
  ["板を切る", { ...ai, dueDate: D(-1) }],
  ["組み立てる", { dueDate: D(0) }],
  ["色を塗る", { dueDate: D(12) }],
  ["本を並べる", { dueDate: D(20) }],
]);
// 花壇: 節目がまだ無い。今日の段が5つ
const garden = await plan("MS 花壇", ["土を買う", "石を並べる", "苗を選ぶ", "水やりの道をつくる", "写真を撮る"].map((t) => [t, { ...ai, scheduledDate: D(0) }]));
// 動く計画・動かない計画
const moving = await plan("MS 動く", [["下見に行く", { dueDate: D(0) }], ["申し込む"]]);
const still = await plan("MS 先の話", [["資料を集める", { dueDate: D(60) }], ["比べる", { dueDate: D(70) }], ["決める", { dueDate: D(80) }]]);
const bulb = (await req("POST", "/api/tasks", { title: "MS1776 電球を替える", status: "todo", dueDate: D(0) })).json.task;
made.push(bulb);

const wanted = (await mcp("start_session", {})).milestones ?? [];
check("0. 担当の AI の start_session に、節目を頼む計画が出る(担当の段がある、節目の無い計画)", wanted.some((w) => w.key === shelf.key) && wanted.some((w) => w.key === garden.key) && !wanted.some((w) => w.key === still.key), JSON.stringify(wanted.map((w) => w.key)));
const draft = await mcp("set_plan_milestones", {
  plan: shelf.label,
  milestones: [
    { text: "棚の形と板が決まっている", due: D(-7), steps: [shelf.ref(0), shelf.ref(1)] },
    { text: "棚が立ち、物を置ける", due: D(0), steps: [shelf.ref(2), shelf.ref(3)] },
    { text: "色が塗られ、本が並んでいる", due: D(20), steps: [shelf.ref(4), shelf.ref(5)] },
  ],
});
check("0. AI が節目の案を書ける", !draft.error, draft.error ?? "");

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (options) => {
  const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...options });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, p };
};
const text = async (loc) => ((await loc.first().textContent({ timeout: 5000 }).catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
const row = (p, key) => p.locator(`.goals-card.strong li[data-plan="${key}"]`);
const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
try {
  const { ctx, p } = await open({ viewport: { width: 1280, height: 1100 } });
  await p.goto(`${B}/`);
  const card = p.locator(".goals-card.strong");
  await card.waitFor({ timeout: 20_000 });

  // 1. 決める前: 節目の案がある計画は、今週の段を仮に出して「節目の案を見る」
  check("1. 見出しに「計画から自動で出ています」", (await text(card.locator(".goals-head"))).includes("計画から自動で出ています"));
  check("1. 毎週えらぶ欄・書く欄は無い", (await p.locator(".three-week, .goals-card input").count()) === 0);
  const s0 = row(p, shelf.key);
  check("1. 節目の無い計画は、今週の段を仮に出す", (await text(s0)).includes("節目がまだ無いので、タスクの予定日から仮に出しています"), await text(s0));
  await p.locator(".goals-card").screenshot({ path: `${SP}/ms1776-before.png` });
  await s0.locator(".mile-draft").click();
  const win = p.locator(".miles-body");
  await win.waitFor({ timeout: 10_000 });
  const cardText = await text(win.locator(".miles-card"));
  check("1. 窓に、節目の案が3つ。日と段の数", (await win.locator(".miles-list .miles-row").count()) === 3 && cardText.includes("② 棚が立ち、物を置ける") && cardText.includes(md(D(20))), cardText);
  await p.screenshot({ path: `${SP}/ms1776-draft.png` });
  await win.getByRole("button", { name: "この節目でよい" }).click();
  await p.locator(".mile-track").first().waitFor({ timeout: 10_000 });
  check("1. 「この節目でよい」を押すと、日程が出る", (await p.locator(".miles-list .mile-track").count()) === 3);
  check("1. 済んだ節目の棒は、別の色", (await p.locator(".mile-seg.done").count()) === 1);
  await p.keyboard.press("Escape");
  await win.waitFor({ state: "detached", timeout: 5000 });

  // 2. ホームのカードに、今の節目
  const s1 = row(p, shelf.key);
  await s1.locator(".mile-goal", { hasText: "② 棚が立ち、物を置ける" }).waitFor({ timeout: 10_000 });
  const t1 = await text(s1);
  check("2. 節目の文・締切・段の数・その次", t1.includes(`${md(D(0))} まで ・ タスク2件のうち0件が済み`) && t1.includes(`その次: ③ ${md(D(20))}`), t1);
  check("2. 棒は段の数だけ区切る", (await s1.locator(".mile-bar i").count()) === 2);
  check("2. 遅れている訳と、日を直す案", t1.includes("タスク2件のうち1件が、締切を1日過ぎています") && t1.includes(`②の日を、${md(D(0))} から ${md(D(12))} に動かしますか`) && t1.includes("タスク1件に約6日"), t1);
  check("2. 外との約束でない後ろの節目も動く事を書く", t1.includes(`③は ${md(D(24))} になります`), t1);

  // 3. 上に3つまで。残りはたたむ
  const top = await card.locator(".mile-plans > li").count();
  const g = row(p, garden.key);
  check("3. 上に出す計画は3つまで", top === 3, String(top));
  const folds = (await card.locator(".mile-fold").allTextContents()).map((t) => t.replace(/\s+/g, " "));
  check("3. 残りの計画と、計画に入っていない今週の物は、1行にたたむ", folds.some((f) => /今週は動かない計画 \d+つ/.test(f)) && folds.some((f) => /計画に入っていない今週の物: あなた\d+件・AI \d+件/.test(f)), JSON.stringify(folds));
  check("3. 段が5つの計画は、2つと「ほか3つ」", (await text(g)).includes("今週のタスク5件") && (await g.locator(".mile-steps li").count()) === 3 && (await text(g)).includes("ほか3つ"), await text(g));
  await g.getByRole("button", { name: "ほか3つ" }).click();
  check("3. 押すと、5つ全部が出る", (await g.locator(".mile-steps li").count()) === 6);
  for (const f of await card.locator('.mile-fold[aria-expanded="false"]').elementHandles()) {
    await f.click();
    await sleep(100);
  }
  check("3. たたんだ中に、動かない計画と電球の用事", (await text(row(p, still.key))).includes("次は") && (await text(card.locator(".mile-loose"))).includes("MS1776 電球を替える"));
  check("3. 動く計画(残り2段)は、計画の終わりを出す", (await row(p, moving.key).count()) === 1);
  await p.locator(".goals-card").screenshot({ path: `${SP}/ms1776-home.png` });
  // 計画の名前を押すと、今の1件と段の一覧が開く
  await s1.locator("button.mile-plan-name").click();
  check("3. 計画の名前を押すと、今の1件と段の一覧", (await s1.locator(".mile-inside .plan-steps .plan-step").count()) >= 6 && (await s1.locator(".mile-inside .plan-cur").count()) === 1);
  await s1.locator("button.mile-plan-name").click();

  // 4. 「よい」で動く → 元に戻す
  await sleep(1600);
  await s1.locator(".mile-ask .btn.primary").click();
  await p.locator(".app-toast", { hasText: "節目とタスクの日を動かしました" }).waitFor({ timeout: 10_000 });
  await s1.locator(".mile-meta", { hasText: `${md(D(12))} まで` }).first().waitFor({ timeout: 10_000 }).catch(() => {});
  const due = async (i) => (await req("GET", `/api/tasks/${shelf.steps[i].id}`)).json.task.dueDate;
  check("4. 「よい」で、節目と過ぎた段の日が動く", (await due(2)) === D(12) && (await due(3)) === D(0) && (await due(4)) === D(16), JSON.stringify([await due(2), await due(3), await due(4)]));
  check("4. 案は消える", (await s1.locator(".mile-ask").count()) === 0);
  await p.locator(".app-toast").getByRole("button", { name: "元に戻す" }).click();
  await s1.locator(".mile-ask").waitFor({ timeout: 10_000 });
  check("4. 「元に戻す」で、日と案が戻る", (await due(2)) === D(-1) && (await due(4)) === D(12), JSON.stringify([await due(2), await due(4)]));
  // もう一度「よい」を押し、日程を見る。見た後は、口で元に戻す
  await sleep(1600);
  const [res] = await Promise.all([p.waitForResponse((r) => r.url().endsWith("/api/milestones") && r.request().method() === "POST"), s1.locator(".mile-ask .btn.primary").click()]);
  const answer = (await res.json()).answer;
  await s1.locator(".mile-ask").waitFor({ state: "detached", timeout: 10_000 });
  // 日程の窓: はじめに決めた日が残る
  await s1.locator(".mile-open").click();
  await win.waitFor({ timeout: 10_000 });
  await win.locator(".mile-track").first().waitFor({ timeout: 10_000 });
  const sched = await text(win);
  check("4. 日程に、はじめに決めた日(ひし形)と今日の線", (await win.locator(".mile-was").count()) === 2 && (await win.locator(".mile-now").count()) >= 1 && sched.includes(md(D(0))) && sched.includes(md(D(12))), sched.slice(0, 200));
  await p.screenshot({ path: `${SP}/ms1776-schedule.png` });
  await p.keyboard.press("Escape");
  await win.waitFor({ state: "detached", timeout: 5000 });
  await req("POST", "/api/milestones", { undo: { answer } });
  await p.reload();
  await s1.locator(".mile-ask").waitFor({ timeout: 15_000 });

  // 5. 「違う」 → 日はそのまま。訳を書くと、担当の AI に戻る
  await sleep(1600);
  await s1.locator(".mile-ask").getByRole("button", { name: "違う" }).click();
  await s1.locator(".mile-done", { hasText: "日はそのままにしました" }).waitFor({ timeout: 10_000 });
  await s1.locator(".mile-why input").fill("MS1776 板は来月に届く");
  await s1.locator(".mile-why button").click();
  await p.locator(".app-toast", { hasText: "訳を残しました" }).waitFor({ timeout: 10_000 });
  check("5. 「違う」では、段の日は動かない", (await due(2)) === D(-1));
  const redo = ((await mcp("start_session", {})).milestones ?? []).find((w) => w.key === shelf.key);
  check("5. 訳は、担当の AI の start_session に出る", redo?.why === "redo" && redo?.note === "MS1776 板は来月に届く", JSON.stringify(redo ?? null));

  // 6. AI 画面: 1行に今週の節目。計画の一覧は出さない
  await p.goto(`${B}/ai`);
  await p.locator(".goals-card").first().waitFor({ timeout: 15_000 });
  const aiCard = await text(p.locator(".goals-card"));
  check("6. AI 画面のカードは、節目の文だけ", aiCard.includes(`今週: 棚が立ち、物を置ける(${md(D(0))})`) && (await p.locator(".goals-card .mile-plan").count()) === 0, aiCard);
  await ctx.close();

  // 7. スマホ: 1行にたたむ → 開く。横にはみ出さない
  const { ctx: pc, p: m } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await m.goto(`${B}/`);
  await m.locator(".goals-card.home-folded").waitFor({ timeout: 20_000 });
  check("7. スマホ: 1行に、今週の節目", (await text(m.locator(".goals-card .three-yesterday"))).startsWith("今週: "), await text(m.locator(".goals-card")));
  await m.locator(".goals-card .three-fold").tap();
  await m.locator(".goals-card.strong .mile-plan").first().waitFor({ timeout: 10_000 });
  check("7. スマホ: 開いても、横にはみ出さない", !(await wide(m)));
  await m.locator(".goals-card").screenshot({ path: `${SP}/ms1776-phone.png` });
  await m.locator(".goals-schedule").tap();
  await m.locator(".mile-track").first().waitFor({ timeout: 10_000 });
  const inside = await m.evaluate(() => [...document.querySelectorAll(".miles-body *")].every((e) => e.getBoundingClientRect().right <= window.innerWidth + 0.5));
  check("7. スマホ: 日程の窓も、横にはみ出さない", inside && !(await wide(m)));
  await m.screenshot({ path: `${SP}/ms1776-phone-schedule.png` });
  await pc.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", String(e).slice(0, 400));
} finally {
  await browser.close();
  for (const t of made) await req("DELETE", `/api/tasks/${t.id}`);
  db.close();
}
check("画面のエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
