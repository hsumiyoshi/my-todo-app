import Database from "better-sqlite3";
import { chromium } from "playwright-core";
// #1524: ホームの計画の「今の1件」(誰の番か・締切・詰まり)と、段の一覧。#1776 から、計画の名前を押すと開く。
// 節目を読めない時は、前の「走っている計画」の欄に、今の1件と「その次」を出す(同じタスクは1回だけ)。
// 確かめる事:
// - 決めた詰まりが今の1件になり、題名の横に「詰まり」の印。後の段は「(1-4 の後)」と、何の後かを書く
// - 報告待ちの段は「あなたの番: 報告を読む」「事業AI が今日報告」。ほかの報告待ちは「ほかに あなたの番 1件」
// - 12日動いていない計画は「12日 動きなし」を赤く出し、カードの赤はそこだけ
// - スマホの幅で横にはみ出さない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json", origin: B };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const BIZ = "claude-code:haruki";
const REPORT = "## 何の話か\nPC1524 の作業を終えました。\n\nあなたの分は、ありません。";
const add = async (title, extra = {}) => (await req("POST", "/api/tasks", { title, status: "todo", ...extra })).json.task;
const after = async (t, pre) => req("PUT", `/api/tasks/${t.id}/deps`, { dependsOn: [pre.id] });
/** 事業AI が作業し、報告した段(人間が選ぶ前) */
const reported = async (title) => {
  const t = await add(title, { assigneeType: "ai", assigneeId: BIZ });
  await mcp(BIZ, "claim_task", { task_id: t.id });
  await mcp(BIZ, "update_task", { id: t.id, status: "doing" });
  const r = await mcp(BIZ, "complete_task", { purpose: "画面の流れを試すため", id: t.id, report: REPORT });
  return { ...t, err: r.error };
};

// 種まき: 3つの計画
// 目利き: 1-4 を詰まりに決める。2-1 は 1-4 の後
const m14 = await add("【PC1524 目利き】1-4 腕3台を並べて比べる");
const m21 = await add("【PC1524 目利き】2-1 仕様を表で並べる");
await after(m21, m14);
const neckSet = await req("POST", "/api/chief/bottleneck", { action: "set", plan: "label:PC1524 目利き", task: m14.id });
// MuJoCo: M2c と M8 を事業AI が報告した。M7v は M2c の後
const m2c = await reported("【PC1524 MuJoCo】M2c 手首にカメラを付ける");
const m7v = await add("【PC1524 MuJoCo】M7v 学習を回す");
await after(m7v, m2c);
const m8 = await reported("【PC1524 MuJoCo】M8 結果をまとめる");
// 古い: 12日動いていない
const o1 = await add("【PC1524 古い】O1 本を選ぶ");
const o2 = await add("【PC1524 古い】O2 読む");
const db = new Database(process.env.E2E_DB ?? "");
const old = new Date(Date.now() - 12 * 86_400_000).toISOString();
db.prepare("UPDATE tasks SET updated_at = ? WHERE id IN (?, ?)").run(old, o1.id, o2.id);
check("0. 種まき", neckSet.status === 200 && !m2c.err && !m8.err && !!o2?.id, JSON.stringify({ neck: neckSet.status, m2c: m2c.err, m8: m8.err }));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
/** ホームの計画を全部出す(#1776: 上に3つまで出し、残りは1行にたたむ) */
const openPlans = async (page) => {
  const card = page.locator(".goals-card.strong");
  await card.locator(".mile-week").waitFor({ timeout: 15_000 });
  for (const f of await card.locator('.mile-fold[aria-expanded="false"]').elementHandles()) await f.click();
  return card;
};
/** 計画の名前を押し、今の1件と段の一覧を開く。返すのは計画の行 */
const openPlan = async (page, key) => {
  const row = page.locator(`.goals-card.strong li[data-plan="${key}"]`);
  const name = row.locator("button.mile-plan-name");
  await name.waitFor({ timeout: 10_000 });
  if ((await name.getAttribute("aria-expanded")) !== "true") await name.click();
  await row.locator(".mile-inside").waitFor({ timeout: 10_000 });
  return row;
};
const textOf = async (loc) => ((await loc.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
/** カード(段の一覧を除く)の文字。行は display: contents なので、子を全部つなぐ */
const cardText = async (row) => (await row.locator(":scope > :not(.plan-steps)").allTextContents()).join(" ").replace(/\s+/g, " ");
/** 計画の行(カード)の中で、赤(--danger)で書かれた物の文字 */
const redTexts = (page, key) =>
  page.evaluate((k) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--danger)";
    document.body.appendChild(probe);
    const red = getComputedStyle(probe).color;
    probe.remove();
    const row = document.querySelector(`.goals-card li[data-plan="${k}"] .mile-inside`);
    return [...(row?.querySelectorAll(":scope > *:not(.plan-steps), :scope > *:not(.plan-steps) *") ?? [])]
      .filter((el) => el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && getComputedStyle(el).color === red)
      .map((el) => el.textContent.trim());
  }, key);

