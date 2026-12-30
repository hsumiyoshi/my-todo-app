import { spawn } from "node:child_process";
import { chromium } from "playwright-core";
// #1825: Claude アプリの音声モードで話す時の道具と、秘書の窓のカード。
// 音声モードの代わりに、同じ口(/api/mcp)へ AI として道具を呼ぶ。
// 確かめる事: 道具の一覧に5つ出る・話の要約を渡す(live_end と、add_comment の id「talk」)・ふつうの道具で変えた物・最初の案内(instructions)・短い一覧・声で決めた物・新しいタスクの案・まとめ、
// 秘書の窓のカード(スマホと PC)・「戻す」で元に戻る・タスクが開く・横にはみ出さない・ページのエラーが無い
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
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const rpc = async (method, params, as = "VoiceTalk") => {
  const r = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": as, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await r.text();
  const data = text.startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "{}");
  return JSON.parse(data).result;
};
const tool = async (name, args) => (await rpc("tools/call", { name, arguments: args }))?.content?.[0]?.text ?? "";
// アプリの1日は朝4時に替わる(lib/todayMarkRules.ts)。0時〜4時に流しても落ちないように、4時間ずらして数える
const day = (n) => new Date(Date.now() - 4 * 3_600_000 + n * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const make = async (b) => (await req("POST", "/api/tasks", { status: "todo", ...b })).json.task;

// ---- 声の側 ----
const shelf = await make({ title: "LV1825 棚のねじを締める", dueDate: day(0) });
const seeds = await make({ title: "LV1825 春にまく種を選ぶ", dueDate: day(1) });
const pay = await make({ title: "LV1825 部品の代金 1,200円を払う", dueDate: day(-1) });

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
check("最初の案内に live_start が出る", /live_start/.test(init?.instructions ?? ""));
const { tools } = await rpc("tools/list", {});
const live = tools.filter((t) => t.name.startsWith("live_"));
check("声の道具が5つ・読むだけの印は2つ", live.length === 5 && live.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).join() === "live_start,live_task", live.map((t) => t.name).join());

const start = JSON.parse(await tool("live_start", {}));
const due = [...(start.today.overdue ?? []), ...(start.today.dueToday ?? [])].map((r) => r.say);
check("一覧は題名と締切だけ・お金の額は出ない", due.some((s) => s.includes("棚のねじ")) && due.some((s) => s.includes("(金額)")) && !JSON.stringify(start).includes("1,200"), JSON.stringify(start.today.counts));
check("明日の締切は、一覧に出ない", !JSON.stringify(start.today).includes("種を選ぶ"));
const one = JSON.parse(await tool("live_task", { seq: seeds.seq }));
check("1件の短い話", one.say.includes("種を選ぶ") && one.due && one.about === "", JSON.stringify(one).slice(0, 120));

const talk = start.talk;
check("今日やるに入れる", /今日やるに入れました/.test(await tool("live_do", { talk, what: "today_on", seq: shelf.seq, said: "棚のねじは今日やっちゃう" })));
check("メモを足す", /メモを足しました/.test(await tool("live_do", { talk, what: "memo", seq: seeds.seq, text: "日当たりの悪い所でも育つ物にする", said: "日陰でも育つのがいいってメモしといて" })));
check("やる時刻を付ける", /にやる事にしました/.test(await tool("live_do", { talk, what: "time", seq: seeds.seq, text: `${day(1)} 10:00-10:30`, said: "明日の10時から30分" })));
// AI の担当で、報告が済んで人間を待つ物(#1846)
const reply = await make({ title: "LV1825 庭師に返事を書く", assigneeType: "ai", assigneeId: "claude-code:e2e", scheduledDate: day(0) });
await rpc("tools/call", { name: "claim_task", arguments: { task_id: reply.id } }, "claude-code:e2e");
await rpc("tools/call", { name: "complete_task", arguments: { id: reply.id, report: "**何の話か**: 庭師への返事の文を書きました。\n\nあなたの分は、ありません", purpose: "庭の手入れを頼むため" } }, "claude-code:e2e");
check("AI の担当の物も、日だけで変えられる", /の予定日を \d+\/\d+ にしました。秘書/.test(await tool("live_do", { talk, what: "time", seq: reply.seq, text: day(5), said: "これは5日後でいいや" })));
const sent = (await req("GET", `/api/tasks/${reply.id}`)).json.task;
check("予定日だけが動き、報告は残る", sent.scheduledDate === day(5) && sent.status === "doing" && !!sent.reportedAt, JSON.stringify([sent.scheduledDate, sent.status, sent.reportedAt]));
check("過ぎた日は断る", /過ぎた日/.test(await tool("live_do", { talk, what: "time", seq: reply.seq, text: day(-360), said: "5日後" })));
check("新しいタスクは案で出す", /案として出しました/.test(await tool("live_do", { talk, what: "card", text: "LV1825 植木鉢を洗う", said: "そういえば植木鉢も洗わないと" })));
check("違う印は断る", /^Error: talk/.test(await tool("live_do", { talk: "t0", what: "today_on", seq: shelf.seq, said: "はい" })));
check(
  "まとめを残す",
  /秘書に渡しました/.test(await tool("live_end", { talk, decided: ["棚のねじは今日締める", "種は、日陰でも育つ物にする"], ideas: ["入口に花台を置く"], next: ["明日10時に、種の候補を3つ見る"] }))
);

