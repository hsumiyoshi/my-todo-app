import http from "node:http";
import { chromium } from "playwright-core";
// #1225: 受付の「頼み」。人間は「夜の部」のような長い頼みを、名前1つで呼びたいと書いた。呼び方は「両方」を選んだ。
// Claude API は偽の物(CHAT_API_BASE。scripts/e2e/run.sh が向ける)で受け、本物の SDK の流れ(SSE)で返す。
// 確かめる事: 「頼み」の欄で足す(字の数と上限)・書く欄の上のボタン・押すと書く欄に名前が入り、すぐには送らない(#1547)・
// 名前と書いた中身を1回で送ると、受付に手順が届く・受付の頼みの札を押すと登録する・直す札は前と後を出し、外すと変えない・欄で直す・
// 欄の中で確かめてから消す・AI の鍵は断る・スマホの幅で横に動かない(ボタンは折り返す)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const MOCK_PORT = Number(process.env.CLAUDE_MOCK_PORT ?? 4027);
const GOOD_KEY = "sk-ant-api03-e2e-good-key-000000000000";
const SP = new URL("./out", import.meta.url).pathname;
const NIGHT = "今日と明日の予定と期限を読む。期限が近い物か短い物を3〜4個選ぶ。重い物は後の日へ動かす案を出す。重なっていそうなタスクも伝える";
const NIGHT2 = "今日の予定だけを読み、2個に絞る";
const NIGHT3 = "今日と明日の予定を読み、3個選ぶ";
const MORNING = "今日の予定を読み、最初の1つを決める";
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// ---- 偽の Claude API ----
const requests = [];
const lastUser = (body) => body.messages.filter((m) => m.role === "user").at(-1);
const hasToolResult = (body) => lastUser(body).content.some((b) => b.type === "tool_result");
const userTexts = (body) =>
  lastUser(body)
    .content.filter((b) => b.type === "text")
    .map((b) => b.text);
async function sse(res, { blocks, stop }) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", {
    message: {
      id: `msg_${requests.length}`,
      type: "message",
      role: "assistant",
      model: "claude-opus-5-6",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1800, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  });
  for (const [i, b] of blocks.entries()) {
    if (b.type === "text") {
      ev("content_block_start", { index: i, content_block: { type: "text", text: "" } });
      ev("content_block_delta", { index: i, delta: { type: "text_delta", text: b.text } });
    } else {
      ev("content_block_start", { index: i, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      ev("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    ev("content_block_stop", { index: i });
  }
  ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 30 } });
  ev("message_stop", {});
  res.end();
}
const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  let raw = "";
  for await (const c of req) raw += c;
  const key = req.headers["x-api-key"] ?? String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key !== GOOD_KEY) return res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid" } }));
  if (req.method === "GET" && u.pathname === "/v1/models/claude-opus-5-6")
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-11-01T00:00:00Z" }));
  if (req.method === "POST" && u.pathname === "/v1/messages/count_tokens") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ input_tokens: 12 }));
  if (req.method === "POST" && u.pathname === "/v1/messages") {
    const body = JSON.parse(raw);
    requests.push(body);
    if (hasToolResult(body)) return sse(res, { blocks: [{ type: "text", text: "札を出しました。押すと登録します。" }], stop: "end_turn" });
    const said = userTexts(body).join("\n");
    if (said.includes("この発言は、登録した頼み『夜の部』です。")) return sse(res, { blocks: [{ type: "text", text: "登録した『夜の部』で動きます。" }], stop: "end_turn" });
    if (said.includes("SK1225 覚えて"))
      return sse(res, { blocks: [{ type: "tool_use", id: "toolu_add", name: "propose_skill", input: { name: "朝の部", steps: MORNING } }], stop: "tool_use" });
    if (said.includes("SK1225 直して"))
      return sse(res, { blocks: [{ type: "tool_use", id: "toolu_fix", name: "propose_skill", input: { name: "夜の部", steps: NIGHT2 } }], stop: "tool_use" });
    return sse(res, { blocks: [{ type: "text", text: "はい。" }], stop: "end_turn" });
  }
  res.writeHead(404).end("no");
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const pageJson = (page, url, init) =>
  page.evaluate(
    async ([u, i]) => {
      const r = await fetch(u, i ?? undefined);
      return { status: r.status, ...(await r.json().catch(() => ({}))) };
    },
    [url, init ?? null]
  );
