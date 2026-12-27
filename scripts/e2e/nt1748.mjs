import { chromium } from "playwright-core";
// #1748: 夜の0時〜朝7時は、どの AI の報告と質問も、朝7時にまとめて届ける。画面には件数だけを出す。
// run.sh が、この組だけ、今が夜の3時台になる時刻の地域で動かす。
// 確かめる事:
// - 夜に AI が出した報告と質問は、AI の画面・ホーム・質問の箱・数に出ない。AI の鍵で読むと全部返る
// - 帯に件数が出る。「今夜は続ける」を押すとすぐ全部出て、「朝にまとめる」で戻る
// - AI の start_session に、預かっている知らせが付く
// - 「守り」で決まりを外すと、帯が消えて、全部出る
// - 行・テーマのページ・計画のカードにも、夜の質問の文と「あなたの番」が出ない(36回目のレビュー)
// - スマホの幅(320・390)で、帯が横にはみ出さない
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
const ME = "claude-code:app-dev";

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const human = async (method, path, data) => {
  const r = await fetch(`${B}${path}`, { method, headers: { Cookie: cookie, "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const ai = async (path) => (await fetch(`${B}${path}`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME } })).json();
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const mk = async (title) => (await human("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: ME })).json.task;
const feedHas = (feed, id) => feed.columns.some((c) => c.threads.some((t) => t.task.id === id));

check("この組は、今が夜の3時台で動く", new Date().getHours() === 3, `${new Date().getHours()}時 ${process.env.TZ}`);
const reported = await mk("NT1748 見積りを比べる");
const asked = await mk("【NT1748 夜の計画】色を選ぶ");
await mk("【NT1748 夜の計画】店を選ぶ");
const done = await mcp("complete_task", { id: reported.id, purpose: "夜の届け方を試すため", report: "## 何の話か\n見積りを比べる件です。\n\n## あなたの分\nあなたの分は、ありません" });
const q = await mcp("ask_human", { task_id: asked.id, purpose: "夜の届け方を試すため", question: "どの色にしますか", options: ["青", "緑"] });
check("夜でも、AI は報告も質問もできる", !done.error && !q.error, JSON.stringify([done.error, q.error]));
const state = (await human("GET", "/api/night")).json.night;
check("預かっている様子が返る", state.holding && !state.open && state.count >= 2, JSON.stringify(state));
const feeds = [(await human("GET", "/api/ai-feed")).json, await ai("/api/ai-feed")];
check("人間の AI の画面には出ず、AI には全部返る", !feedHas(feeds[0], reported.id) && !feedHas(feeds[0], asked.id) && feedHas(feeds[1], reported.id) && feedHas(feeds[1], asked.id));
const qs = [(await human("GET", "/api/questions")).json.questions, (await ai("/api/questions")).questions];
const own = (await human("GET", `/api/questions?task=${asked.id}`)).json.questions;
check("人間が自分で開いたタスクの質問は、夜でも返る", own.length === 1 && own[0].taskId === asked.id);
check("質問の箱も同じ", !qs[0].some((x) => x.taskId === asked.id) && qs[1].some((x) => x.taskId === asked.id));
const act = (await human("GET", "/api/activity?limit=100")).json.activity;
check("履歴のベルに、夜の AI の行が出ない", act.every((a) => !a.actor.startsWith("ai:")), `${act.length}行`);
const sess = await mcp("start_session", { peek: true });
check("start_session に、預かっている知らせが付く", /朝7時/.test(sess.night ?? ""), JSON.stringify(sess.night));
const rowOf = (list) => list.tasks.find((t) => t.id === asked.id)?.waitingFor ?? "";
const rows = [(await human("GET", "/api/tasks")).json, await ai("/api/tasks")].map(rowOf);
check("行に出る質問の文を、人間の一覧だけ伏せる", rows[0] === "質問: 朝7時に届きます" && /どの色にしますか/.test(rows[1]), JSON.stringify(rows));
const stepOf = (plans) => plans.flatMap((p) => p.steps).find((s) => s.id === asked.id)?.waitingOn;
const planOf = [(await human("GET", "/api/plans")).json.plans, (await ai("/api/plans")).plans, (await human("GET", "/api/themes")).json.themes.flatMap((t) => t.plans)].map(stepOf);
check("計画のカードとテーマのページも、人間には「あなたの番」にしない", JSON.stringify(planOf) === JSON.stringify(["morning", "question", "morning"]), JSON.stringify(planOf));
check("AI の鍵では、夜の決まりを見られない・変えられない", (await fetch(`${B}/api/night`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": ME } })).status === 403);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const open = async (width, scheme = "light") => {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, colorScheme: scheme, isMobile: width < 700, hasTouch: width < 700, timezoneId: process.env.TZ });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: B }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
    return { ctx, page };
  };
  const { ctx, page } = await open(390);
  await page.goto(`${B}/ai`);
  const band = page.locator(".night-band");
  await band.waitFor({ timeout: 10000 });
  const bandText = async () => ((await band.textContent()) ?? "").replace(/\s+/g, " ").trim();
  check("AI の画面に帯が出て、件数を言う", /朝7時にまとめて届けます/.test(await bandText()) && new RegExp(`預かっている物: ${state.count}件`).test(await bandText()), await bandText());
  await page.getByRole("tab", { name: "開発AI" }).click();
  check("夜に書いたタスクは出ない", (await page.locator(`#ai-thread-${reported.id}, #ai-thread-${asked.id}`).count()) === 0);
  await page.screenshot({ path: `${SP}/nt1748-hold-390.png` });
  await band.getByRole("button", { name: "今夜は続ける" }).click();
  await page.locator(`#ai-thread-${reported.id}`).waitFor({ timeout: 10000 });
  check("「今夜は続ける」を押すと、預かっていた物がすぐ出る", (await page.locator(`#ai-thread-${asked.id}`).count()) === 1 && /すぐ届きます/.test(await bandText()), await bandText());
  await page.screenshot({ path: `${SP}/nt1748-open-390.png` });
  await band.getByRole("button", { name: "朝にまとめる" }).click();
  await page.locator(`#ai-thread-${reported.id}`).waitFor({ state: "detached", timeout: 10000 });
  check("「朝にまとめる」を押すと、また預かる", /朝7時にまとめて/.test(await bandText()));
  await page.goto(`${B}/`);
  await band.waitFor({ timeout: 10000 });
  check("ホームにも帯が出る", /朝7時にまとめて届けます/.test(await bandText()));
  await page.screenshot({ path: `${SP}/nt1748-home-390.png` });
  await page.goto(`${B}/tasks`);
  await page.getByText("朝7時に届きます").first().waitFor({ timeout: 10000 });
  check("タスク一覧の行に、質問の文が出ない", (await page.getByText("どの色にしますか").count()) === 0);
  await page.getByText("朝7時に届きます").first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/nt1748-tasks-390.png` });
  await page.goto(`${B}/themes`);
  await page.locator("main").getByText("計画に入っていないタスク").first().waitFor({ timeout: 10000 });
  check("テーマのページに、夜の質問の「あなたの番」が出ない", !/どの色にしますか/.test((await page.locator("main").textContent()) ?? "") && (await page.getByText("あなたの番: 質問に答える").count()) === 0);
  await page.goto(`${B}/`);
  await band.waitFor({ timeout: 10000 });
  // 一覧に無い質問(預かっている物)を、タスクの行の「質問に答える」から開いた時は、タスクが開き、そこで答えられる
  await page.evaluate((taskId) => window.dispatchEvent(new CustomEvent("todo:open-question", { detail: { taskId } })), asked.id);
  // スマホの窓は、下の帯の「質問に答える」を押すと、全文と選択肢がせり上がる(#1758)。続けての押下は1.5秒捨てるので、待つ
  await page.locator(".ask-bar-open").click();
  const asking = page.locator(".ask-sheet.open .detail-questions");
  await asking.waitFor({ timeout: 10000 });
  await page.waitForTimeout(1600);
  const choice = page.locator(".ask-sheet-dock button", { hasText: "青" }).first();
  if (!(await choice.isVisible())) await page.locator(".ask-sheet-dock .reply-dock-toggle").first().click();
  await choice.waitFor({ timeout: 10000 });
  check("預かっている質問も、自分でタスクを開けば読めて、選べる", /どの色にしますか/.test((await asking.textContent()) ?? ""));
  // 「守り」で外すと、帯が消えて全部出る
  await page.goto(`${B}/security`);
  const sw = page.locator(".night-switch input");
  check("「守り」の切り替えは、初めは入っている", await sw.isChecked());
  await page.locator(".night-switch").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SP}/nt1748-security-390.png` });
  await sw.click();
  await page.waitForFunction(() => !document.querySelector(".night-switch input")?.checked);
  check("外すと、サーバーでも外れる", (await human("GET", "/api/night")).json.night.on === false);
  await page.goto(`${B}/ai`);
  await page.getByRole("tab", { name: "開発AI" }).click();
  await page.locator(`#ai-thread-${reported.id}`).waitFor({ timeout: 10000 });
  check("外した後は、帯が無く、夜の報告が出る", (await band.count()) === 0);
  await human("POST", "/api/night", { action: "on" });
  await ctx.close();
  for (const [width, scheme] of [[320, "dark"], [1280, "light"]]) {
    const o = await open(width, scheme);
    await o.page.goto(`${B}/ai`);
    await o.page.locator(".night-band").waitFor({ timeout: 10000 });
    const over = await o.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const btn = await o.page.locator(".night-band-btn").boundingBox();
    check(`${width}px: 横にはみ出さず、ボタンの高さが36px以上`, over <= 0 && btn.height >= 36 && btn.x + btn.width <= width, `${over} ${JSON.stringify(btn)}`);
    await o.page.screenshot({ path: `${SP}/nt1748-${width}-${scheme}.png` });
    await o.ctx.close();
  }
} finally {
  await browser.close();
}
check("ブラウザのエラーなし", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(fail === 0 ? "ALL PASS" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
