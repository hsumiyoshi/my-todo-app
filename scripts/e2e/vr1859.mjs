import { chromium } from "playwright-core";
// #1859・#1860: AI の質問と、報告の「選ぶ物」に、声で答える。題名と日付だけの、短い一覧。
// 確かめる事: 選ぶとその場で AI に届く・戻せない事につながる答えは「はい」の後・「戻す」1回で答える前に戻る・
// AI が受け取った後の「戻す」は取り消しを伝える・今日と返事待ちの短い一覧・秘書の窓のカード(スマホと PC)・ページのエラーが無い。題名は作り物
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


const PURPOSE = "庭で本を読めるようにするため";
const theirs = async (title, extra = {}) => {
  const t = await make({ title: `VR1859 ${title}`, assigneeType: "ai", assigneeId: BIZ, ...extra });
  await biz("claim_task", { task_id: t.id });
  return t;
};
const bench = await theirs("ベンチの板の枚数", { dueDate: day(-1) });
await biz("ask_human", { task_id: bench.id, question: "**何の話か**: 庭のベンチの板です。\n\nベンチの板は何枚にしますか\n\n3枚だと、すき間が広くなります。", options: ["3枚", "4枚"], recommended: "4枚", recommended_reason: "すき間が狭く、座りやすい", purpose: PURPOSE });
const roof = await theirs("日よけを選ぶ");
await biz("complete_task", {
  id: roof.id,
  report: "**何の話か**: 庭の日よけを比べました。\n\n**あなたの分**: 色と形を選ぶ",
  purpose: PURPOSE,
  decisions: [
    { ask: "日よけの色", options: ["生成り", "紺"], recommended: "生成り", recommended_reason: "明るい", background: "布は2色から選べます", if_undecided: "布を切れません" },
    { ask: "日よけの形", options: ["四角", "三角"], background: "柱は3本です", if_undecided: "柱の位置が決まりません" },
  ],
});
const shop = await theirs("布の店を決める");
await biz("ask_human", { task_id: shop.id, question: "この店に布を注文しますか", options: ["注文する", "見送る"], purpose: PURPOSE });
const table = await make({ title: "VR1859 机の脚を磨く", scheduledDate: day(-2), description: "説明".repeat(100) });
const stool = await make({ title: "VR1859 椅子を干す", dueDate: day(0) });

// ---- 短い一覧 ----
const json = (text) => JSON.parse(text.split("\n【")[0]);
const ours = (rows = []) => rows.filter((r) => (r.title ?? r.say).startsWith("VR1859")).map((r) => r.seq);
const todayText = (await voice("list_tasks", { view: "today", brief: true })).split("\n【")[0];
const today = JSON.parse(todayText);
check("今日の短い一覧: 締切を過ぎた物・今日が締切・過ぎた予定に分かれ、件数が先頭に付く", JSON.stringify([ours(today.overdue), ours(today.dueToday), ours(today.planned)]) === JSON.stringify([[bench.seq], [stool.seq], [table.seq]]) && Object.keys(today)[1] === "counts" && today.counts.overdue === today.overdue.length, JSON.stringify(today.counts));
const fullText = (await biz("list_tasks", { view: "today" })).split("\n【")[0];
check("今日の短い一覧: 今までの形の5分の1より短い。今までの形は、説明も付いたまま", todayText.length * 5 < fullText.length && JSON.parse(fullText).tasks.find((t) => t.id === table.id)?.description.startsWith("説明"), `${todayText.length} / ${fullText.length}`);
const waiting = json(await voice("list_tasks", { view: "replies" }));
const counts = (await req("GET", "/api/counts")).json;
check("返事待ちの一覧: 質問2つと報告1つが出る", JSON.stringify([ours(waiting.questions), ours(waiting.reports)]) === JSON.stringify([[bench.seq, shop.seq], [roof.seq]]) && waiting.counts.all === waiting.questions.length + waiting.reports.length, JSON.stringify([waiting.counts, counts]).slice(0, 200));

