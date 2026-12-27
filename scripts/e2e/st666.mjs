import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// #666: 手順の欄。AI が人間に渡すタスクには、人間がやる動作を、やる順に書かせる。
// 足りなければ、MCP の create_task / update_task が受け付けない。手順は、詳細の題名のすぐ下に、番号つきで出る。
// scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
// 通った時は、添えた中身を出さない(断りの文の「Error」が、run.sh の落ちた行の抜き出しに混ざる)
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, ok ? "" : info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const AI = "claude-code:st666";
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const tr = new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI } } });
const mcp = new Client({ name: "t", version: "1" });
await mcp.connect(tr);
const call = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); return { err: !!r.isError, text: r.content[0].text }; };
const made = (r) => JSON.parse(r.text).task;
const server = async (id) => (await req("GET", `/api/tasks/${id}`)).json.task;
const titled = async (title) => ((await req("GET", `/api/tasks?project=st666`)).json.tasks ?? []).filter((t) => t.title === title).length;
const pad = (n) => "あ".repeat(n);
// 切れ目の無い英字の長い行(ちょうど60字)。スマホの幅では、行の途中で折り返さないと、枠からはみ出す
const LONG = "w".repeat(60);

// --- 決まりを読める場所 ---
const tools = (await mcp.listTools()).tools;
const tool = (name) => tools.find((t) => t.name === name);
const createDesc = tool("create_task")?.description ?? "";
check("create_task: the description carries the steps rules", createDesc.includes("【手順の欄(人間が決めた。#666)】") && createDesc.includes("steps に手順を必ず書く") && createDesc.includes("7行まで・1行は60字まで") && createDesc.includes("「検討する」"), createDesc.slice(-200));
check("create_task: the steps field says what is required", JSON.stringify(tool("create_task")?.inputSchema?.properties?.steps ?? {}).includes("AI が人間の担当のタスクを作る時は必ず書く"));
check("update_task: the description says steps cannot be emptied", (tool("update_task")?.description ?? "").includes("空にできない") && !!tool("update_task")?.inputSchema?.properties?.steps);
check("get_attachments: the capture rules ask for steps too", (tool("get_attachments")?.description ?? "").includes("steps に手順も書く"));

// --- 作る時: 人間に渡すタスクには、手順が要る ---
let r = await call("create_task", { title: "ST666 見本を取り寄せる", status: "todo", project: "st666", description: "送料は先方の負担" });
check("a task for the human without steps is refused", r.err && r.text.includes("受け付けませんでした") && r.text.includes("手順が有りません") && r.text.includes("create_task の説明"), r.text.slice(0, 160));
check("the refused task is not created", (await titled("ST666 見本を取り寄せる")) === 0);
r = await call("create_task", { title: "ST666 見本を取り寄せる", status: "todo", project: "st666", assigneeType: "human", steps: ["", "  "] });
check("blank lines do not count as steps", r.err && r.text.includes("手順が有りません"), r.text.slice(0, 120));
r = await call("create_task", { title: "ST666 見本を取り寄せる", status: "todo", project: "st666", steps: Array.from({ length: 8 }, (_, i) => `動作${i + 1}`) });
check("more than seven steps are refused", r.err && r.text.includes("手順が8行あります。7行まで"), r.text.slice(0, 160));
r = await call("create_task", { title: "ST666 見本を取り寄せる", status: "todo", project: "st666", steps: ["サイトを開く", pad(61)] });
check("a step over sixty characters is refused, naming the line", r.err && r.text.includes("2行目が長すぎます(61字)") && !r.text.includes("1行目が"), r.text.slice(0, 200));
check("still not created after four refusals", (await titled("ST666 見本を取り寄せる")) === 0);
r = await call("create_task", { quick: "ST666 牛乳を買う", project: "st666" });
check("the quick form needs steps too", r.err && r.text.includes("手順が有りません"), r.text.slice(0, 120));

const other = made(await call("create_task", { title: "ST666 値段を決める", status: "todo", project: "st666", assigneeType: "ai" }));
check("a task for an AI needs no steps", !!other?.id && other.assigneeType === "ai" && other.steps.length === 0, JSON.stringify(other?.steps));
r = await call("create_task", { quick: "ST666 表を作る @ai", project: "st666" });
check("the quick form for an AI needs no steps", !r.err && made(r).assigneeType === "ai", r.text.slice(0, 120));

const STEPS = ["1. A社のサイトを開き、「見本を頼む」を押す", "2) 届け先を入れて、「送る」を押す", `- 値段は タスク#${other.seq} で決める`, LONG];
const WANT = ["A社のサイトを開き、「見本を頼む」を押す", "届け先を入れて、「送る」を押す", `値段は タスク#${other.seq} で決める`, LONG];
r = await call("create_task", { title: "ST666 見本を取り寄せる", status: "todo", project: "st666", description: "送料は先方の負担", steps: STEPS });
const t = r.err ? null : made(r);
check("a task with steps is created, with the leading numbers dropped", !!t?.id && t.assigneeType === "human" && JSON.stringify(t.steps) === JSON.stringify(WANT), r.text.slice(0, 300));
r = await call("create_task", { quick: "ST666 牛乳を買う", project: "st666", steps: ["駅前の店で、牛乳を1本買う"] });
check("the quick form with one step is accepted", !r.err && JSON.stringify(made(r).steps) === JSON.stringify(["駅前の店で、牛乳を1本買う"]), r.text.slice(0, 200));

