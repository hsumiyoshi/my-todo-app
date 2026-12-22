import { chromium } from "playwright-core";
// #1639: 報告の枠の中で、報告を最後まで読める。前は400字ちょうどで切れ、続きを読むのに毎回コメント欄まで送っていた。
// 確かめる事: スマホの窓は初めから全文・表もリストも崩れない・終わりが下の欄に隠れない・横に動かない。
// PC とページは頭だけを出し、「続きを読む」でその場に開く・表の途中で切れない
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
const FILL = Array.from({ length: 6 }, (_, i) => `- ${i + 1}つ目の決まった事です。中身の説明が、ここに1行ほど続きます`).join("\n");
const TABLE = ["| いつ | タスク | かかる時間 |", "|---|---|---|", ...Array.from({ length: 8 }, (_, i) => `| 1/${i + 4}〜3/${i + 20} | 表の${i + 1}行目のタスクを片付け、最後に空にする | 手は1〜2時間 |`)].join("\n");
const REPORT = `## 何の話か\n表のある報告です。\n\n## 決まった事\n${FILL}\n\n${TABLE}\n\n${Array.from({ length: 40 }, (_, i) => `${i + 1}つ目の段落です。報告の中身が続きます。`).join("\n\n")}\n\n## あなたの分\nここが報告の最後の行です。`;
async function reported(title) {
  const t = (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
  await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, true);
  const r = await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: REPORT }, true);
  if (r.status !== 200) throw new Error(JSON.stringify(r));
  return t;
}
const T = await reported("RP1639 表のある長い報告");
const SHORT = (await req("POST", "/api/tasks", { title: "RP1639 短い報告", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await req("PATCH", `/api/tasks/${SHORT.id}`, { status: "doing" }, true);
await req("PATCH", `/api/tasks/${SHORT.id}`, { status: "done", report: "## 何の話か\n短い報告です。\n\n## あなたの分\nありません。" }, true);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const open = async (vp, extra) => {
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "Asia/Tokyo", ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/todo`);
  await p.waitForTimeout(700);
  return { ctx, p };
};
const show = async (p, t) => {
  if (await p.locator(".modal-overlay").count()) {
    await p.locator(".task-modal .modal-close").click();
    await p.locator(".modal-overlay").waitFor({ state: "detached", timeout: 5_000 });
  }
  await p.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), t.id);
  await p.locator(".task-modal .title-input").waitFor({ timeout: 10_000 });
};
/** 枠の中で、書式にならず記号のまま出た表の行があるか */
const rawRows = (frame) => frame.evaluate((el) => (el.innerText.match(/^\s*\|.*$/gm) ?? []).length);
const LAST = "ここが報告の最後の行です。";
try {
  for (const [w, h] of [
    [320, 568],
    [390, 844],
  ]) {
    const { ctx, p } = await open({ width: w, height: h }, { isMobile: true, hasTouch: true });
    await show(p, T);
    const frame = p.locator(".task-modal .detail-question.report .question-text");
    await p.locator(".reply-dock").waitFor({ timeout: 10_000 });
    check(`幅${w}: 枠の中に、報告の最後の行まである`, (await frame.innerText()).includes(LAST));
    check(`幅${w}: 「続きを読む」も「続きはコメント欄」も出ない`, (await frame.locator(".report-more").count()) === 0 && !(await frame.innerText()).includes("続きは"));
    check(`幅${w}: 表は8行とも表のまま`, (await frame.locator("table tbody tr, table tr").count()) >= 8 && (await rawRows(frame)) === 0, `${await frame.locator("table tr").count()}/${await rawRows(frame)}`);
    check(`幅${w}: リストは6つとも箇条書き`, (await frame.locator("li").count()) === 6);
    const end = await frame.evaluate((el, last) => {
      const o = document.querySelector(".modal-overlay");
      const tail = [...el.querySelectorAll("p, li, div")].filter((x) => x.textContent.includes(last)).pop();
      o.scrollTop += tail.getBoundingClientRect().bottom - (document.querySelector(".reply-dock").getBoundingClientRect().top - 24);
      const r = tail.getBoundingClientRect();
      return { bottom: r.bottom, dock: document.querySelector(".reply-dock").getBoundingClientRect().top };
    }, LAST);
    check(`幅${w}: 最後の行は、下の返事の欄に隠れない`, end.bottom <= end.dock, JSON.stringify(end));
    const over = await p.evaluate(() => {
      const o = document.querySelector(".modal-overlay");
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, o.scrollWidth - o.clientWidth);
    });
    check(`幅${w}: 横に動かない`, over <= 0, String(over));
    if (w === 390) {
      await p.evaluate(() => document.querySelector(".task-modal .detail-question.report table").scrollIntoView({ block: "center" }));
      await p.screenshot({ path: `${SP}/rp1639-phone.png` });
    }
    await show(p, SHORT);
    await p.locator(".reply-dock").waitFor({ timeout: 10_000 });
    check(`幅${w}: 短い報告も、そのまま出る`, (await frame.innerText()).includes("ありません。"));
    await ctx.close();
  }

  // スマホのタスクのページ(窓ではない): 頭だけを出し、その場で開く
  const ph = await open({ width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  await ph.p.goto(`${B}/tasks/${T.id}`);
  const pf = ph.p.locator(".detail-question.report .question-text");
  await pf.locator(".report-more").waitFor({ timeout: 10_000 });
  check("ページ: 押す所は高さ44px 以上", (await pf.locator(".report-more").boundingBox()).height >= 43.5);
  await pf.locator(".report-more").tap();
  check("ページ: 押すと、その場で最後の行まで出る", (await pf.innerText()).includes(LAST));
  await ph.ctx.close();

  // PC: 頭だけ。表の途中で切れない
  const pc = await open({ width: 1280, height: 900 }, {});
  await show(pc.p, T);
  const f = pc.p.locator(".task-modal .detail-question.report .question-text");
  const more = f.locator(".report-more");
  await more.waitFor({ timeout: 10_000 });
  check("PC: 頭だけを出し、残りの字数を添える", /^続きを読む\(あと[\d,]+字\)$/.test(await more.textContent()) && !(await f.innerText()).includes(LAST), await more.textContent());
  check("PC: 表が記号のまま出ない", (await rawRows(f)) === 0);
  await pc.p.screenshot({ path: `${SP}/rp1639-pc.png` });
  await more.click();
  check("PC: 押すと、その場で全文が出る", (await f.innerText()).includes(LAST) && (await f.locator("table tr").count()) >= 8);
  await more.click();
  check("PC: 「短くする」で戻る", !(await f.innerText()).includes(LAST));
  await show(pc.p, SHORT);
  await f.waitFor({ timeout: 10_000 });
  check("PC: 短い報告には「続きを読む」を出さない", (await f.locator(".report-more").count()) === 0);
  await pc.ctx.close();
} finally {
  await browser.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | ").slice(0, 300));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
