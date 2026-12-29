import http from "node:http";
import { chromium } from "playwright-core";
// #1837: 声の会話の要約が届いたら、話しかけなくても、秘書がタスクに照らして、案とまとめを窓に並べる。
// #1838: 秘書が書いて人間が押したコメントは、「秘書」「あなたが押した」と出る。
// Claude API は偽の物(CHAT_API_BASE)で受ける。要約は、Claude アプリの AI として /api/mcp へ渡す。
// 確かめる事: 窓を開いて待つ間の知らせ・途中の様子・まとめと案(スマホと PC)・人間の発言が増えない・押すとコメントが付く・書いた人の名前・横にはみ出さない・ページのエラーが無い
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const MOCK_PORT = Number(process.env.CLAUDE_MOCK_PORT ?? 4027);
const KEY = "sk-ant-api03-e2e-good-key-000000000000";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => {
  if (!ok) fail++;
  console.log(ok ? "PASS" : "FAIL", n, info);
};
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const req = async (m, p, b) => {
  const r = await fetch(B + p, { method: m, headers: { Cookie: COOKIE, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};

// ---- 偽の Claude API ----
const target = { seq: 0 };
const sent = [];
const COMMENT = "板は木に決まりました。塗り直しは2年に1回の前提で、木の板の候補を3つ挙げてください";
const SUMMARY = ["花壇の柵の話でした。\n\n", "**済んでいる事**\n- 今週末に柵を直す事は、もう予定に入っています\n\n", "**押してほしい物**\n- 柵の板のタスクに、木に決まった事を伝える\n- 花壇の幅を測るタスクを、新しく作る\n\n", "**決めてほしい事**\n- 入口の花台も、一緒に作りますか?"];
const steps = [
  { blocks: [{ type: "tool_use", id: "u1", name: "search_tasks", input: { query: "柵" } }], stop: "tool_use" },
  {
    blocks: [
      { type: "tool_use", id: "u2", name: "propose_change", input: () => ({ seq: target.seq, comment: COMMENT }) },
      { type: "tool_use", id: "u3", name: "propose_task", input: { title: "LD1837 花壇の幅を測る", description: "板の枚数を決めるために、花壇の4辺を測る", assignee: "human" } },
    ],
    stop: "tool_use",
  },
  { blocks: [{ type: "text", parts: SUMMARY }], stop: "end_turn" },
];
const mock = http.createServer(async (q, res) => {
  let raw = "";
  for await (const c of q) raw += c;
  const path = new URL(q.url, "http://x").pathname;
  const json = (b) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(b));
  if (path.startsWith("/v1/models/")) return json({ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-11-01T00:00:00Z" });
  if (path.endsWith("/count_tokens")) return json({ input_tokens: 12 });
  const body = JSON.parse(raw);
  sent.push(body);
  const step = steps[Math.min(sent.length - 1, steps.length - 1)];
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: `msg_${sent.length}`, type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, output_tokens: 1 } } });
  for (const [index, b] of step.blocks.entries()) {
    ev("content_block_start", { index, content_block: b.type === "text" ? { type: "text", text: "" } : { type: "tool_use", id: b.id, name: b.name, input: {} } });
    if (b.type === "text") {
      for (const text of b.parts) {
        await sleep(1500);
        ev("content_block_delta", { index, delta: { type: "text_delta", text } });
      }
    } else ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(typeof b.input === "function" ? b.input() : b.input) } });
    ev("content_block_stop", { index });
  }
  ev("message_delta", { delta: { stop_reason: step.stop, stop_sequence: null }, usage: { output_tokens: 30 } });
  ev("message_stop", {});
  res.end();
});
await new Promise((ok) => mock.listen(MOCK_PORT, "127.0.0.1", ok));

