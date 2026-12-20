import { chromium } from "playwright-core";
import Database from "better-sqlite3";
// #1485: 日付なしの仕分けの下書き(A)。秘書の下書き(ここでは台帳に直接置く)を、ホームの「日付なし」の欄の頭に出す。
// 頭の1行に行き先ごとの数。開くと行き先ごとの箱と訳。「このとおり」で当てる(今週=予定日・いつか=Backlog・やめる候補=札)。
// 「外す」で日付なしに残す。押した箱と行は、閉じるまで同じ場所に残る。画面が見せた下書きだけに当てる(35回目)。
// スマホでも横にはみ出さない。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];
const db = new Database(process.env.E2E_DB ?? "");

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, timezoneId: "Asia/Tokyo" });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const made = [];
const mk = async (title) => {
  const t = (await human("POST", "/api/tasks", { title, status: "todo" })).json.task;
  made.push(t);
  return t;
};
const draft = (task, dest, why) =>
  db.prepare("INSERT INTO triage_drafts (task_id, dest, why, run_id, created_at, status) VALUES (?, ?, ?, NULL, ?, 'pending')").run(task.id, dest, why, new Date().toISOString());

try {
  // 前の回の下書きは片付ける(この確かめの物だけを見る)
  db.prepare("UPDATE triage_drafts SET status = 'expired' WHERE status = 'pending'").run();
  const w1 = await mk("TR1485 今週やる物");
  const l1 = await mk("TR1485 いつかの物1");
  const l2 = await mk("TR1485 いつかの物2");
  const d1 = await mk("TR1485 やめる候補の物");
  draft(w1, "week", "今週の目標の計画の次の段");
  draft(l1, "later", "40日触っていない");
  draft(l2, "later", "急ぐ訳が無い");
  draft(d1, "drop", "同じ話の別のタスクが済んだ");

  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.addInitScript(() => {
    try {
      localStorage.removeItem("todo:triage:open");
    } catch {
      // 覚えられない時は、そのまま
    }
  });
  await p.goto(`${B}/`);
  const panel = p.locator(".triage-panel");
  await panel.waitFor({ timeout: 15_000 });
  // 1. 日付なしの欄の中、頭の1行に行き先ごとの数。はじめは閉じている
  const inGroup = await p.evaluate(() => !!document.querySelector(".horizon-group .task-group > .triage-panel"));
  check("1. 日付なしの欄の頭に出る", inGroup);
  const sum = ((await panel.locator(".triage-sum").textContent()) ?? "").replace(/\s+/g, " ").trim();
  check("1. 頭の1行に行き先ごとの数", sum.includes("今週 1") && sum.includes("いつか 2") && sum.includes("やめる候補 1"), sum);
  check("1. はじめは閉じている", (await panel.locator(".triage-body").count()) === 0);

  // 2. 開くと、行き先ごとの箱と訳
  await panel.locator(".triage-head").click();
  await panel.locator(".triage-body").waitFor({ timeout: 5_000 });
  const later = panel.locator('.triage-bucket[data-dest="later"]');
  check("2. いつかの箱に2件と訳", (await later.locator(".triage-item").count()) === 2 && ((await later.textContent()) ?? "").includes("40日触っていない"));
  await p.screenshot({ path: `${SP}/tr1485-open.png`, fullPage: false });

  // 押す所の真ん中(画面の上での位置)。押す前に画面に入れておき、押した後に同じ所に何があるかを見る
  const centerOf = async (loc) => {
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const underPoint = (pt) =>
    p.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y)?.closest("button");
      const hit = document.elementFromPoint(x, y);
      return el ? { text: el.textContent, disabled: el.disabled, dest: el.closest(".triage-bucket")?.getAttribute("data-dest") } : { hit: hit ? `${hit.tagName}.${hit.className}`.slice(0, 80) : null, y, vh: innerHeight };
    }, pt);

  // 3. 外す: 下書きから外れ、日付なしに残る。行は同じ位置に押せない形で残る(35回目。次の行の「外す」が指の下に来ない)
  const skipBtn = later.locator(".triage-item", { hasText: "TR1485 いつかの物2" }).locator(".triage-skip");
  const skipPt = await centerOf(skipBtn);
  await p.mouse.click(skipPt.x, skipPt.y);
  await p.waitForFunction(() => document.querySelectorAll('.triage-bucket[data-dest="later"] .triage-item:not(.held)').length === 1, null, { timeout: 10_000 });
  const l2s = (await human("GET", `/api/tasks/${l2.id}`)).json?.task;
  check("3. 外した物は日付なしに残る(Todo のまま)", l2s?.status === "todo" && !l2s?.scheduledDate, JSON.stringify([l2s?.status, l2s?.scheduledDate]));
  await p.waitForTimeout(600);
  const afterSkip = await underPoint(skipPt);
  check("3. 外した行は同じ場所に残り、指の下のボタンは押せない「外しました」", afterSkip?.text === "外しました" && afterSkip?.disabled === true, JSON.stringify(afterSkip));

  // 4. このとおり: いつかは Backlog、今週は予定日、やめる候補は札だけ
  const center = await centerOf(later.locator(".triage-apply"));
  await p.mouse.click(center.x, center.y);
  await p.waitForFunction(() => !!document.querySelector('.triage-bucket.done[data-dest="later"]'), null, { timeout: 10_000 });
  const l1s = (await human("GET", `/api/tasks/${l1.id}`)).json?.task;
  check("4. いつかの「このとおり」で Backlog へ", l1s?.status === "backlog", l1s?.status);
  check("4. 外した物は、いつかの「このとおり」でも Backlog へ下げない", (await human("GET", `/api/tasks/${l2.id}`)).json?.task?.status === "todo");
  // 35回目: 当てた箱は同じ場所に残る。同じ所をもう一度押しても、次の箱(やめる候補)に当たらない
  await p.waitForTimeout(600);
  const under = await underPoint(center);
  check("4. 当てた後、指の下は同じ箱の押せない「当てました」", under?.text === "当てました" && under?.disabled === true && under?.dest === "later", JSON.stringify(under));
  await p.mouse.click(center.x, center.y);
  await p.waitForTimeout(800);
  const d1mid = (await human("GET", `/api/tasks/${d1.id}`)).json?.task;
  const w1mid = (await human("GET", `/api/tasks/${w1.id}`)).json?.task;
  check("4. 同じ所を押し直しても、ほかの行き先は当たらない", !(d1mid?.tags ?? []).includes("やめる候補") && !w1mid?.scheduledDate, JSON.stringify([d1mid?.tags, w1mid?.scheduledDate]));
  // 今週へ当てると、上の欄(今週の日)に行が増える。押したボタンは、押した高さに残る
  const weekPt = await centerOf(panel.locator('.triage-bucket[data-dest="week"] .triage-apply'));
  await p.mouse.click(weekPt.x, weekPt.y);
  await p.waitForFunction(() => !!document.querySelector('.triage-bucket.done[data-dest="week"]'), null, { timeout: 10_000 });
  await p.waitForTimeout(1500);
  const underWeek = await underPoint(weekPt);
  check("4. 今週へ当てて上の欄に行が増えても、指の下は押せない「当てました」", underWeek?.text === "当てました" && underWeek?.disabled === true && underWeek?.dest === "week", JSON.stringify(underWeek));
  const w1s = (await human("GET", `/api/tasks/${w1.id}`)).json?.task;
  check("4. 今週の「このとおり」で今週の予定日", /^\d{4}-\d{2}-\d{2}$/.test(w1s?.scheduledDate ?? ""), w1s?.scheduledDate);
  await panel.locator('.triage-bucket[data-dest="drop"] .triage-apply').click();
  await p.waitForFunction(() => !!document.querySelector('.triage-bucket.done[data-dest="drop"]'), null, { timeout: 10_000 });
  const d1s = (await human("GET", `/api/tasks/${d1.id}`)).json?.task;
  check("4. やめる候補は札だけ(取り下げない)", d1s?.status === "todo" && (d1s?.tags ?? []).includes("やめる候補"), JSON.stringify([d1s?.status, d1s?.tags]));
  check("4. 当て終えても、閉じるまで箱は同じ場所に残る", (await p.locator(".triage-bucket.done").count()) === 3, String(await p.locator(".triage-bucket.done").count()));
  await panel.locator(".triage-head").click();
  check("4. 閉じると、当てた箱を片付ける", (await p.locator(".triage-bucket").count()) === 0);

  // 4b. 画面を開いた後に足された下書きには当てない(35回目)
  const n1 = await mk("TR1485 画面で見た物");
  const n2 = await mk("TR1485 画面を開いた後に下書きされた物");
  draft(n1, "later", "急がない");
  await p.reload();
  await p.locator(".triage-panel .triage-head").click();
  await p.locator('.triage-bucket[data-dest="later"]').waitFor({ timeout: 10_000 });
  draft(n2, "later", "急がない"); // 秘書の回が、画面を開いた後に足した
  await p.locator('.triage-bucket[data-dest="later"] .triage-apply').click();
  await p.waitForFunction(() => !!document.querySelector('.triage-bucket.done[data-dest="later"]'), null, { timeout: 10_000 });
  const n1s = (await human("GET", `/api/tasks/${n1.id}`)).json?.task;
  const n2s = (await human("GET", `/api/tasks/${n2.id}`)).json?.task;
  check("4b. 画面で見た物は Backlog へ", n1s?.status === "backlog", n1s?.status);
  check("4b. 画面を開いた後に下書きされた物は、下げない", n2s?.status === "todo", n2s?.status);
  const fresh = (await p.locator('.triage-bucket[data-dest="later"]:not(.done)').textContent().catch(() => "")) ?? "";
  check("4b. 後から足された下書きは、当てた箱の下に別の箱で出る", fresh.includes("TR1485 画面を開いた後に下書きされた物"), fresh.slice(0, 80));
  db.prepare("UPDATE triage_drafts SET status = 'expired' WHERE status = 'pending'").run();

  // 5. スマホ: 横にはみ出さない
  // 外した物(l2)は2週間下書きしないので、新しい物で見る
  const p2 = await mk("TR1485 スマホで見る物");
  draft(p2, "later", "急ぐ訳が無い");
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.setViewportSize({ width: 390, height: 844 });
  await m.goto(`${B}/`);
  // 開け閉めは端末で覚える(同じブラウザの PC の画面で開いた)。閉じている時だけ開く
  const mHead = m.locator(".triage-panel .triage-head");
  await mHead.waitFor({ timeout: 15_000 });
  if ((await mHead.getAttribute("aria-expanded")) !== "true") await mHead.click();
  await m.locator(".triage-body").waitFor({ timeout: 5_000 });
  const over = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const box = await m.locator(".triage-panel").boundingBox();
  check("5. スマホ: 横にはみ出さない", !over && !!box && box.x + box.width <= 390.5, JSON.stringify(box));
  await m.screenshot({ path: `${SP}/tr1485-phone.png`, fullPage: false });
  await m.close();
} finally {
  db.prepare("UPDATE triage_drafts SET status = 'expired' WHERE status = 'pending'").run();
  for (const t of made) await human("DELETE", `/api/tasks/${t.id}`);
}
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
