import { chromium } from "playwright-core";
// #1338: 質問に「AI の案」の欄を足す。AI は ask_human の recommended と recommended_reason で、勧める選択肢と訳を渡す。
// 確かめる事: 選択肢に無い案・訳の無い案は断る・タスクの窓・質問箱・AI の画面の3つで、案の1行と選択肢の印が出る・
// 案の無い質問には出さない・案どおりに答えると aiPickHit が true・スマホの幅で横に動かない。scripts/e2e/run.sh から起動する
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
const AI = "claude-code:haruki"; // 事業AI(呼び名の既定がある。AI の画面に列が出る)

const req = async (method, path, data, actor = "e2e:seed") =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": actor }, body: data ? JSON.stringify(data) : undefined })).json();
const mcp = async (actor, name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const newTask = async (title) => (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI })).task;
const OPTS = ["窓口で出す", "郵送で出す"];
const WHY = "締切まで5日あり、窓口は平日しか開いていないため";

// 道具(MCP)で聞く。選択肢に無い案と、訳の無い案は断る
const task = await newTask("AP1338 申込の出し方を決める");
const wrong = await mcp(AI, "ask_human", { purpose: "画面の流れを試すため", task_id: task.id, question: "どちらで出しますか", options: OPTS, recommended: "持って行く", recommended_reason: WHY });
check("an AI's pick that is not an option is refused", (wrong.error ?? "").includes("options にありません"), JSON.stringify(wrong).slice(0, 160));
const half = await mcp(AI, "ask_human", { purpose: "画面の流れを試すため", task_id: task.id, question: "どちらで出しますか", options: OPTS, recommended: "郵送で出す" });
check("an AI's pick without a reason is refused", (half.error ?? "").includes("recommended_reason"), JSON.stringify(half).slice(0, 160));
const asked = await mcp(AI, "ask_human", { purpose: "画面の流れを試すため", task_id: task.id, question: "どちらで出しますか", options: OPTS, recommended: "郵送で出す", recommended_reason: WHY });
check("the AI asks with its pick", asked.question?.aiPick === "郵送で出す" && asked.question?.aiPickReason === WHY, JSON.stringify(asked).slice(0, 200));
const plainTask = await newTask("AP1338 案の無い質問");
const plain = await mcp(AI, "ask_human", { purpose: "画面の流れを試すため", task_id: plainTask.id, question: "どちらにしますか", options: ["左", "右"] });
check("a question without a pick has none", plain.question?.aiPick === null, JSON.stringify(plain).slice(0, 160));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });

/** 案の1行と選択肢の印を確かめる。印は案の選択肢だけに付く */
async function seesPick(where, scope, optionSel) {
  const line = scope.locator(".question-aipick");
  await line.waitFor({ timeout: 15_000 });
  const text = (await line.textContent()) ?? "";
  check(`${where}: the AI's pick and why`, text.includes("AI の案") && text.includes("郵送で出す") && text.includes(WHY), text);
  const marked = scope.locator(optionSel, { hasText: "郵送で出す" }).locator(".aipick-badge");
  const other = scope.locator(optionSel, { hasText: "窓口で出す" }).locator(".aipick-badge");
  check(`${where}: the picked option is marked`, (await marked.count()) === 1 && (await other.count()) === 0);
}

for (const [label, opts] of [
  ["PC", { viewport: { width: 1280, height: 900 } }],
  ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }],
]) {
  const ctx = await browser.newContext(opts);
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${label}: ${String(e)}`));

  // タスクの窓
  await p.goto(`${B}/tasks/${task.id}`);
  await seesPick(`${label} task window`, p.locator(".detail-question").first(), ".question-option");
  await p.screenshot({ path: `${SP}/ap1338-task-${label}.png` });
  check(`${label} task window: no horizontal overflow`, (await p.evaluate(() => document.documentElement.scrollWidth)) <= (label === "PC" ? 1280 : 390));

  // 質問箱
  await p.goto(`${B}/?q=${asked.question.id}`);
  await seesPick(`${label} question box`, p.locator(".bell-panel"), ".question-option");
  await p.screenshot({ path: `${SP}/ap1338-box-${label}.png` });

  // 案の無い質問には出さない
  await p.goto(`${B}/tasks/${plainTask.id}`);
  await p.locator(".detail-question").first().waitFor({ timeout: 15_000 });
  check(`${label}: a question without a pick shows no pick`, (await p.locator(".question-aipick, .aipick-badge").count()) === 0);

  // AI の画面(PC だけ。スマホは列を選ぶ手順が要るため、PC で見る)
  if (label === "PC") {
    await p.goto(`${B}/ai`);
    await seesPick("PC AI screen", p.locator(`#ai-thread-${task.id}`), ".ai-options button");
    await p.screenshot({ path: `${SP}/ap1338-ai-PC.png` });
  }
  await ctx.close();
}

// 案どおりに答えると、当たり(人間として、ログインして答える)
const login = await fetch(`${B}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const ans = await fetch(`${B}/api/questions/${asked.question.id}/answer`, {
  method: "POST",
  headers: { Cookie: COOKIE, "content-type": "application/json" },
  body: JSON.stringify({ answer: "郵送で出す" }),
}).then((r) => r.json());
const got = await mcp(AI, "get_task", { id: task.id });
const q = (got.questions ?? []).find((x) => x.id === asked.question.id);
check("answering as the AI picked counts as a hit", q?.aiPickHit === true, JSON.stringify(ans).slice(0, 120) + " / " + JSON.stringify(q).slice(0, 200));

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