const board = (await req("POST", "/api/tasks", { title: "LD1837 柵の板を選ぶ", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" })).json.task;
target.seq = board.seq;
check("鍵を入れる", (await req("POST", "/api/chat/key", { key: KEY })).status === 200);
const told = await fetch(`${B}/api/mcp`, {
  method: "POST",
  headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": "ClaudeTalk", "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_comment", arguments: { id: "talk", text: "花壇の柵は、金属をやめて木にする事に決めた\n塗り直しは2年に1回なら平気\n入口に花台を置く案も出た" } } }),
});
check("声の会話の要約を渡す", (await told.text()).includes("秘書に渡しました"));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".ai-chat *")].every((e) => e.getBoundingClientRect().right <= innerWidth + 1));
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
  await p.locator(".talk-card").first().waitFor();
  return { ctx, p };
}
const { ctx, p } = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, true);
const wait = p.locator(".ai-chat-notice", { hasText: "声の会話の要約が届きました" });
check("窓を開いて待つ間、これからまとめる事が出る", await wait.waitFor({ timeout: 8000 }).then(() => true, () => false));
check("待っている間も、話しかけられる", await p.locator(".ai-chat-compose textarea").isEnabled());
check("待つ間の知らせで、横にはみ出さない", await fits(p));
await p.screenshot({ path: `${SP}/ld1837-wait-phone.png` });
const busy = p.locator(".ai-chat-typing", { hasText: "声の会話を、タスクに照らしています" });
check("話しかけなくても、秘書が動き始める", await busy.waitFor({ timeout: 60000 }).then(() => true, () => false));
const say = p.locator(".ai-msg.ai:not(.live)", { hasText: "花壇の柵の話でした" });
check("まとめが出る", await say.waitFor({ timeout: 30000 }).then(() => true, () => false));
await busy.waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
const text = await say.innerText();
check("まとめに、済んでいる事・押してほしい物・決めてほしい事が並ぶ", ["済んでいる事", "押してほしい物", "決めてほしい事"].every((s) => text.includes(s)));
const change = p.locator(".ai-chat-card", { hasText: COMMENT });
const fresh = p.locator(".ai-chat-card", { hasText: "花壇の幅を測る" });
check("今あるタスクに足す案と、新しいタスクの案が並ぶ", (await change.count()) === 1 && (await fresh.count()) === 1);
check("人間の発言は増えない", (await p.locator(".ai-msg.me").count()) === 0);
check("知らせは消える", (await wait.count()) === 0);
check("まとめと案で、横にはみ出さない", await fits(p));
await p.locator(".talk-card").first().scrollIntoViewIfNeeded();
await p.screenshot({ path: `${SP}/ld1837-top-phone.png` });
await say.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${SP}/ld1837-phone.png` });
const head = sent[0].messages.at(-1).content.map((b) => b.text ?? "").join("\n");
check("秘書に、要約の新しい分だけが渡る", head.includes("声の会話を仕切る") && head.includes("- 花壇の柵は、金属をやめて木にする事に決めた"), head.slice(0, 80));
check("押すまで、タスクは変わらない", !(await req("GET", `/api/tasks/${board.id}`)).json.activity.some((a) => a.action === "comment"));

// ---- 押した後の、書いた人の名前(#1838) ----
await change.getByRole("button", { name: /直す|足す/ }).first().click();
let note = null;
for (let i = 0; i < 20 && !note; i++) {
  await sleep(300);
  note = (await req("GET", `/api/tasks/${board.id}`)).json.activity.find((a) => a.action === "comment");
}
check("押すと、コメントが付く。書き手は人間のまま、秘書の印が付く", note?.actor === "human" && JSON.parse(note.detail).pen === "secretary", JSON.stringify(note)?.slice(0, 160));
await ctx.close();

const w = await open({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" }, false);
await w.p.locator(".ai-msg.ai", { hasText: "花壇の柵の話でした" }).waitFor();
check("PC の窓でも、同じまとめが読める", await fits(w.p));
await w.p.screenshot({ path: `${SP}/ld1837-pc.png` });
await w.p.goto(`${B}/tasks/${board.id}`);
const card = w.p.locator(".comment-card.penned");
await card.first().waitFor();
const who = await card.first().innerText();
check("タスクの窓で、「秘書」「あなたが押した」と出る", who.includes("秘書") && who.includes("あなたが押した") && who.includes("木に決まりました") && !who.includes("自分"), who.slice(0, 80));
await card.first().scrollIntoViewIfNeeded();
await w.p.screenshot({ path: `${SP}/ld1838-task-pc.png` });
await w.p.goto(`${B}/ai`);
const line = w.p.locator(".ai-msg", { hasText: "木に決まりました" }).first();
await line.waitFor({ timeout: 15000 }).catch(() => {});
check("AI の画面でも、「秘書(あなたが押した)」と出る", ((await line.innerText().catch(() => "")) ?? "").includes("秘書(あなたが押した)"));
await w.ctx.close();
await browser.close();
mock.close();

check("ページのエラーが無い", errors.length === 0, errors.join(" | "));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
