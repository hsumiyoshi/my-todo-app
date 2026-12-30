import { chromium } from "playwright-core";
// #1846・#1848: 声ではっきり頼んだ事を、画面で押したのと同じに行う。戻せない事は、読み上げて「はい」を待つ。声の会話の AI が書いた頼みが、担当の AI に届く。
// 確かめる事: 完了・今日の順番・締切・新しいタスク・AI への頼みと、秘書の窓の「戻す」。削除と質問への答えの2段。
// 秘書の窓のカード(スマホと PC)・コメントの書いた人の印・AI の画面・横にはみ出さない・ページのエラーが無い。題名は作り物
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
const BIZ = "claude-code:haruki";
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const call = async (as, name, args) => {
  const r = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": as, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await r.text();
  const data = text.startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "{}");
  return JSON.parse(data).result?.content?.map((c) => c.text).join("\n") ?? "";
};
const voice = (name, args) => call("ClaudeVo", name, args);
const biz = (name, args) => call(BIZ, name, args);
const day = (n) => new Date(Date.now() - 4 * 3_600_000 + n * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const make = async (b) => (await req("POST", "/api/tasks", { status: "todo", ...b })).json.task;
const get = async (t) => (await req("GET", `/api/tasks/${t.id}`)).json.task;
const session = async () => JSON.parse((await biz("start_session", {})).split("\n【")[0]);

const seeds = await make({ title: "VO1846 種をまく" });
const pots = await make({ title: "VO1846 植木鉢を洗う" });
const old = await make({ title: "VO1846 去年の種の袋" });
const fence = await make({ title: "VO1846 柵の見積もりを比べる", assigneeType: "ai", assigneeId: BIZ, dueDate: day(-1), scheduledDate: day(0) });
await biz("claim_task", { task_id: fence.id });
await biz("complete_task", { id: fence.id, report: "**何の話か**: 柵の見積もりを2社で比べました。\n\nあなたの分は、ありません", purpose: "庭の柵を新しくするため" });
const paint = await make({ title: "VO1846 柵の色を決める", assigneeType: "ai", assigneeId: BIZ });
await biz("claim_task", { task_id: paint.id });
await biz("ask_human", { task_id: paint.id, question: "柵は何色にしますか", options: ["白", "茶"], purpose: "庭の柵を新しくするため" });

// ---- 声で頼む ----
const { talk } = JSON.parse((await voice("live_start", {})).split("\n【")[0]);
const say = (args) => voice("live_do", { talk, said: "それでお願い", ...args });

check("順番: 言った順に番号が付き、読み返す", /1番「VO1846 植木鉢を洗う」、2番「VO1846 種をまく」/.test(await say({ what: "order", seqs: [pots.seq, seeds.seq], said: "植木鉢が先で、次が種まき" })));
check("順番: 画面と同じ番号が入る", JSON.stringify([(await get(pots)).todayNo, (await get(seeds)).todayNo]) === "[1,2]");
check("締切: 報告が返事を待つ物でも変えられ、いつからいつへを返す", /締切を、\d+月\d+日から\d+月\d+日に変えました/.test(await say({ what: "due", seq: fence.seq, text: day(7), said: "締切は来週でいいよ" })));
const f = await get(fence);
check("締切: 予定日と報告は、そのまま", f.dueDate === day(7) && f.scheduledDate === day(0) && !!f.reportedAt, JSON.stringify([f.dueDate, f.scheduledDate, f.reportedAt]));
check("AI への頼み: 頼んだ相手の名前を返す", /事業AIに頼みました/.test(await say({ what: "ask", seq: fence.seq, text: "運ぶ費用も比べてほしい", said: "運ぶ費用も見といてって言って" })));
check("新しいタスク: その場で作る", /新しいタスク「VO1846 じょうろを買う」を作りました/.test(await say({ what: "add", text: "VO1846 じょうろを買う\n大きめの物", said: "じょうろも買わないと、入れといて" })));
check("完了: その場で完了になる", /「VO1846 植木鉢を洗う」を完了にしました/.test(await say({ what: "done", seq: pots.seq, said: "植木鉢はもう洗った" })) && (await get(pots)).status === "done");

// 戻せない事
const ask = await say({ what: "delete", seq: old.seq, said: "去年の種の袋は消しちゃって" });
const token = /confirm「(y[0-9a-z]+)」/.exec(ask)?.[1];
check("削除: 1回目は、読み上げる文を返すだけ", /まだ何も変えていません/.test(ask) && !!token && (await req("GET", `/api/tasks/${old.id}`)).status === 200, ask.slice(0, 120));
check("削除: 読み上げる間を置かずに「はい」とは言えない", /まだ読み上げていません/.test(await voice("live_yes", { talk, confirm: token, said: "はい" })));
await new Promise((r) => setTimeout(r, 3_200));
check("削除: 「はい」の後に消える", /削除しました/.test(await voice("live_yes", { talk, confirm: token, said: "はい" })) && (await req("GET", `/api/tasks/${old.id}`)).status === 404);
const color = /confirm「(y[0-9a-z]+)」/.exec(await say({ what: "answer", seq: paint.seq, text: "白", said: "白で" }))?.[1];
await new Promise((r) => setTimeout(r, 3_200));
check("質問への答え: 「はい」の後に、答えになる", /質問に答えました: 白/.test(await voice("live_yes", { talk, confirm: color, said: "うん" })));

// ---- 担当の AI の側 ----
const s1 = await session();
const row = s1.needsResponse.find((r) => r.task.id === fence.id);
check("頼みが、担当の AI の返信待ちに出る", JSON.stringify(row ?? "").includes("運ぶ費用も比べてほしい"), JSON.stringify(row ?? "").slice(0, 160));
check("声で答えた質問が、回答済みに出る", s1.answered.some((r) => r.task.id === paint.id));
// 声の会話の AI が、add_comment で書いた頼み(#1848)
const note = await voice("add_comment", { id: paint.id, text: "塗るのは、雨の少ない月がいいそうです" });
check("add_comment の頼みも、届いたと返す", /人間の頼みとして届きます/.test(note), note.slice(0, 200));
check("add_comment の頼みが、担当の AI の欄に出る", JSON.stringify(await session()).includes("【声の会話の AI が、人間の頼みとして書いた】塗るのは、雨の少ない月"));

// ---- 画面 ----
const browser = await chromium.launch();
async function open(opts, phone, path = "/todo") {
  const ctx = await browser.newContext({ locale: "ja-JP", timezoneId: "Asia/Tokyo", ...opts });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}${path}`);
  if (path !== "/todo") return { ctx, p };
  if (phone) await p.locator(".chat-fab").click();
  else {
    await p.locator(".row-wrap").first().waitFor();
    await p.evaluate(() => window.dispatchEvent(new CustomEvent("todo:chat-toggle", { detail: { open: true } })));
  }
  await p.locator(".talk-card", { hasText: "VO1846" }).first().waitFor();
  return { ctx, p };
}
const fits = (p, sel) => p.evaluate((s) => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(`${s}, ${s} *`)].every((e) => e.getBoundingClientRect().right <= innerWidth + 0.5), sel);
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

const m = await open(PHONE, true);
const card = m.p.locator(".talk-card", { hasText: "VO1846" });
const li = (t) => card.locator(".talk-card-acts li", { hasText: t });
const lines = await card.locator(".talk-card-acts li").allInnerTexts();
check("カードは1枚。変えた物が7つ、言った言葉と一緒に並ぶ", (await card.count()) === 1 && lines.length === 7 && lines.every((l) => /「.+」/.test(l)) && lines.some((l) => l.includes("植木鉢はもう洗った")), JSON.stringify(lines));
check("戻せない2つには「戻す」が無く、ほかの5つには有る", (await card.getByRole("button", { name: "戻す" }).count()) === 5 && (await li("を削除しました").getByRole("button", { name: "戻す" }).count()) === 0 && (await li("質問に答えました").getByRole("button", { name: "戻す" }).count()) === 0);
check("スマホで横にはみ出さない", await fits(m.p, ".talk-card"));
await card.scrollIntoViewIfNeeded();
await card.screenshot({ path: `${SP}/vo1846-phone.png` });
const undo = async (t) => {
  await li(t).getByRole("button", { name: "戻す" }).click();
  await card.locator("li.undone", { hasText: t }).waitFor();
};
await undo("を完了にしました");
check("「戻す」で、完了が元の Todo に戻る", (await get(pots)).status === "todo");
await undo("順番を決めました");
check("「戻す」で、今日やるの番号と印が消える", JSON.stringify([(await get(pots)).todayNo, (await get(seeds)).todayOn]) === "[null,null]", JSON.stringify([(await get(pots)).todayNo, (await get(seeds)).todayOn]));
await undo("締切を");
check("「戻す」で、締切が前の日に戻る", (await get(fence)).dueDate === day(-1));
await undo("を作りました");
check("「戻す」で、作ったタスクが消える", (await req("GET", "/api/tasks?q=VO1846%20じょうろ")).json.tasks.length === 0);
await m.ctx.close();

// コメントの書いた人
const t = await open(PHONE, true, `/tasks/${fence.id}`);
const said = t.p.locator(".comment-card", { hasText: "運ぶ費用も比べてほしい" });
await said.waitFor();
check("声で頼んだコメントに「声の会話で」の印が付く", (await said.innerText()).includes("声の会話で"), (await said.innerText()).slice(0, 80));
check("コメントの画面が、横にはみ出さない", await fits(t.p, ".comment-card"));
await said.scrollIntoViewIfNeeded();
await t.p.screenshot({ path: `${SP}/vo1846-comment-phone.png` });
await t.p.goto(`${B}/tasks/${paint.id}`);
const relayed = t.p.locator(".comment-card", { hasText: "雨の少ない月" });
await relayed.waitFor();
check("声の会話の AI が書いた頼みに、印が付く", (await relayed.innerText()).includes("声の頼み"), (await relayed.innerText()).slice(0, 80));
await relayed.scrollIntoViewIfNeeded();
await t.p.screenshot({ path: `${SP}/vo1846-relay-phone.png` });
await t.ctx.close();

// 担当の AI が返した後は、頼みを戻せない
await biz("add_comment", { id: fence.id, text: "運ぶ費用も入れて比べます" });
const w = await open({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" }, false);
const pc = w.p.locator(".talk-card", { hasText: "VO1846" });
await pc.locator("li", { hasText: "頼みました" }).getByRole("button", { name: "戻す" }).click();
await w.p.getByText("もう受け取っています").first().waitFor();
check("AI が返した頼みは、訳を出して戻さない", (await pc.locator("li.undone").count()) === 4 && JSON.stringify((await req("GET", `/api/tasks/${fence.id}`)).json).includes("運ぶ費用も比べてほしい"));
await pc.scrollIntoViewIfNeeded();
await w.p.screenshot({ path: `${SP}/vo1846-pc.png` });
await w.ctx.close();
await browser.close();

check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