const postSkill = (page, name, steps) => pageJson(page, "/api/chat/skills", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, steps }) });
const skillsOf = async (page) => ((await pageJson(page, "/api/chat/skills")).skills ?? []).map((s) => [s.name, s.steps]);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
try {
  const W = 390;
  const H = 844;
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, timezoneId: "Asia/Tokyo", isMobile: true, hasTouch: true });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const m = await ctx.newPage();
  m.on("pageerror", (e) => errors.push(String(e)));
  await m.goto(`${B}/`);
  const key = await pageJson(m, "/api/chat/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: GOOD_KEY }) });
  check("0. 鍵を入れる", key.status === 200, JSON.stringify(key));

  // 1. 上の「頼み」で欄を開き、足す
  const openChat = async () => {
    await m.locator(".chat-fab").tap();
    const c = m.locator("section.ai-chat");
    await c.waitFor({ timeout: 8000 });
    return c;
  };
  let chat = await openChat();
  const headBtn = chat.locator(".ai-chat-head button", { hasText: "頼み" });
  check("1. スマホ: 上に「頼み」のボタン(新しい話の隣)", await headBtn.isVisible());
  const headRight = await chat.locator(".ai-chat-head").evaluate((el) => Math.max(...[...el.querySelectorAll("button")].map((b) => b.getBoundingClientRect().right)));
  check("1. 上のボタンは、画面の幅に収まる", headRight <= W, String(headRight));
  const headTops = await chat.locator(".ai-chat-head").evaluate((el) => [...new Set([...el.querySelectorAll("button")].map((b) => Math.round(b.getBoundingClientRect().top)))]);
  check("1. 上のボタン(新しい話・頼み・鍵・×)は1行に並ぶ", headTops.length === 1, JSON.stringify(headTops));
  check("1. 頼みが無い時は、書く欄の上にボタンを出さない", (await chat.locator(".ai-chat-skill-chip").count()) === 0);
  await headBtn.tap();
  const box = chat.locator(".ai-chat-skills");
  await box.waitFor({ timeout: 8000 });
  check("1. 「頼み」で、頼みの欄が開く", await box.isVisible());
  const nameIn = box.locator("#skill-new-name");
  const stepsIn = box.locator("#skill-new-steps");
  const addBtn = box.locator(".ai-chat-skill-form.add button", { hasText: "足す" });
  check("1. 空の時は「足す」を押せない", await addBtn.isDisabled());
  await nameIn.fill("あ".repeat(21));
  await stepsIn.fill(NIGHT);
  const nameCount = box.locator(".ai-chat-skill-form.add .ai-chat-skill-count").first();
  check("1. 名前の字の数と上限を出す。越えたら印を付け、押せない", (await nameCount.textContent()) === "21/20" && (await nameCount.getAttribute("class")).includes("over") && (await addBtn.isDisabled()), await nameCount.textContent());
  await nameIn.fill("夜の部");
  const stepsCount = box.locator(".ai-chat-skill-form.add .ai-chat-skill-count").nth(1);
  check("1. 手順の字の数と上限を出す", (await nameCount.textContent()) === "3/20" && (await stepsCount.textContent()) === `${Array.from(NIGHT).length}/1000`, `${await nameCount.textContent()} ${await stepsCount.textContent()}`);
  await addBtn.tap();
  const chip = chat.locator(".ai-chat-skill-chip", { hasText: "夜の部" });
  await chip.waitFor({ timeout: 8000 });
  check("1. 足すと、一覧と書く欄の上のボタンに出る", (await box.locator(".ai-chat-skill-item", { hasText: "夜の部" }).count()) === 1);
  check("1. 足した後は、欄を空にする", (await nameIn.inputValue()) === "" && (await stepsIn.inputValue()) === "");
  check("1. 台帳に残る", JSON.stringify(await skillsOf(m)) === JSON.stringify([["夜の部", NIGHT]]));
  await box.locator("button", { hasText: "閉じる" }).tap();
  await box.waitFor({ state: "detached", timeout: 8000 });

  // 2. ボタンを押すと、書く欄の頭に名前を入れて止まる(#1547。すぐには送らない)。続けて中身を書いて送ると、1回の発言で届く。
  //    受付には【アプリ】の文で手順が届く
  const textarea = chat.locator(".ai-chat-compose textarea");
  await textarea.fill("");
  const before = requests.length;
  await chip.tap();
  await sleep(1200);
  check("2. ボタンを押すと、書く欄に名前と改行が入る", (await textarea.inputValue()) === "夜の部\n", JSON.stringify(await textarea.inputValue()));
  check("2. 押しただけでは送らない", requests.length === before && (await chat.locator(".ai-chat-msg.me", { hasText: "夜の部" }).count()) === 0);
  check("2. 書く欄に、続けて書ける(指が欄に移る)", await textarea.evaluate((el) => document.activeElement === el && el.selectionStart === el.value.length));
  // 二度押しても重ねない
  await chip.tap();
  check("2. 二度押しても、名前を重ねない", (await textarea.inputValue()) === "夜の部\n");
  await textarea.pressSequentially("先生のコメント: よくできました");
  await chat.locator(".ai-chat-send button", { hasText: "送る" }).tap();
  await chat.locator(".ai-chat-msg.ai", { hasText: "登録した『夜の部』で動きます。" }).waitFor({ timeout: 15000 });
  const sent = requests[before];
  const texts = sent ? userTexts(sent) : [];
  check("2. 名前と書いた中身を1回の発言で送る", texts.at(-1) === "夜の部\n先生のコメント: よくできました", JSON.stringify(texts));
  check("2. 受付には、【アプリ】の文で頼みの名前と手順が届く", (texts[0] ?? "").includes("登録した頼み: 夜の部") && (texts[0] ?? "").includes(`この発言は、登録した頼み『夜の部』です。次の手順で動いてください:\n${NIGHT}`), texts[0]);
  check("2. 送った後は、書く欄を空にする", (await textarea.inputValue()) === "");
  // 書きかけがあれば、その前に名前を足す(先に貼ってから押しても、1回の発言になる)
  await textarea.fill("書きかけのメモ");
  await chip.tap();
  check("2. 書きかけがあれば、その前に名前を足す", (await textarea.inputValue()) === "夜の部\n書きかけのメモ", JSON.stringify(await textarea.inputValue()));
  await textarea.fill("");

  // 3. 受付の頼みの札を押すと、登録する
  await textarea.fill("SK1225 覚えて");
  await chat.locator(".ai-chat-send .btn.primary").tap();
  const addCard = chat.locator(".ai-chat-card.skill", { hasText: "朝の部" });
  await addCard.waitFor({ timeout: 15000 });
  check("3. 頼みの札「頼みに登録しますか」と手順が出る", (await addCard.locator(".ai-chat-card-title").textContent()) === "頼みに登録しますか" && (await addCard.textContent()).includes(MORNING));
  const addSent = requests.find((r) => userTexts(r).some((t) => t === "SK1225 覚えて"));
  check("3. 毎回の【アプリ】の文に、頼みの名前を並べる", (addSent ? userTexts(addSent)[0] : "").includes("登録した頼み: 夜の部") && !(addSent ? userTexts(addSent)[0] : "").includes(NIGHT));
  check("3. 札を出しただけでは登録しない", (await skillsOf(m)).length === 1);
  await addCard.locator("button", { hasText: "登録する" }).tap();
  await addCard.locator(".ai-hint", { hasText: "登録しました" }).waitFor({ timeout: 8000 });
  await chat.locator(".ai-chat-skill-chip", { hasText: "朝の部" }).waitFor({ timeout: 8000 });
  check("3. 押すと登録し、書く欄の上のボタンが増える", JSON.stringify(await skillsOf(m)) === JSON.stringify([["夜の部", NIGHT], ["朝の部", MORNING]]));

  // 4. ある名前の札は、前と後の手順を出す。外すと変えない
  await textarea.fill("SK1225 直して");
  await chat.locator(".ai-chat-send .btn.primary").tap();
  const fixCard = chat.locator(".ai-chat-card.skill", { hasText: "頼みを直しますか" });
  await fixCard.waitFor({ timeout: 15000 });
  const olds = await fixCard.locator(".ai-chat-skill-steps.old").textContent();
  const news = await fixCard.locator(".ai-chat-skill-steps:not(.old)").textContent();
  check("4. 直す札は、前の手順と新しい手順を出す", olds === NIGHT && news === NIGHT2, `${olds} → ${news}`);
  await fixCard.locator("button", { hasText: "外す" }).tap();
  await fixCard.locator(".ai-hint", { hasText: "外しました" }).waitFor({ timeout: 8000 });
  check("4. 外すと、手順を変えない", JSON.stringify((await skillsOf(m))[0]) === JSON.stringify(["夜の部", NIGHT]));

  // 5. 欄で直す・欄の中で確かめてから消す
  await headBtn.tap();
  await box.waitFor({ timeout: 8000 });
  // 直す欄では名前が入力欄の中に入り、文字で探せなくなる。夜の部は登録した順で先頭
  const night = box.locator(".ai-chat-skill-item").first();
  check("5. 一覧は登録した順(夜の部・朝の部)", JSON.stringify(await box.locator(".ai-chat-skill-name").allTextContents()) === JSON.stringify(["夜の部", "朝の部"]));
  await night.locator("button", { hasText: "直す" }).tap();
  const editSteps = night.locator("textarea");
  check("5. 「直す」で、今の名前と手順の欄になる", (await night.locator("input").inputValue()) === "夜の部" && (await editSteps.inputValue()) === NIGHT);
  await editSteps.fill(NIGHT3);
  await night.locator("button.primary", { hasText: "直す" }).tap();
  await m.locator(".app-toast", { hasText: "頼み『夜の部』を直しました" }).waitFor({ timeout: 8000 });
  check("5. 直すと台帳に残る", JSON.stringify((await skillsOf(m))[0]) === JSON.stringify(["夜の部", NIGHT3]));
  const morning = box.locator(".ai-chat-skill-item", { hasText: "朝の部" });
  await morning.locator("button", { hasText: "消す" }).tap();
  const confirm = morning.locator(".ai-confirm");
  await confirm.waitFor({ timeout: 8000 });
  check("5. 「消す」は、欄の中で確かめる(まだ消さない)", (await confirm.textContent()).includes("『朝の部』を消しますか") && (await skillsOf(m)).length === 2);
  await confirm.locator("button", { hasText: "やめる" }).tap();
  check("5. 「やめる」で、消さずに戻る", (await morning.locator(".ai-confirm").count()) === 0 && (await skillsOf(m)).length === 2);
  await morning.locator("button", { hasText: "消す" }).tap();
  await morning.locator(".ai-confirm .btn.danger").tap();
  await chat.locator(".ai-chat-skill-chip", { hasText: "朝の部" }).waitFor({ state: "detached", timeout: 8000 });
  check("5. 確かめて消すと、ボタンも消える", JSON.stringify(await skillsOf(m)) === JSON.stringify([["夜の部", NIGHT3]]));

  // 6. AI の鍵は断る
  const asAi = await fetch(`${B}/api/chat/skills`, { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e" } });
  const asAiPost = await fetch(`${B}/api/chat/skills`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "claude-code:e2e", "Content-Type": "application/json" },
    body: JSON.stringify({ name: "AIの頼み", steps: "x" }),
  });
  check("6. 頼みの口は、AI の鍵では読めず書けない", asAi.status === 403 && asAiPost.status === 403, `${asAi.status} ${asAiPost.status}`);

  // 7. スマホの幅: 頼みが多くても横に動かない。ボタンは折り返し、書く欄と送るボタンは見える
  for (let i = 2; i <= 20; i++) {
    const name = i % 3 === 0 ? `ながいなまえのたのみをためしています${String(i).padStart(2, "0")}` : i % 3 === 1 ? `LongAsciiSkillName${String(i).padStart(2, "0")}` : `頼み${i}`;
    const r = await postSkill(m, name, `手順${i}`);
    if (r.status !== 201) check(`7. 頼み${i}を足す`, false, JSON.stringify(r));
  }
  check("7. 21個目は断る", (await postSkill(m, "21個目", "x")).status === 400);
  await m.reload();
  chat = await openChat();
  const chips = chat.locator(".ai-chat-skill-chip");
  await chips.first().waitFor({ timeout: 8000 });
  check("7. ボタンは20個", (await chips.count()) === 20);
  const boxes = await chips.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right, top: r.top })));
  const tops = new Set(boxes.map((b) => Math.round(b.top)));
  check("7. ボタンは折り返して並ぶ", tops.size >= 2, String(tops.size));
  check("7. ボタンは画面の幅に収まる", boxes.every((b) => b.left >= 0 && b.right <= W), JSON.stringify(boxes.filter((b) => b.right > W)));
  const wide = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("7. 横に動かない", wide <= 0, String(wide));
  const sendBox = await chat.locator(".ai-chat-send .btn.primary").boundingBox();
  const taBox = await chat.locator(".ai-chat-compose textarea").boundingBox();
  check("7. 書く欄と送るボタンは、画面の中に見える", !!sendBox && !!taBox && sendBox.y + sendBox.height <= H && taBox.y > 0, JSON.stringify({ sendBox, taBox }));
  await m.screenshot({ path: `${SP}/sk1225-phone-chips.png` });
  await chat.locator(".ai-chat-head button", { hasText: "頼み" }).tap();
  const fullBox = chat.locator(".ai-chat-skills");
  await fullBox.waitFor({ timeout: 8000 });
  check("7. 20個ある時は、足す欄の代わりに上限を出す", (await fullBox.locator(".ai-chat-skill-form.add").count()) === 0 && (await fullBox.textContent()).includes("頼みは20個まで登録できます"));
  const sendBox2 = await chat.locator(".ai-chat-send .btn.primary").boundingBox();
  check("7. 欄を開いても、送るボタンは画面の中", !!sendBox2 && sendBox2.y + sendBox2.height <= H && sendBox2.y > 0, JSON.stringify(sendBox2));
  const wide2 = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("7. 欄を開いても、横に動かない", wide2 <= 0, String(wide2));
  await m.screenshot({ path: `${SP}/sk1225-phone-box.png` });
  await ctx.close();
} catch (e) {
  fail++;
  console.log("FAIL 例外", e?.message ?? e);
} finally {
  await browser.close();
  mock.close();
}
check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