// 声用の道具が見えない時: Claude アプリの名前で、前からある道具だけを使う
const app = async (name, args) => (await rpc("tools/call", { name, arguments: args }, "ClaudeTalk"))?.content ?? [];
const fence = await make({ title: "LV1825 柵の板を選ぶ", scheduledDate: day(1) });
const listed = await app("list_tasks", { q: "LV1825 柵" });
check("読む道具の返事に、声で話す時の決まりが付く", listed.length === 2 && listed[1].text.includes("add_comment を id「talk」"), listed[1]?.text.slice(0, 60));
await app("update_task", { id: fence.id, scheduledDate: day(2) });
const LINES = ["柵の板は、木にするか金属にするかで迷っていた", "塗り直しは2年に1回なら平気なので、木に決めた", "板は明後日に選ぶ", "入口の戸は、軽い方がいい", "色は、家の壁に合わせたい", "道具は、去年の物を使う", "余った板で花台を作る案が出た"];
check("add_comment の id「talk」で、話の要約を渡せる", (await app("add_comment", { id: "talk", text: LINES.slice(0, 3).join("\n") }))[0]?.text.includes("秘書に渡しました"));
check("live_end でも、続きを渡せる", (await app("live_end", { about: LINES.slice(3).join("\n") }))[0]?.text.includes("秘書に渡しました"));

