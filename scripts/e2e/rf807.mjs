import { chromium } from "playwright-core";
// #807: リファレンスの型を、AI が質問に添える(C)。節目に型を並べる欄は、どの画面にも出さない(D)。
// スマホの幅で確かめる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const errors = [];

const req = async (method, path, data) =>
  (await fetch(`${B}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": "e2e:seed" }, body: data ? JSON.stringify(data) : undefined })).json();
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

// 型を入れる(事業AI が set_reference で入れる形)
const set = await mcp("claude-code:haruki", "set_reference", {
  merge: true,
  scenes: [{ no: 3, title: "決めるとき", items: [{ pattern: "RF807 戻れる扉か、戻れない扉か", note: "戻れる決定は速く、戻れない決定だけ遅く" }] }],
});
check("the business AI adds a pattern", !set.error, JSON.stringify(set).slice(0, 160));
const ref = await mcp("e2e:seed", "get_reference", { scene: 3 });
const pattern = ref.scenes?.[0]?.items?.find((i) => i.pattern.startsWith("RF807"));
check("an AI reads the pattern id", Number.isInteger(pattern?.id), JSON.stringify(ref).slice(0, 160));

const { task } = await req("POST", "/api/tasks", { title: "RF807 申込の出し方を決める", status: "todo", assigneeType: "ai" });
const half = await mcp("e2e:seed", "ask_human", { purpose: "画面の流れを試すため", task_id: task.id, question: "窓口と郵送のどちらにしますか", options: ["窓口", "郵送"], pattern_id: pattern?.id });
check("a pattern without its reason is refused", (half.error ?? "").includes("pattern_note"), JSON.stringify(half).slice(0, 160));
const asked = await mcp("e2e:seed", "ask_human", {
  purpose: "画面の流れを試すため",
  task_id: task.id,
  question: "窓口と郵送のどちらにしますか",
  options: ["窓口", "郵送"],
  pattern_id: pattern?.id,
  pattern_note: "どちらを選んでも後で変えられるので、速く決めてよいです",
});
check("the AI asks with a pattern", asked.question?.hint?.pattern === pattern?.pattern, JSON.stringify(asked).slice(0, 200));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));

// C: 質問の下に、型の名前(リファレンスのその場面へ)と AI の1行が出る
await p.goto(`${B}/tasks/${task.id}`);
const hint = p.locator(".detail-question .question-hint");
await hint.waitFor({ timeout: 10_000 });
const link = hint.locator("a");
check("C: the question shows the pattern linked to its scene", (await link.textContent()) === pattern?.pattern && (await link.getAttribute("href")) === "/reference#scene-3");
check("C: the question shows why it helps", ((await hint.textContent()) ?? "").includes("速く決めてよいです"));
await p.screenshot({ path: `${SP}/rf807-question.png` });

// D: 節目に型を並べる欄は、どの画面にも出ない
for (const path of ["/", "/timeline", "/review", `/tasks/${task.id}`]) {
  await p.goto(`${B}${path}`);
  await p.waitForTimeout(1200);
  check(`D: no pattern panel on ${path}`, (await p.locator(".ref-hint, .ref-chip").count()) === 0 && !((await p.locator("body").textContent()) ?? "").includes("この型を使った"));
}

// C: リファレンスのページに、質問に添えた回数が出る
await p.goto(`${B}/reference`);
const item = p.locator(".ref-item", { hasText: "RF807 戻れる扉か" });
await item.waitFor({ timeout: 10_000 });
check("C: the reference page counts the question", ((await item.textContent()) ?? "").includes("質問に添えた 1回"), await item.textContent());
check("no horizontal overflow", (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
