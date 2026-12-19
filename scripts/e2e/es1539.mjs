import { chromium } from "playwright-core";
// #1539: 見積りの案。見積りの無いタスクに、題名の似たタスクの長さから案を5分刻みで出し、押した時だけ付ける。
// 確かめる事: タスクの窓に「見積りの案 N分 [付ける]」と案の元が出る・押すと見積りが付き「付けました」に変わる・
// 押さなければ付かない・見積りのあるタスクと終えたタスクには出ない・上の追加欄で足すと、知らせに「N分を付ける」と「開く」が並ぶ・
// 似た物が無ければ、ふだんの長さの案・スマホの追加の画面からも同じ知らせが出て、押すと付く・
// スマホの幅で案が折り返し、横に動かない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const call = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const task = async (id) => (await call("GET", `/api/tasks/${id}`)).json.task;
const findByTitle = async (title) => {
  const list = (await call("GET", "/api/tasks?view=horizon")).json;
  return (list.tasks ?? list).find((t) => t.title === title);
};

/** タスクの窓を開く(一覧と同じ合図を送る) */
const openWin = async (page, id, ready) => {
  await page.goto(`${B}/`);
  await page.locator(ready).first().waitFor({ timeout: 15_000 });
  await page.evaluate((tid) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id: tid } })), id);
  await page.locator(".meta-row").waitFor({ timeout: 15_000 });
};
const DESK = ".quick-add input";