// ---- 窓の側 ----
const browser = await chromium.launch();
async function open(opts, phone) {
  const ctx = await browser.newContext(opts);
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/todo`);
  if (phone) await p.locator(".chat-fab").click();
  else {
    await p.locator(".row-wrap").first().waitFor();
    await p.evaluate(() => window.dispatchEvent(new CustomEvent("todo:chat-toggle", { detail: { open: true } })));
  }
  await p.locator(".talk-card").nth(1).waitFor();
  return { ctx, p };
}
const m = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "ja-JP", timezoneId: "Asia/Tokyo" }, true);
const card = m.p.locator(".talk-card", { hasText: "決まった事" });
const text = await card.innerText();
check("カードに、決まった事・思いつき・次の一歩が出る", ["決まった事", "種は、日陰でも育つ物にする", "思いつき", "入口に花台を置く", "次の一歩", "候補を3つ見る"].every((s) => text.includes(s)));
check("カードに、声で変えた物が4つと、言った言葉が出る", (await card.locator(".talk-card-acts li").count()) === 4 && text.includes("「棚のねじは今日やっちゃう」"));
check("新しいタスクの案が、札で出る", await m.p.locator(".ai-chat-card:not(.talk-card)", { hasText: "植木鉢を洗う" }).getByRole("button", { name: "タスクにする" }).isVisible());
check("スマホで横にはみ出さない", await m.p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".talk-card, .talk-card *")].every((e) => e.getBoundingClientRect().right <= innerWidth)));
const heights = await card.getByRole("button", { name: "戻す" }).evaluateAll((l) => l.map((b) => b.getBoundingClientRect().height));
check("「戻す」は、指で押せる高さ", heights.length === 4 && heights.every((h) => h >= 32), heights.join());
await card.scrollIntoViewIfNeeded();
await m.p.screenshot({ path: `${SP}/lv1825-phone.png` });

// 話の要約と、ふつうの道具で変えた物
const told = m.p.locator(".talk-card", { hasText: "話した事" });
const ttext = await told.innerText();
check("話の要約のカードは1枚。ふつうの道具で変えた物も、同じカードに出る", (await told.count()) === 1 && ttext.includes(LINES[1]) && ttext.includes("柵の板を選ぶ」の予定日を"));
const more = told.locator(".talk-card-more");
check("要約は5つまで出て、残りは「続きを読む」", !ttext.includes(LINES[5]) && (await more.innerText()) === "続きを読む(あと2つ)" && (await more.boundingBox()).height >= 32);
await more.click();
check("押すと、全部出る", (await told.innerText()).includes(LINES[6]) && (await more.innerText()) === "短くする");
check("要約を開いても、横にはみ出さない", await m.p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".talk-card, .talk-card *")].every((e) => e.getBoundingClientRect().right <= innerWidth)));
await told.scrollIntoViewIfNeeded();
await m.p.screenshot({ path: `${SP}/lv1825-about-phone.png` });
await told.getByRole("button", { name: "戻す" }).click();
await told.locator("li.undone").waitFor();
check("ふつうの道具で変えた日も、「戻す」で前に戻る", (await req("GET", `/api/tasks/${fence.id}`)).json.task.scheduledDate === day(1));

const before = (await req("GET", `/api/tasks/${shelf.id}`)).json.task;
await card.locator("li", { hasText: "棚のねじを締める" }).getByRole("button", { name: "戻す" }).click();
await card.locator("li.undone").waitFor();
const after = (await req("GET", `/api/tasks/${shelf.id}`)).json.task;
check("「戻す」で、今日やるの印が消える", before.todayOn === day(0) && !after.todayOn && (await card.locator("li.undone").innerText()).includes("戻しました"));
await m.ctx.close();

const w = await open({ viewport: { width: 1280, height: 860 }, locale: "ja-JP", timezoneId: "Asia/Tokyo", colorScheme: "dark" }, false);
const pc = w.p.locator(".talk-card", { hasText: "決まった事" });
await pc.locator("li", { hasText: "春にまく種を選ぶ」を" }).getByRole("button", { name: "戻す" }).click();
await pc.locator("li.undone", { hasText: "春にまく種を選ぶ" }).waitFor();
const back = (await req("GET", `/api/tasks/${seeds.id}`)).json.task;
check("「戻す」で、日と時刻が前に戻る", !back.timeBlockStart && !back.scheduledDate && back.dueDate === day(1), JSON.stringify([back.scheduledDate, back.timeBlockStart]));
await pc.locator("li", { hasText: "庭師に返事を書く」の予定日" }).getByRole("button", { name: "戻す" }).click();
await pc.locator("li.undone", { hasText: "庭師に返事を書く" }).waitFor();
const kept = (await req("GET", `/api/tasks/${reply.id}`)).json.task;
check("AI の担当の物も、「戻す」で前の日に戻り、報告は残る", kept.scheduledDate === day(0) && kept.status === "doing" && !!kept.reportedAt, JSON.stringify([kept.scheduledDate, kept.status]));
await pc.scrollIntoViewIfNeeded();
await w.p.screenshot({ path: `${SP}/lv1825-pc.png` });
await pc.locator(".talk-card-open", { hasText: "メモを足しました" }).click();
await w.p.waitForFunction((id) => location.href.includes(id) || !!document.querySelector(".modal-overlay, .task-detail"), seeds.id);
check("変えた物の文を押すと、タスクが開く", true);
await w.ctx.close();
await browser.close();

// 手元の my-todo を Claude Desktop につなぐ橋(scripts/mcp-local.mjs)が、本物のアプリと話せる
const bridge = spawn(process.execPath, [new URL("../mcp-local.mjs", import.meta.url).pathname], { env: { PATH: process.env.PATH, TODO_URL: B, TODO_API_TOKEN: TOKEN } });
let said = "";
bridge.stdout.on("data", (d) => (said += d));
bridge.stderr.on("data", (d) => console.log("bridge:", String(d)));
const hello = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } };
for (const m of [{ id: 1, method: "initialize", params: hello }, { method: "notifications/initialized" }, { id: 2, method: "tools/list" }, { id: 3, method: "tools/call", params: { name: "live_start", arguments: {} } }]) bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
bridge.stdin.end();
await new Promise((r) => bridge.on("close", r));
const replies = Object.fromEntries(said.split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.id, r.result]));
check("手元の橋: 案内・道具の一覧・声の一覧が、標準入出力で読める", replies[1]?.instructions?.includes("live_start") && replies[2]?.tools?.some((t) => t.name === "live_do") && replies[3]?.content?.[0]?.text?.includes('"rules"'), said.slice(0, 200));

check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
void pay;
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