// ---- 声で答える ----
const start = json(await voice("live_start", {}));
check("会話の始まり: 今日が締切の物と、過ぎた予定が、行で出る。AI の担当の物は、今日やるの印が無ければ出ない", ours(start.today.dueToday).includes(stool.seq) && ours(start.today.planned).includes(table.seq) && !JSON.stringify(start.today).includes("ベンチ"), JSON.stringify(start.today.counts));
const say = (args) => voice("live_do", { talk: start.talk, said: "それでお願い", ...args });
check("読んでいない質問には、まだ答えない", /まだ答えていません。.*3枚だと、すき間が広くなります/.test(await say({ what: "answer", seq: bench.seq, text: "4枚" })) && (await get(bench)).status === "waiting");
check("迷っている言葉は、答えにしない", /まだ迷っています/.test(await say({ what: "answer", seq: bench.seq, text: "4枚", said: "4枚かなあ" })));
check("質問: 選ぶと、その場で答えになる", /質問「ベンチの板は何枚にしますか」に、声で答えました: 「4枚」\(添えた言葉: 角は丸めて\)/.test(await say({ what: "answer", seq: bench.seq, text: "4枚\n角は丸めて", said: "4枚で。角は丸めてって" })) && (await get(bench)).status === "todo");
const one = json(await voice("live_task", { seq: roof.seq }));
check("報告: 決める事に、選択肢・背景・勧めが付く", one.decide.length === 2 && one.decide[0].pick === "生成り" && one.decide[1].background === "柱は3本です", JSON.stringify(one.decide));
check("報告: 決める事ごとに選んで答える", /「日よけの色」「日よけの形」に、声で答えました: 1\. 生成り 2\. 三角/.test(await say({ what: "answer", seq: roof.seq, picks: ["生成り", "三角"], said: "生成りの三角で" })));
await voice("live_task", { seq: shop.seq });
const risky = await say({ what: "answer", seq: shop.seq, text: "注文する", said: "そこに注文して" });
const token = /confirm「(y[0-9a-z]+)」/.exec(risky)?.[1];
check("お金につながる答えは、読み上げる文を返すだけ", /まだ何も変えていません.*「注文する」と答えます/.test(risky) && (await get(shop)).status === "waiting", risky.slice(0, 120));
await new Promise((r) => setTimeout(r, 3_200));
check("「はい」の後に、答えになる", /声で答えました: 「注文する」/.test(await voice("live_yes", { talk: start.talk, confirm: token, said: "はい" })) && (await get(shop)).status === "todo");
const s1 = await session();
const has = (rows, t) => rows.some((r) => r.task.id === t.id);
check("担当の AI に、質問の答えと報告への返事が届く", has(s1.answered, bench) && has(s1.answered, shop) && has(s1.rejected, roof));

// ---- 画面 ----
const browser = await chromium.launch();
async function open(opts, phone) {
  const ctx = await browser.newContext({ locale: "ja-JP", timezoneId: "Asia/Tokyo", ...opts });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/todo`);
  if (phone) await p.locator(".chat-fab").click();
  else {
    await p.locator(".row-wrap").first().waitFor();
    await p.evaluate(() => window.dispatchEvent(new CustomEvent("todo:chat-toggle", { detail: { open: true } })));
  }
  await p.locator(".talk-card", { hasText: "VR1859" }).first().waitFor();
  return { ctx, p, card: p.locator(".talk-card", { hasText: "VR1859" }) };
}
const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".talk-card, .talk-card *")].every((e) => e.getBoundingClientRect().right <= innerWidth + 0.5));

// 質問の答えは、AI が読んでいるので(上の start_session)、取り消しを伝える形になる。先に、読む前の物で確かめる
const cup = await theirs("棚の高さを決める");
await biz("ask_human", { task_id: cup.id, question: "棚の高さはどれにしますか", options: ["腰の高さ", "胸の高さ"], purpose: PURPOSE });
await voice("live_task", { seq: cup.seq });
await say({ what: "answer", seq: cup.seq, text: "腰の高さ", said: "腰の高さがいいな" });
const m = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, true);
const li = (t) => m.card.locator(".talk-card-acts li", { hasText: t });
check("声で答えた4つが、言った言葉と「戻す」と一緒に並ぶ", (await m.card.locator(".talk-card-acts li").count()) === 4 && (await m.card.getByRole("button", { name: "戻す" }).count()) === 4 && (await m.card.innerText()).includes("あなたの言葉「腰の高さがいいな」"));
await m.card.scrollIntoViewIfNeeded();
await m.card.screenshot({ path: `${SP}/vr1859-phone.png` });
await li("棚の高さ").getByRole("button", { name: "戻す" }).click();
await li("棚の高さ").locator("text=戻しました").waitFor();
const back = await get(cup);
const open1 = (await req("GET", "/api/questions")).json.questions.some((q) => q.taskId === cup.id);
check("「戻す」1回で、質問が答えを待つ形に戻る", back.status === "waiting" && open1 && !has((await session()).answered, cup), back.status);
await li("日よけの色").getByRole("button", { name: "戻す" }).click();
await li("日よけの色").locator(".talk-card-back", { hasText: "伝えました" }).waitFor();
check("AI が受け取った後は、取り消しを伝えたと出る", (await li("日よけの色").innerText()).includes("AI がもう受け取っていたので"), await li("日よけの色").innerText());
check("取り消しが、担当の AI に届く", JSON.stringify(await session()).includes("さっき声で返した 1. 生成り 2. 三角 を、取り消します"));
check("スマホで横にはみ出さない", await fits(m.p));
await m.card.scrollIntoViewIfNeeded();
await m.card.screenshot({ path: `${SP}/vr1859-undone-phone.png` });
await m.p.goto(`${B}/tasks/${roof.id}`);
const cancel = m.p.locator(".comment-card", { hasText: "取り消します" });
await cancel.waitFor();
check("取り消しは、人間が声で書いた物として残る", (await cancel.innerText()).includes("声の会話で"), (await cancel.innerText()).slice(0, 80));
await m.ctx.close();

const w = await open({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" }, false);
check("PC: 開き直しても、戻した物と、取り消しを伝えた物が分かる", (await w.card.locator("li.undone").count()) === 2 && (await w.card.innerText()).includes("「取り消す」と伝えました") && (await fits(w.p)));
await w.card.scrollIntoViewIfNeeded();
await w.p.screenshot({ path: `${SP}/vr1859-pc.png` });
await w.ctx.close();
await browser.close();

check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