// --- 直す時 ---
r = await call("update_task", { id: t.id, steps: [] });
check("steps of a task handed to the human cannot be emptied", r.err && r.text.includes("手順を空にはできません"), r.text.slice(0, 160));
check("the refused update changes nothing", JSON.stringify((await server(t.id)).steps) === JSON.stringify(WANT));
r = await call("update_task", { id: t.id, steps: [pad(61)] });
check("an update with a long step is refused", r.err && r.text.includes("1行目が長すぎます"), r.text.slice(0, 160));
r = await call("update_task", { id: t.id, description: "送料は先方の負担。期限は月末" });
check("a task that has steps can have its description edited alone", !r.err && made(r).description === "送料は先方の負担。期限は月末" && made(r).steps.length === 4, r.text.slice(0, 160));

// 前に作られた、手順の無いタスク(REST は確かめないので、前の形を REST で作る)
const legacy = (await req("POST", "/api/tasks", { title: "ST666 前に作った物", status: "todo", project: "st666", assigneeType: "human", description: "前の説明" }, AI)).json.task;
check("the seed for an old task has no steps", legacy?.createdBy === `ai:${AI}` && legacy.steps.length === 0, JSON.stringify([legacy?.createdBy, legacy?.steps]));
r = await call("update_task", { id: legacy.id, dueDate: "2031-05-10" });
check("an old task without steps can still have its date changed", !r.err && made(r).dueDate === "2031-05-10", r.text.slice(0, 160));
r = await call("update_task", { id: legacy.id, description: "書き足した説明" });
check("editing the description of an old task asks for steps", r.err && r.text.includes("このタスクには、手順が有りません。説明を直す時は"), r.text.slice(0, 200));
check("the refused edit leaves the description as it was", (await server(legacy.id)).description === "前の説明");
r = await call("update_task", { id: legacy.id, description: "書き足した説明", steps: ["窓口で、書類を出す"] });
check("editing the description together with steps is accepted", !r.err && made(r).description === "書き足した説明" && JSON.stringify(made(r).steps) === JSON.stringify(["窓口で、書類を出す"]), r.text.slice(0, 200));

// AI の担当の物を、人間に渡す時
r = await call("update_task", { id: other.id, assigneeType: "human" });
check("handing an AI task over to the human asks for steps", r.err && r.text.includes("人間に渡す時は、steps に手順も書いてください"), r.text.slice(0, 200));
check("the refused hand-over keeps the AI as the assignee", (await server(other.id)).assigneeType === "ai");
r = await call("update_task", { id: other.id, assigneeType: "human", steps: ["候補の値段を3つ書き出す"] });
check("handing over with steps is accepted", !r.err && made(r).assigneeType === "human" && made(r).steps.length === 1, r.text.slice(0, 200));

// 人間が作ったタスクには、求めない。人間は、手順を自由に直せる
const mine = (await req("POST", "/api/tasks", { title: "ST666 自分で作った物", status: "todo", project: "st666", description: "メモ" })).json.task;
r = await call("update_task", { id: mine.id, description: "AI が書き足したメモ" });
check("a task the human made needs no steps when an AI edits it", !r.err && made(r).steps.length === 0, r.text.slice(0, 160));
const cleared = await req("PATCH", `/api/tasks/${legacy.id}`, { steps: [] });
check("the human may empty the steps", cleared.status === 200 && cleared.json.task.steps.length === 0, JSON.stringify(cleared.json).slice(0, 120));

// --- 作業指示書 ---
const briefing = JSON.parse((await call("get_briefing", { task_id: t.id })).text).markdown;
check("get_briefing: the steps come numbered, before the description", briefing.includes(`## 手順(人間の画面で、題名のすぐ下に出る。update_task の steps で直す)\n1. ${WANT[0]}\n2. ${WANT[1]}`) && briefing.indexOf("## 手順") < briefing.indexOf("## 説明"), briefing.slice(0, 400));
await mcp.close();