try {
  for (const [label, options] of [
    ["PC", { viewport: { width: 1280, height: 900 } }],
    ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
  ]) {
    const ctx = await browser.newContext({ timezoneId: "Asia/Tokyo", ...options });
    // #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
    await ctx.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
    await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${label}: ${String(e)}`));
    await p.goto(`${B}/`);
    await openPlans(p);

    // 1. 目利き: 決めた詰まりが今の1件。段の一覧に「(1-4 の後)」
    const mk = await openPlan(p, "label:PC1524 目利き");
    const mkCur = mk.locator(".plan-cur");
    const mkText = await textOf(mkCur);
    check(`${label} 1. 頭の札は「あなたがやる」`, (await textOf(mkCur.locator(".plan-turn"))) === "あなたがやる", mkText);
    check(`${label} 1. 今の1件は決めた詰まりで、「詰まり」の印`, (await textOf(mkCur.locator(".plan-cur-title"))) === "1-4 腕3台を並べて比べる" && (await textOf(mkCur.locator(".plan-neck-mark"))) === "詰まり", mkText);
    check(`${label} 1. 自分で始められるので「⚑ 今日やる」`, (await mkCur.getByRole("button", { name: "⚑ 今日やる" }).count()) === 1);
    check(`${label} 1. 後の段は、何の後かを書く`, (await textOf(mk.locator(".plan-steps .plan-step", { hasText: "2-1 仕様" }).locator(".plan-step-blocked"))) === "(1-4 の後)");
    check(`${label} 1. 「前提待ち」「これが詰まり」「止まっている所」の言葉は出さない`, !/前提待ち|これが詰まり|止まっている所|最後に動いた/.test((await mk.allTextContents()).join(" ")));

    // 2. MuJoCo: 報告待ち。誰がいつ報告したか。ほかの報告待ちは数だけ
    const mj = await openPlan(p, "label:PC1524 MuJoCo");
    const mjCur = mj.locator(".plan-cur");
    const mjText = await textOf(mjCur);
    check(`${label} 2. 頭の札は「あなたの番: 報告を読む」`, (await textOf(mjCur.locator(".plan-turn"))) === "あなたの番: 報告を読む" && (await mjCur.locator(".plan-turn.you").count()) === 1, mjText);
    check(`${label} 2. 今の1件は最初の報告待ちの段`, (await textOf(mjCur.locator(".plan-cur-title"))) === "M2c 手首にカメラを付ける", mjText);
    check(`${label} 2. 「事業AI が今日報告」`, (await textOf(mjCur.locator(".plan-reported"))) === "事業AI が今日報告", mjText);
    check(`${label} 2. 報告待ちには「今日やる」を出さない`, (await mjCur.getByRole("button", { name: "⚑ 今日やる" }).count()) === 0);
    check(`${label} 2. ほかの報告待ちは数だけ。一覧がもう下にあるので、押す物にしない`, mjText.includes("ほかに あなたの番 1件") && (await mjCur.getByRole("button", { name: "ほかに あなたの番 1件" }).count()) === 0, mjText);
    const m8Row = mj.locator(".plan-steps .plan-step", { hasText: "M8 結果をまとめる" });
    check(`${label} 2. 段の一覧の M8 に「あなたの番: 報告を読む」`, (await textOf(m8Row.locator(".plan-step-turn"))) === "あなたの番: 報告を読む");
    check(`${label} 2. 段の一覧の M7v は「(M2c の後)」`, (await textOf(mj.locator(".plan-steps .plan-step", { hasText: "M7v" }).locator(".plan-step-blocked"))) === "(M2c の後)");
    check(`${label} 2. カードと段の一覧は横にはみ出さない`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await mj.locator(".mile-plan-name").scrollIntoViewIfNeeded();
    await p.screenshot({ path: `${SP}/pc1524-${label}.png` });

    // 3. 古い: 12日動いていない。赤はそこだけ
    const od = await openPlan(p, "label:PC1524 古い");
    const idle = od.locator(".plan-cur .plan-idle");
    check(`${label} 3. 「12日 動きなし」を赤く出す`, (await textOf(idle)) === "12日 動きなし" && (await od.locator(".plan-idle.warn").count()) === 1, await textOf(od.locator(".plan-cur")));
    const reds = await redTexts(p, "label:PC1524 古い");
    check(`${label} 3. カードの赤は1か所だけ`, reds.length === 1 && reds[0] === "12日 動きなし", JSON.stringify(reds));
    check(`${label} 3. 今日動いた計画には動きなしの札を出さない`, (await mj.locator(".plan-idle").count()) === 0 && (await mk.locator(".plan-idle").count()) === 0);

    // 4. 節目を読めない時: 前の「走っている計画」の欄に、今の1件とその次。同じタスクは1回だけ
    await p.route("**/api/milestones", (r) => r.fulfill({ status: 500, body: "{}" }));
    await p.reload();
    const strip = p.locator("section.plans-strip");
    await strip.waitFor({ timeout: 15_000 });
    const more = strip.locator('.plan-more button[aria-expanded="false"]');
    for (let i = await more.count(); i > 0; i--) await more.first().click();
    const old = strip.locator('li.plan-row[data-plan="label:PC1524 目利き"]');
    const oldAll = await cardText(old);
    check(`${label} 4. 節目を読めない時は、前の欄。その次は何の後かを書く`, (await textOf(old.locator(".plan-next.after"))) === "その次: 2-1 仕様を表で並べる(1-4 の後)", oldAll);
    check(`${label} 4. 同じタスクは1回だけ`, oldAll.split("1-4 腕3台").length === 2 && oldAll.split("2-1 仕様").length === 2, oldAll);
    const mjOld = strip.locator('li.plan-row[data-plan="label:PC1524 MuJoCo"]');
    await mjOld.getByRole("button", { name: "ほかに あなたの番 1件" }).click();
    check(`${label} 4. 「ほかに あなたの番 1件」を押すと、段の一覧が開く`, (await mjOld.locator(".plan-steps .plan-step", { hasText: "M8 結果をまとめる" }).count()) === 1);
    await ctx.close();
  }
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
