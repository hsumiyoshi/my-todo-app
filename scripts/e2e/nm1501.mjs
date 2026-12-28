import { chromium } from "playwright-core";
// #1501: 計画の名前を、段の題名とは別の欄に持つ(人間が A を選んだ。質問673)。
// 確かめる事:
// - 名前を付けると、ホームの計画カードとテーマのページに、その名前が出る。段の題名は変わらない
// - テーマのページでは、段の題名での呼び方(【NM1501 目利き】)を名前の横に薄く添える
// - テーマのページの「名前」の行で書き直せる。30字で止まる。名前の無い計画は、前のとおりの名前
// - AI も set_plan_note の name で書ける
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
const AI = "claude-code:nm1501";
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const add = async (title, extra = {}) => (await req("POST", "/api/tasks", { title, status: "todo", ...extra })).json.task;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 種まき: 【名前】の計画と、親子の計画
await add("【NM1501 目利き】1-4 腕を比べる");
await wait(5);
await add("【NM1501 目利き】2-1 仕様を並べる");
const parent = await add("NM1501 絵の館");
await add("NM1501 実機に入れる", { parentId: parent.id });
await wait(5);
await add("NM1501 家族で使う", { parentId: parent.id });
const NAME = "腕の部品の良し悪しを見分ける";
const put = await req("PUT", "/api/plans/note", { key: "label:NM1501 目利き", name: NAME });
check("0. 画面の口で名前を書く", put.status === 200 && put.json?.note?.name === NAME, JSON.stringify(put.json));
const tooLong = await req("PUT", "/api/plans/note", { key: "label:NM1501 目利き", name: "あ".repeat(31) });
check("0. 31字の名前は断る(400)", tooLong.status === 400 && /名前は30字まで/.test(tooLong.json?.error ?? ""), JSON.stringify(tooLong.json));
// AI も書ける(set_plan_note の name)
const aiSet = await mcp("set_plan_note", { plan: `#${parent.seq}`, purpose: "家族で1週間使う" });
check("0. AI がメモを書ける", !aiSet.error && aiSet.note?.purpose === "家族で1週間使う", JSON.stringify(aiSet));
const plans = (await req("GET", "/api/plans")).json?.plans ?? [];
check("0. 計画の口に name が付く。名前の無い計画は null", plans.find((x) => x.key === "label:NM1501 目利き")?.name === NAME && plans.find((x) => x.key === parent.id)?.name === null);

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
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`PC: ${String(e)}`));

  // 1. ホームの計画カード: 名前を出す。段の題名は変えない
  await p.goto(`${B}/`);
  await openPlans(p);
  const row = await openPlan(p, "label:NM1501 目利き");
  const nameOf = async (r) => ((await r.locator(".mile-plan-name").textContent()) ?? "").replace(/^[▸▾]\s*/, "").trim();
  const title = row.locator(".mile-plan-name");
  check("1. 計画カードの題名は名前", (await nameOf(row)) === NAME, await title.textContent());
  check("1. 題名の説明に、段の題名での呼び方", ((await title.getAttribute("title")) ?? "").includes("【NM1501 目利き】"), await title.getAttribute("title"));
  check("1. 今の1件の題名は、段の題名のまま(【】は外して出す)", ((await row.locator(".plan-cur-title").textContent()) ?? "").trim() === "1-4 腕を比べる");
  const pRow = p.locator(`.goals-card li[data-plan="${parent.id}"]`);
  check("1. 名前の無い計画は、前のとおりの名前", (await nameOf(pRow)) === "NM1501 絵の館");

  // 2. テーマのページ: 名前と、段の題名での呼び方
  // 計画がどのテーマに入るかは、テーマの枠の設定で決まる。テーマの口で探す(どこにも入らなければ「テーマなし」)
  const themes = (await req("GET", "/api/themes")).json?.themes ?? [];
  const home = themes.find((t) => t.plans.some((x) => x.key === "label:NM1501 目利き"));
  const pHome = themes.find((t) => t.plans.some((x) => x.key === parent.id));
  check("2. テーマの口が計画を返す", !!home && !!pHome, JSON.stringify(themes.map((t) => [t.id, t.plans.length])));
  const slugOf = (t) => t?.id ?? "none";
  await p.goto(`${B}/themes/${slugOf(home)}`);
  const plan = p.locator(".theme-plan", { hasText: NAME });
  await plan.waitFor({ timeout: 10_000 });
  check("2. テーマのページの計画の名前", ((await plan.locator(".theme-plan-name").textContent()) ?? "").startsWith(NAME));
  check("2. 名前の横に、段の題名での呼び方", ((await plan.locator(".theme-plan-orig").textContent()) ?? "") === "【NM1501 目利き】");
  const pPlan = p.locator(".theme-plan", { hasText: "NM1501 絵の館" });
  if (slugOf(pHome) !== slugOf(home)) {
    await p.goto(`${B}/themes/${slugOf(pHome)}`);
    await pPlan.waitFor({ timeout: 10_000 });
  }
  check("2. 名前の無い計画には、添え書きを出さない", (await pPlan.locator(".theme-plan-orig").count()) === 0);
  if (slugOf(pHome) !== slugOf(home)) {
    await p.goto(`${B}/themes/${slugOf(home)}`);
    await plan.waitFor({ timeout: 10_000 });
  }

  // 3. 名前の行で書き直す
  await plan.locator(".theme-plan-head").click();
  const nameLine = plan.locator(".theme-note-line").filter({ has: p.locator(".theme-note-label", { hasText: "名前" }) });
  check("3. 名前の行は、メモの頭", ((await plan.locator(".theme-note-line .theme-note-label").first().textContent()) ?? "") === "名前");
  check("3. 名前の行に今の名前", ((await nameLine.locator(".theme-note-value").textContent()) ?? "") === NAME);
  await nameLine.getByRole("button", { name: "名前を書き直す" }).click();
  const input = nameLine.getByRole("textbox", { name: "名前を書く" });
  await input.fill("");
  await input.pressSequentially("あ".repeat(31), { delay: 0 });
  check("3. 入力は30字で止まる", ((await input.inputValue()) ?? "").length === 30);
  await input.fill("腕の部品を見分ける");
  await nameLine.getByRole("button", { name: "残す" }).click();
  const renamed = p.locator(".theme-plan", { hasText: "腕の部品を見分ける" });
  await renamed.locator(".theme-plan-name").filter({ hasText: "腕の部品を見分ける" }).waitFor({ timeout: 10_000 }).catch(() => {});
  check("3. 書き直すと、計画の名前が変わる", ((await renamed.locator(".theme-plan-name").textContent()) ?? "").startsWith("腕の部品を見分ける"));
  const after = (await req("GET", "/api/plans")).json?.plans ?? [];
  check("3. 計画の口にも新しい名前", after.find((x) => x.key === "label:NM1501 目利き")?.name === "腕の部品を見分ける");
  const titles = (await req("GET", "/api/tasks?q=NM1501 目利き")).json?.tasks?.map((t) => t.title) ?? [];
  check("3. 段の題名は変わらない", titles.length === 2 && titles.every((t) => t.startsWith("【NM1501 目利き】")), JSON.stringify(titles));
  // 名前の無い計画の名前の行は、空だと分かる
  if (slugOf(pHome) !== slugOf(home)) {
    await p.goto(`${B}/themes/${slugOf(pHome)}`);
    await pPlan.waitFor({ timeout: 10_000 });
  }
  await pPlan.locator(".theme-plan-head").click();
  const emptyName = pPlan.locator(".theme-note-line").filter({ has: p.locator(".theme-note-label", { hasText: "名前" }) });
  check("3. 名前の無い計画は「まだ付けていません」", ((await emptyName.locator(".theme-note-empty").textContent()) ?? "").startsWith("まだ付けていません"));
  check("3. AI が書いた目的も出る", ((await pPlan.locator(".theme-note-line").filter({ has: p.locator(".theme-note-label", { hasText: "目的" }) }).locator(".theme-note-value").textContent()) ?? "") === "家族で1週間使う");
  await p.screenshot({ path: `${SP}/nm1501-themes-PC.png` });
  check("PC: 横にはみ出さない", (await noOverflow(p)) <= 0);
  await ctx.close();

  // 4. スマホ: 30字の名前でも、ホームとテーマのページで横にはみ出さない
  // AI が set_plan_note の name で書く(30字ちょうど)
  const longName = "子どもの絵の館を作り家族で試し知り合いにも見せて感想を集める".slice(0, 30);
  const aiName = await mcp("set_plan_note", { plan: `#${parent.seq}`, name: longName });
  check("4. AI が set_plan_note の name で名前を書ける", !aiName.error && aiName.note?.name === longName && aiName.note?.purpose === "家族で1週間使う", JSON.stringify(aiName));
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  // #1597: スマホのホライズンは、目標・AIのおすすめ・日付の点検を1行にたたむ(覚えていない時)。このテストは開いた中身を見るので、開いた事にしておく
  await m.addInitScript((() => { try { for (const k of ["goals", "suggest", "dates"]) localStorage.setItem(`todo:home-fold:${k}`, "1"); } catch { /* 覚えられない時は、そのまま */ } }));
  await m.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const mp = await m.newPage();
  mp.on("pageerror", (e) => errors.push(`phone: ${String(e)}`));
  await mp.goto(`${B}/`);
  await openPlans(mp);
  const mRow = mp.locator(`.goals-card li[data-plan="${parent.id}"]`);
  await mRow.waitFor({ timeout: 10_000 });
  check("4. スマホのホームに長い名前", (await nameOf(mRow)).length === 30);
  check("4. スマホのホームは横にはみ出さない", (await noOverflow(mp)) <= 0, String(await noOverflow(mp)));
  await mRow.locator(".mile-plan-name").scrollIntoViewIfNeeded();
  await mp.screenshot({ path: `${SP}/nm1501-home-phone.png` });
  await mp.goto(`${B}/themes/${slugOf(pHome)}`);
  await mp.locator(".theme-plan").first().waitFor({ timeout: 10_000 });
  check("4. スマホのテーマのページは横にはみ出さない", (await noOverflow(mp)) <= 0, String(await noOverflow(mp)));
  await mp.screenshot({ path: `${SP}/nm1501-themes-phone.png` });
  await m.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 200));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