// --- 画面 ---
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const openById = (page, id) => page.evaluate((id) => window.dispatchEvent(new CustomEvent("todo:open-task", { detail: { id } })), id);
const boxOf = async (page, sel) => page.locator(sel).first().boundingBox();
for (const [tag, viewport, extra] of [["pc", { width: 1440, height: 900 }, {}], ["phone", { width: 390, height: 844 }, { isMobile: true, hasTouch: true }]]) {
  const ctx = await browser.newContext({ viewport, ...extra });
  await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${B}/`);
  await p.waitForTimeout(1200);
  await openById(p, t.id);
  await p.locator(".task-modal .task-steps").waitFor({ timeout: 10_000 }).catch(() => {});
  await p.waitForTimeout(500);
  const steps = p.locator(".task-modal .task-steps");
  check(`${tag}: the steps block is shown once`, (await steps.count()) === 1);
  check(`${tag}: the block is labelled`, (await steps.locator(".task-steps-label").textContent()) === "手順" && (await steps.getAttribute("aria-label")) === "手順");
  await steps.locator(".task-ref-title").waitFor({ timeout: 10_000 }).catch(() => {});
  const items = await steps.locator("ol > li").allTextContents();
  check(`${tag}: each step is one numbered line, in order`, JSON.stringify(items) === JSON.stringify([WANT[0], WANT[1], `値段は タスク#${other.seq}「ST666 値段を決める」(あなたがやる) で決める`, WANT[3]]), JSON.stringify(items));
  check(`${tag}: the list numbers its lines`, (await steps.locator("ol").evaluate((el) => getComputedStyle(el.querySelector("li")).listStyleType)) === "decimal");
  check(`${tag}: a task number inside a step is a link`, JSON.stringify(await steps.locator(".task-ref").allTextContents()) === JSON.stringify([`#${other.seq}「ST666 値段を決める」(あなたがやる)`]));
  const titleBox = await boxOf(p, ".task-modal .title-input");
  const stepsBox = await steps.boundingBox();
  const descBox = await boxOf(p, ".task-modal .desc-render");
  // タスクのしおり(#1122 の B。人間が「窓の一番上」を選んだ)は、題名と手順の間に入る。手順は、しおりのすぐ下
  // しおりの無いタスクでは「しおりを書く」の小さなボタン(.resume-note-add)が、書いたタスクでは .resume-note が入る
  const noteSel = ".task-modal .resume-note, .task-modal .resume-note-add";
  const noteBox = (await p.locator(noteSel).count()) ? await boxOf(p, noteSel) : null;
  const above = noteBox ?? titleBox;
  check(
    `${tag}: the steps sit right under the title (and its bookmark note), above the description`,
    stepsBox.y >= above.y + above.height - 1 && stepsBox.y - (above.y + above.height) < 24 && (!noteBox || noteBox.y >= titleBox.y + titleBox.height - 1) && stepsBox.y + stepsBox.height <= descBox.y + 1,
    JSON.stringify({ titleBox, noteBox, stepsBox, descBox })
  );
  check(`${tag}: the steps are on the first screen`, stepsBox.y > 0 && stepsBox.y + stepsBox.height < viewport.height, JSON.stringify(stepsBox));
  // 切れ目の無い長い行は、行の途中で折り返す。枠からはみ出さない
  // 折り返さない行は、行の箱ごと枠より広くなる(並びが grid なので、行の箱が中身の幅まで伸びる)。行の右端を、枠の右端と比べる
  const spill = await steps.evaluate((el) => [...el.querySelectorAll("ol > li")].map((li) => Math.round(Math.max(li.getBoundingClientRect().right - el.getBoundingClientRect().right, li.scrollWidth - li.clientWidth))));
  check(`${tag}: a long step wraps inside the block`, spill.every((d) => d <= 1) && stepsBox.x >= 0 && stepsBox.x + stepsBox.width <= viewport.width && (await p.evaluate(() => document.documentElement.scrollWidth)) <= viewport.width, JSON.stringify({ spill, stepsBox }));
  await p.screenshot({ path: `${SP}/st666-${tag}.png` });
  // 番号を押すと、そのタスクが開く(編集には入らない)
  await steps.locator(".task-ref").click();
  await p.locator(".ref-peek-open").click();
  await p.locator(".modal-back").waitFor({ timeout: 5000 }).catch(() => {});
  check(`${tag}: pressing the number opens that task`, (await p.locator(".task-modal .title-input").inputValue()) === "ST666 値段を決める", await p.locator(".task-modal .title-input").inputValue());
  check(`${tag}: the opened task shows its own steps`, JSON.stringify(await p.locator(".task-modal .task-steps ol > li").allTextContents()) === JSON.stringify(["候補の値段を3つ書き出す"]));
  await p.locator(".task-modal .modal-close").click();
  await p.waitForTimeout(400);
  // 手順の無いタスクでは、欄を出さない
  await openById(p, mine.id);
  await p.locator(".task-modal .title-input").waitFor();
  await p.waitForTimeout(500);
  check(`${tag}: a task without steps shows no steps block`, (await p.locator(".task-modal .title-input").inputValue()) === "ST666 自分で作った物" && (await p.locator(".task-modal .task-steps").count()) === 0);
  check(`${tag}: no page errors`, errors.length === 0, JSON.stringify(errors));
  await ctx.close();
}
await browser.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