const made = [];
try {
  // 元にする長さ: 終えた物の見積り 20分・30分、まだの物の見積り 40分 → 真ん中は 30分
  for (const [title, status, estimateMin] of [
    ["ES1539 歯医者の予約", "done", 20],
    ["ES1539 歯医者の予約を入れる", "done", 30],
    ["ES1539 歯医者の予約の電話", "todo", 40],
  ]) made.push((await call("POST", "/api/tasks", { title, status, estimateMin })).json.task);
  const T = (await call("POST", "/api/tasks", { title: "ES1539 歯医者の予約を取る", status: "todo" })).json.task;
  // 見積りのあるタスクにも案は出ない。元には入る(20・30・30・40 の真ん中は 30)
  const K = (await call("POST", "/api/tasks", { title: "ES1539 歯医者の予約(見積りあり)", status: "todo", estimateMin: 30 })).json.task;
  made.push(T, K);

  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));

  // 1. タスクの窓に案と案の元。押すまで付かない
  await openWin(p, T.id, DESK);
  const chip = p.locator(".estimate-hint");
  await chip.waitFor({ timeout: 15_000 });
  check("1. 案の長さは真ん中の30分", ((await chip.locator("strong").textContent()) ?? "").trim() === "30分");
  check("1. 案の元が出る", ((await chip.locator(".estimate-hint-why").textContent()) ?? "").trim() === "似たタスク4件の見積りから", await chip.locator(".estimate-hint-why").textContent());
  check("1. 元のタスクの一覧は title に", ((await chip.getAttribute("title")) ?? "").includes("ES1539 歯医者の予約: 20分(見積り)"));
  await p.waitForTimeout(1500);
  check("1. 押さなければ付かない", (await task(T.id)).estimateMin === null);
  await p.screenshot({ path: `${SP}/es1539-window.png` });

  // 2. 押すと見積りが付き、「付けました」に変わる
  await chip.getByRole("button", { name: "付ける" }).click();
  await p.locator(".estimate-hint.taken", { hasText: "見積り 30分を付けました" }).waitFor({ timeout: 5000 });
  let saved = null;
  for (let i = 0; i < 20 && saved !== 30; i++) {
    await p.waitForTimeout(300);
    saved = (await task(T.id)).estimateMin;
  }
  check("2. 押すと見積り30分が付く", saved === 30, String(saved));
  await p.waitForTimeout(1200);
  check("2. 保存の後も「付けました」が残る", (await p.locator(".estimate-hint.taken").count()) === 1);
  check("2. その他の見積りの欄にも入る", (await p.locator(".more-fields input[type=number]").first().inputValue()) === "30");

  // 3. 見積りのあるタスク・終えたタスクには出ない
  await openWin(p, K.id, DESK);
  await p.waitForTimeout(1200);
  check("3. 見積りのあるタスクには出ない", (await p.locator(".estimate-hint").count()) === 0);
  await openWin(p, made[0].id, DESK);
  await p.waitForTimeout(1200);
  check("3. 終えたタスクには出ない", (await p.locator(".estimate-hint").count()) === 0);

  // 4. 上の追加欄で足すと、知らせに案。「開く」も残る
  await p.goto(`${B}/`);
  const q = p.locator(".quick-add input").first();
  await q.waitFor({ timeout: 15_000 });
  await q.fill("ES1539 歯医者の予約 再");
  await q.press("Enter");
  const toast = p.locator(".app-toast", { hasText: "見積りの案 30分" });
  await toast.waitFor({ timeout: 8000 });
  check("4. 知らせに案の元", ((await toast.textContent()) ?? "").includes("似たタスク"), await toast.textContent());
  check("4. 「30分を付ける」と「開く」が並ぶ", (await toast.getByRole("button", { name: "30分を付ける" }).count()) === 1 && (await toast.getByRole("button", { name: "開く" }).count()) === 1);
  await p.screenshot({ path: `${SP}/es1539-toast.png` });
  await toast.getByRole("button", { name: "30分を付ける" }).click();
  await p.locator(".app-toast", { hasText: "見積り 30分を付けました" }).waitFor({ timeout: 8000 });
  const Q = await findByTitle("ES1539 歯医者の予約 再");
  if (Q) made.push(Q);
  check("4. 押すと見積り30分が付く", Q?.estimateMin === 30, JSON.stringify(Q?.estimateMin));
  // 似たタスクが無ければ、ふだんの長さの案(持ち場なしの長さの分かるタスクが5件以上ある)。待たせすぎない
  await q.fill("ZQX 珍しい用事");
  const t0 = Date.now();
  await q.press("Enter");
  const usual = p.locator(".app-toast", { hasText: "追加しました" });
  await usual.waitFor({ timeout: 8000 });
  check("4. 似た物が無ければ、ふだんの長さの案", ((await usual.textContent()) ?? "").includes("似たタスクが無いので、ふだんの長さ"), await usual.textContent());
  check("4. 知らせは待たせすぎない(3秒以内)", Date.now() - t0 < 3000, `${Date.now() - t0}ms`);
  const Z = await findByTitle("ZQX 珍しい用事");
  if (Z) made.push(Z);

  // 5. スマホ: 追加の画面から足しても同じ知らせ。窓の案は折り返し、横に動かない
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.setViewportSize({ width: 390, height: 844 });
  await m.goto(`${B}/`);
  await m.locator(".add-fab").click();
  await m.locator(".mqa-input").fill("ES1539 歯医者の予約 3回目");
  await m.locator(".mqa-modal button[type=submit]").click();
  const mt = m.locator(".app-toast", { hasText: "見積りの案 30分" });
  await mt.waitFor({ timeout: 8000 });
  await mt.getByRole("button", { name: "30分を付ける" }).click();
  await m.locator(".app-toast", { hasText: "見積り 30分を付けました" }).waitFor({ timeout: 8000 });
  const P = await findByTitle("ES1539 歯医者の予約 3回目");
  if (P) made.push(P);
  check("5. スマホの追加でも、押すと付く", P?.estimateMin === 30, JSON.stringify(P?.estimateMin));
  const U = (await call("POST", "/api/tasks", { title: "ES1539 歯医者の予約(スマホ)", status: "todo" })).json.task;
  made.push(U);
  await openWin(m, U.id, ".add-fab");
  const mc = m.locator(".estimate-hint");
  await mc.waitFor({ timeout: 15_000 });
  check("5. スマホ: 横に動かない", !(await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  const box = await mc.boundingBox();
  check("5. スマホ: 案は画面の幅に収まる", !!box && box.x >= 0 && box.x + box.width <= 390 + 1, JSON.stringify(box));
  const take = await mc.getByRole("button", { name: "付ける" }).boundingBox();
  check("5. スマホ: 付けるは押しやすい高さ", !!take && take.height >= 30, JSON.stringify(take));
  await m.screenshot({ path: `${SP}/es1539-phone.png` });
  await m.close();
} finally {
  for (const t of made.reverse()) await call("DELETE", `/api/tasks/${t.id}`);
}
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
