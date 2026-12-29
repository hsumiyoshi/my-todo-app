import http from "node:http";
import { chromium } from "playwright-core";
// #1826: 人から受けた頼み事を、少ない操作で秘書に渡す。
// 確かめる事:
// - 鍵が無い時: 渡した文は、文のまま札に残る。鍵を入れて「整え直してもらう」と、札になる
// - iPhone のショートカットの代わりに、受け口へ続けて2通送る。まとめて1回で読み、画面に札が2枚出る
// - 札: 何を・いつまで・確認する事・返す一言。コピー・タスクにする・似たタスクに足す・一言足す・分ける・まとめる・いらない
// - 「頼まれた」の印: 1回押すと札になり、通知のリンク(?id=)で開くと、一言を書く欄が開いている
// - ホームの1行とメニューの数。スマホで横にはみ出さず、押す所が小さすぎない
// 秘書は、偽の Claude API(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で確かめる
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const MOCK_PORT = Number(process.env.CLAUDE_MOCK_PORT ?? 4027);
const GOOD_KEY = "sk-ant-api03-e2e-good-key-000000000000";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

// ---- 偽の Claude API。渡された文を見て、札を返す ----
const asked = [];
let likeSeq = 0;
let screenReads = 0;
/** 文ごとの読み方。同じ topic の文は、1枚にまとめる */
const READ = [
  [/電球/, { topic: "bulb", what: "台所の電球を2つ買う", when: "土曜まで", due: "2031-01-11", lack: ["どの部屋の電球か"], say: "台所のでいい? 土曜までに買っておくね" }],
  [/2つお願い/, { topic: "bulb" }],
  [/歯医者/, { topic: "dentist", what: "歯医者の予約を取る", when: "来週のどこか", lack: ["午前と午後のどちらがよいか", "だれの予約か"], say: "午前と午後、どっちがいい?" }],
  [/荷物/, { topic: "parcel", what: "荷物を出す", same: true }],
  [/回覧板/, { topic: "board", what: "回覧板を隣に渡す" }],
  [/寒い/, { topic: "cold", ask: "no", what: "寒いという話" }],
];
function cardsFor(body) {
  const content = body.messages[0].content;
  const head = content[0].text;
  const items = content.flatMap((b) => {
    const m = b.type === "text" && /^\[(\d+)\] .*? の文: (".*")$/s.exec(b.text);
    return m ? [{ id: Number(m[1]), text: JSON.parse(m[2]) }] : [];
  });
  const photos = content.flatMap((b) => (b.type === "text" && /^\[(\d+)\] .* の写真/.test(b.text) ? [Number(/^\[(\d+)\]/.exec(b.text)[1])] : []));
  const cards = [];
  for (const it of items) {
    const hit = READ.find(([re]) => re.test(it.text))?.[1] ?? { topic: it.text, what: it.text.slice(0, 20) };
    const same = cards.find((c) => c.topic === hit.topic);
    if (same) same.from.push(it.id);
    else cards.push({ topic: hit.topic, from: [it.id], ask: hit.ask ?? "yes", what: hit.what ?? it.text, when: hit.when ?? "", lack: hit.lack ?? [], say: hit.say ?? "", ...(hit.due ? { due: hit.due } : {}), ...(hit.same ? { same: likeSeq } : {}) });
  }
  // 画面の写し。1枚目には頼み事が1つ写っていて、2枚目には写っていない事にする
  const screens = content.flatMap((b) => (b.type === "text" && /^\[(\d+)\] .* の画面の写し:/.test(b.text) ? [Number(/^\[(\d+)\]/.exec(b.text)[1])] : []));
  if (screens.length) return ++screenReads === 1 ? [{ from: screens, ask: "yes", what: "空気入れを借りてくる", when: "日曜まで", lack: [], say: "日曜までに借りておくね", quote: "空気入れ、日曜までに借りといてー" }] : [];
  if (photos.length) (cards[0] ?? (cards.push({ topic: "p", from: [], ask: "yes", what: "写真の件", when: "", lack: [], say: "" }), cards[0])).from.push(...photos);
  const one = head.includes("全部で1枚の札の物");
  if (one) return [{ ...cards[0], from: [...items.map((i) => i.id), ...photos], what: items.length > 1 ? `${cards[0].what}(直した)` : cards[0].what }];
  return cards;
}
function sse(res, input) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: `msg_${asked.length}`, type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 900, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
  ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: `tu_${asked.length}`, name: "put_favors", input: {} } });
  ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
  ev("content_block_stop", { index: 0 });
  ev("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 200 } });
  ev("message_stop", {});
  res.end();
}
const mock = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x").pathname;
  const key = req.headers["x-api-key"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key !== GOOD_KEY) return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid" } }));
  const model = /^\/v1\/models\/([\w.-]+)$/.exec(url);
  if (model) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: model[1], display_name: model[1], created_at: "2026-11-01T00:00:00Z" }));
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    if (url.endsWith("count_tokens")) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
    const body = JSON.parse(raw);
    if (!body.tools?.some((t) => t.name === "put_favors")) return res.writeHead(404).end("no");
    asked.push(body);
    sse(res, { favors: cardsFor(body).map(({ topic: _t, ...c }) => c) });
  });
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const setKey = (page, method) =>
  page.evaluate(async ([method, key]) => (await fetch("/api/chat/key", { method, headers: { "Content-Type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify({ key }) } : {}) })).status, [method, GOOD_KEY]);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, timezoneId: "Asia/Tokyo", permissions: ["clipboard-read", "clipboard-write"] });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("dialog", (d) => void d.accept());
  /** 画面の中から呼ぶ(人間の画面からの送りとして受けられる) */
  const api = (url, data) =>
    p.evaluate(async ([u, d]) => (await fetch(u, d ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) } : undefined)).json(), [url, data ?? null]);
  const card = (what) => p.locator(".favor-list > .favor-card", { has: p.locator(".favor-what", { hasText: what }) });
  const cards = () => p.locator(".favor-page > .favor-list > .favor-card");
  const shot = (name) => p.screenshot({ path: `${SP}/fv1826-${name}.png`, fullPage: true });
  /** 横のはみ出しと、押す所の小ささ */
  const layout = async (label) => {
    const r = await p.evaluate(() => {
      const small = [...document.querySelectorAll(".favor-page button, .favor-page summary")]
        .filter((el) => el.offsetParent && !el.classList.contains("link-btn"))
        .filter((el) => el.getBoundingClientRect().height < 32)
        .map((el) => el.textContent);
      return { over: document.documentElement.scrollWidth - window.innerWidth, small };
    });
    check(`${label}: 横にはみ出さず、押す所が小さすぎない`, r.over <= 0 && !r.small.length, JSON.stringify(r));
  };

  // ---- 1. 鍵が無い時 ----
  await p.goto(`${B}/`);
  await p.waitForSelector(".view-title");
  check("1. 頼み事が無い時、ホームに1行を出さない", (await p.locator(".favor-line").count()) === 0);
  await p.goto(`${B}/favors`);
  await p.waitForSelector(".favor-give");
  await p.fill("#favor-text", "回覧板を回しておいて");
  await p.click(".favor-send");
  await card("回覧板を回しておいて").waitFor({ timeout: 15000 });
  check("1. 鍵が無くても、渡した文が札に残る", (await card("回覧板を回しておいて").textContent()).includes("鍵がまだ無い"));
  check("1. 渡した後、欄が空になる", (await p.inputValue("#favor-text")) === "");
  // 鍵の口は、画面からの送りだけを受ける
  const key = await setKey(p, "POST");
  check("1. 秘書の鍵を入れる", key === 200, String(key));
  await card("回覧板").getByRole("button", { name: "もう一度読んでもらう" }).click();
  await card("回覧板を隣に渡す").waitFor({ timeout: 15000 });
  check("1. 整え直すと、秘書がまとめた札になる", (await card("回覧板を隣に渡す").locator(".favor-note").count()) === 0);

  // 同じ文をもう一度渡すと、増やさずにそう出す(文は欄に残す)
  await p.fill("#favor-text", "回覧板を回しておいて");
  await p.click(".favor-send");
  await p.locator(".favor-give [role=status]").waitFor({ timeout: 15000 });
  check("1. 同じ文は、増やさずに伝える", (await cards().count()) === 1 && (await p.inputValue("#favor-text")) === "回覧板を回しておいて");
  await p.fill("#favor-text", "");

  // ---- 2. iPhone から続けて2通 ----
  const like = (await api("/api/tasks", { title: "荷物を出す準備", status: "todo" })).task;
  likeSeq = like.seq;
  const { key: favorKey } = await api("/api/favors/settings");
  const phone = (body, headers = {}) => fetch(`${B}/api/favors/in`, { method: "POST", headers: { "x-favor-key": favorKey, ...headers }, body });
  const before = asked.length;
  const first = await phone("台所の電球が切れたみたい。土曜までに買ってきてくれる?");
  check("2. 受け口は、通知に出せる短い文を返す", (await first.text()) === "渡しました");
  await phone("2つお願いね");
  await phone("あと、来週の歯医者を取っておいて");
  await p.locator(".favor-waiting").waitFor({ timeout: 20000 });
  check("2. 読んでいる間、そう出す", true);
  await card("電球").waitFor({ timeout: 40000 });
  await card("歯医者").waitFor({ timeout: 5000 });
  check("2. 3通でも、読むのは1回", asked.length === before + 1, `${asked.length - before}回`);
  check("2. 札は3枚", (await cards().count()) === 3);
  const bulb = await card("電球").innerText();
  check("2. いつまで・確認する事・返す一言が出る", ["土曜まで", "1/11", "どの部屋の電球か", "台所のでいい?"].every((w) => bulb.includes(w)), bulb.replace(/\n/g, " ").slice(0, 200));
  check("2. 2通を1枚にまとめた", bulb.includes("元の文(2つ)"));
  await layout("2. 札が3枚");
  await shot("phone");
  const bad = await fetch(`${B}/api/favors/in`, { method: "POST", headers: { "x-favor-key": "x" }, body: "a" });
  check("2. 違う鍵は断り、訳を返す", bad.status === 401 && (await bad.text()).startsWith("渡せませんでした"));

  // ---- 3. 片付ける ----
  await card("電球").getByRole("button", { name: "コピー" }).click();
  check("3. 返す一言をコピーできる", (await p.evaluate(() => navigator.clipboard.readText())) === "台所のでいい? 土曜までに買っておくね");
  await card("電球").getByRole("button", { name: "タスクにする" }).click();
  await p.locator(".app-toast", { hasText: "を作りました" }).waitFor();
  await card("電球").waitFor({ state: "detached" });
  await p.locator(".app-toast", { hasText: "を作りました" }).getByText("開く").click();
  await p.locator(".modal-overlay, .detail-page, .task-window").first().waitFor();
  const made = (await api(`/api/tasks?q=${encodeURIComponent("台所の電球を2つ買う")}`)).tasks[0];
  check("3. 期日と元の文が、タスクに入る", made?.dueDate === "2031-01-11" && made.description.includes("2つお願いね") && made.assigneeType === "human", JSON.stringify({ d: made?.dueDate }));
  await p.goto(`${B}/favors`);
  await card("歯医者").waitFor();
  check("3. タスクにした物は、下にたたんで残る", (await p.locator(".favor-more summary", { hasText: "タスクにした物(1つ)" }).count()) === 1);

  // 分ける・まとめる
  await card("歯医者").getByRole("button", { name: "一言足す" }).click();
  await card("歯医者").locator(".favor-add textarea").fill("午前がいいって");
  await shot("add");
  await card("歯医者").locator(".favor-add button[type=submit]").click();
  await card("歯医者の予約を取る(直した)").waitFor({ timeout: 15000 });
  check("3. 一言足すと、同じ札が書き直る", (await card("歯医者").count()) === 1);
  await card("歯医者").locator(".favor-origin > summary").click();
  await layout("3. 元の文を開いた札");
  await shot("origin");
  await card("歯医者").getByText("別の頼み事に分ける").last().click();
  await card("午前がいいって").waitFor({ timeout: 15000 });
  check("3. 別の頼み事に分けると、札が増える", (await cards().count()) === 3, `${await cards().count()}枚`);
  await p.waitForFunction(() => !document.querySelector(".favor-waiting"), null, { timeout: 15000 });
  const target = card("午前がいいって");
  if (!(await target.locator(".favor-origin").evaluate((d) => d.open))) await target.locator(".favor-origin > summary").click();
  await target.locator("select").selectOption({ label: "歯医者の予約を取る" });
  await card("歯医者の予約を取る(直した)").waitFor({ timeout: 15000 });
  check("3. まとめると、1枚に戻る", (await cards().count()) === 2, `${await cards().count()}枚`);

  // 似たタスク
  await phone("荷物もよろしく");
  await card("荷物を出す").waitFor({ timeout: 40000 });
  check("3. 同じ用事のタスクがあれば、題名を出す", (await card("荷物を出す").locator(".favor-like").innerText()).includes("荷物を出す準備"));
  await card("荷物を出す").getByRole("button", { name: `#${likeSeq} に足す` }).click();
  await card("荷物を出す").waitFor({ state: "detached" });
  const act = await api(`/api/tasks/${like.id}`);
  check("3. 足すと、元の文がそのタスクのコメントに入る", JSON.stringify(act).includes("荷物もよろしく"));

  // いらない
  await card("歯医者").getByRole("button", { name: "いらない" }).click();
  await card("歯医者").waitFor({ state: "detached" });
  check("3. 「いらない」で消える", (await cards().count()) === 1);

  // ---- 画面の写し ----
  const shotOf = async () => p.screenshot({ type: "jpeg", quality: 60 });
  const screen = async () => (await fetch(`${B}/api/favors/in?as=screen`, { method: "POST", headers: { "x-favor-key": favorKey }, body: await shotOf() })).text();
  check("3b. 画面の写しを渡せる", (await screen()) === "渡しました");
  await card("空気入れを借りてくる").waitFor({ timeout: 40000 });
  await card("空気入れ").locator(".favor-origin > summary").click();
  const from = await card("空気入れ").locator(".favor-origin").innerText();
  check("3b. 書き写した文だけが残り、写しは残らない", from.includes("日曜までに借りといてー") && from.includes("写しは消しました") && (await card("空気入れ").locator("img").count()) === 0, from.replace(/\n/g, " "));
  await layout("3b. 画面の写しから出来た札");
  await shot("screen");
  await card("空気入れ").getByRole("button", { name: "いらない" }).click();
  await card("空気入れ").waitFor({ state: "detached" });
  await p.fill("#favor-text", "");
  await screen();
  await p.locator(".favor-more summary", { hasText: "頼み事ではない" }).waitFor({ timeout: 40000 });
  await p.locator(".favor-more summary", { hasText: "頼み事ではない" }).click();
  const lost = p.locator(".favor-more .favor-card", { hasText: "新しい頼み事が無かった画面の写し" });
  check("3b. 頼み事が写っていなければ、写しを消した事と、次にする事を出す", (await lost.innerText()).includes("写しは消しました") && (await lost.getByRole("button", { name: "もう一度読んでもらう" }).count()) === 0 && (await lost.getByRole("button", { name: "タスクにする" }).count()) === 0);
  await lost.getByRole("button", { name: "いらない" }).click();
  await lost.waitFor({ state: "detached" });

  // ---- 4. 印 ----
  await p.locator(".favor-marks .chip-btn", { hasText: "買う" }).click();
  await card("頼まれた事(買う)").waitFor();
  check("4. 1回押すと、中身の無い札ができる", (await card("頼まれた事").innerText()).includes("中身はまだありません"));
  check("4. 中身の無い札は、タスクにできない", (await card("頼まれた事").getByRole("button", { name: "タスクにする" }).count()) === 0);
  const box = await api("/api/favors");
  const mark = box.favors.find((f) => f.mark === "買う");
  await p.goto(`${B}/`);
  await p.locator(".favor-line").waitFor();
  const line = await p.locator(".favor-line").innerText();
  check("4. ホームに、待っている数と中身を1行で出す", line.includes("2") && line.includes("回覧板"), line.replace(/\n/g, " "));
  await p.screenshot({ path: `${SP}/fv1826-home.png` });
  await p.goto(`${B}/favors?id=${mark.id}`);
  await p.locator(".favor-card.focus .favor-add textarea").waitFor();
  const seen = await p.locator(".favor-card.focus .favor-add textarea").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight;
  });
  check("4. 通知から開くと、書く欄が開いて、目の前に出る", seen);
  await p.locator(".favor-card.focus .favor-add textarea").fill("電球をひとつ");
  await p.locator(".favor-card.focus .favor-add button[type=submit]").click();
  await card("台所の電球").waitFor({ timeout: 15000 });
  check("4. 一言足すと、印の札が頼み事になる", (await card("台所の電球").locator(".favor-tag.quiet").innerText()) === "買う" && (await cards().count()) === 2);

  // ---- 5. パスワードらしき物・頼み事でない物・設定 ----
  const calls = asked.length;
  await p.fill("#favor-text", "動画の会員のパスワードは hogehoge99 だよ");
  await p.click(".favor-send");
  const locked = card("パスワードか番号らしき物のある頼み事");
  await locked.waitFor({ timeout: 15000 });
  check("5. パスワードらしき物は、秘書に送らず、題名に出さない", asked.length === calls && !(await locked.locator(".favor-what").innerText()).includes("hogehoge"));
  check("5. パスワードらしき物に「もう一度読んでもらう」を出さない", (await locked.getByRole("button", { name: "もう一度読んでもらう" }).count()) === 0);
  await locked.getByRole("button", { name: "いらない" }).click();
  await locked.waitFor({ state: "detached" });
  await p.fill("#favor-text", "今日は寒いね");
  await p.click(".favor-send");
  await p.locator(".favor-more summary", { hasText: "頼み事ではない" }).waitFor({ timeout: 15000 });
  check("5. 頼み事でない物は、下にたたむ", (await cards().count()) === 2);
  await p.locator(".favor-phone > summary").click();
  await p.waitForFunction((k) => [...document.querySelectorAll(".favor-field input")].some((i) => i.value === k), favorKey);
  check("5. 設定に、送り先・見出し・鍵と、最後に届いた時刻が出る", (await p.locator(".favor-field").count()) === 4 && (await p.locator(".favor-field input").first().inputValue()).endsWith("/api/favors/in?as=screen") && /最後に受けた送り: \d/.test(await p.locator(".favor-intake").innerText()));
  const copied = [];
  for (const b of await p.locator(".favor-field .btn").all()) {
    await b.click({ timeout: 3000 });
    copied.push(await p.evaluate(() => navigator.clipboard.readText()));
  }
  check("5. 設定の4つを、どれもボタンでコピーできる", copied[0] === `${B}/api/favors/in?as=screen` && copied[1] === `${B}/api/favors/in` && copied[2] === "X-Favor-Key" && copied[3] === favorKey, copied.slice(0, 3).join(" "));
  await layout("5. 設定を開いた画面");
  await shot("settings");
  await p.setViewportSize({ width: 320, height: 640 });
  await layout("5. 幅320px");

  // ---- 6. PC ----
  const pc = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });
  await pc.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const q = await pc.newPage();
  q.on("pageerror", (e) => errors.push(String(e)));
  await q.goto(`${B}/favors`);
  await q.locator(".favor-page > .favor-list > .favor-card").first().waitFor();
  const nav = q.locator('.sidebar a[href="/favors"], nav a[href="/favors"]').first();
  await q.waitForFunction(() => [...document.querySelectorAll('a[href="/favors"] .nav-count')].some((n) => n.textContent === "2"));
  check("6. PC のメニューに数が出る", (await nav.innerText()).includes("頼み事"));
  await q.screenshot({ path: `${SP}/fv1826-pc.png` });
  check("画面のエラーが無い", errors.length === 0, errors.join(" / ").slice(0, 300));
} catch (e) {
  fail++;
  console.log("FAIL 途中で止まった", String(e).slice(0, 600));
} finally {
  // 同じデータベースを使うほかの試験のために、入れた鍵を外す
  const last = browser.contexts()[0]?.pages()[0];
  if (last) await setKey(last, "DELETE").catch(() => null);
  await browser.close();
  mock.close();
}
console.log(fail ? `NG ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
