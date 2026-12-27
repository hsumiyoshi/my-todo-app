import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// #653: 報告の書き方の決まり。MCP を使う AI が、報告を書く前に決まりを読め、形の足りない報告は complete_task が受け付けない。
// 人間が「わかりやすい」と言った形(頭に「何の話か」、どこかに「あなたの分」)を、機械で確かめる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const AI = "claude-code:rp653";
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const tr = new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": AI } } });
const mcp = new Client({ name: "t", version: "1" });
await mcp.connect(tr);
const call = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); return { err: !!r.isError, text: r.content[0].text }; };
const server = async (id) => (await req("GET", `/api/tasks/${id}`)).json;

// --- 決まりを読める場所 ---
const tools = (await mcp.listTools()).tools;
const desc = (name) => tools.find((t) => t.name === name)?.description ?? "";
const complete = desc("complete_task");
check("complete_task: the description carries the report rules", complete.includes("【報告の書き方(人間が決めた。#653)】") && complete.includes("前のやり取りを覚えていない") && complete.includes("何の話か") && complete.includes("あなたの分は、ありません") && complete.includes("なぜ、あなたの手が要るのか") && complete.includes("受け付けない"), complete.slice(-200));
check("complete_task: the report field says what is required", JSON.stringify(tools.find((t) => t.name === "complete_task")?.inputSchema ?? {}).includes("頭に「何の話か」"));
check("ask_human: the description tells how to write for a reader without context", desc("ask_human").includes("前のやり取りを覚えていない人間がスマホで読む前提") && desc("ask_human").includes("決めてほしい事を先に、1つずつ"));

const t = (await req("POST", "/api/tasks", { title: "RP653 見張りを消す", status: "todo", assigneeType: "ai", assigneeId: AI, project: "rp653" }, AI)).json.task;
const briefing = JSON.parse((await call("get_briefing", { task_id: t.id })).text).markdown;
check("get_briefing: the work order carries the report rules after the steps", briefing.includes("## 報告の書き方(人間が決めた。#653)") && briefing.indexOf("## 進め方") < briefing.indexOf("## 報告の書き方") && briefing.includes("途中で止まった時") && briefing.includes("心配しなくていい事"), briefing.slice(-300));

// --- 形の足りない報告は、受け付けない ---
await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, AI);
let r = await call("complete_task", { purpose: "画面の流れを試すため", id: t.id, report: "消しました" });
check("a bare report is refused with both missing parts named", r.err && r.text.includes("報告を受け付けませんでした") && r.text.includes("頭に「何の話か」が有りません") && r.text.includes("「あなたの分」が有りません") && r.text.includes("もう一度 complete_task を呼んでください"), r.text.slice(0, 200));
let now = await server(t.id);
check("the refused report is not delivered (the task stays in progress, unreported)", now.task.status === "doing" && !now.task.reportedAt && !JSON.stringify(now.activity ?? []).includes("消しました"), JSON.stringify([now.task.status, now.task.reportedAt]));

r = await call("complete_task", { purpose: "画面の流れを試すため", id: t.id, report: "## 何の話か\n止めてあった見張りを消す件です。消しました。" });
check("a report without the human's part is refused, naming only that part", r.err && r.text.includes("「あなたの分」が有りません") && !r.text.includes("頭に「何の話か」が有りません"), r.text.slice(0, 200));

r = await call("complete_task", { purpose: "画面の流れを試すため", id: t.id, report: "消しました。あなたの分は、ありません。" });
check("a report without the opening topic is refused, naming only that part", r.err && r.text.includes("頭に「何の話か」が有りません") && !r.text.includes("「あなたの分」が有りません"), r.text.slice(0, 200));
check("still unreported after three refusals", !(await server(t.id)).task.reportedAt);

// --- 答えやすくする決まり(#1742): 目的・背景・決めないとどうなるか・表の欄の長さ ---
const FORM = "## 何の話か\n止めてあった見張りを消す件です。\n\n## あなたの分\n下から選んでください。";
r = await call("complete_task", { id: t.id, report: FORM });
check("a report whose purpose is nowhere is refused", r.err && r.text.includes("purpose に、終わると何に役立つか"), r.text.slice(0, 260));
r = await call("complete_task", { id: t.id, purpose: "使わない通知を減らすため", report: FORM, decisions: [{ ask: "記録も消すか", options: ["消す", "残す"], if_undecided: "特になし" }] });
check("a decision without its background, or that can wait, is refused", r.err && r.text.includes("背景が有りません") && r.text.includes("決めなくても進む事です"), r.text.slice(0, 400));
r = await call("complete_task", { id: t.id, purpose: "使わない通知を減らすため", report: `${FORM}\n\n| 物 | 中身 |\n|---|---|\n| 記録 | ${"長い文を表に入れた見本。".repeat(4)} |` });
check("a table with a long sentence in a cell is refused", r.err && r.text.includes("表の欄が長すぎます"), r.text.slice(0, 260));
r = await call("ask_human", { task_id: t.id, question: "記録も消しますか", options: ["消す", "残す"] });
now = await server(t.id);
check("a question whose purpose is nowhere is refused, and the task does not wait", r.err && r.text.includes("質問を受け付けませんでした") && now.task.status === "doing", `${now.task.status} ${r.text.slice(0, 200)}`);
check("still unreported after these refusals", !now.task.reportedAt);

// --- 形の揃った報告は、短くても受け付ける ---
const GOOD = "## 何の話か\n止めてあった見張りを消す件です。消しました。\n\nあなたの分は、ありません。";
r = await call("complete_task", { purpose: "画面の流れを試すため", id: t.id, report: GOOD });
now = await server(t.id);
check("a short report in the agreed form is accepted and delivered", !r.err && r.text.includes("報告として人間に届きました") && !!now.task.reportedAt && JSON.stringify(now.activity ?? []).includes("止めてあった見張りを消す件です"), r.text.slice(0, 160));

// --- 人間は、今までどおり自分の言葉で完了にできる(決まりは AI の報告だけ) ---
const h = (await req("POST", "/api/tasks", { title: "RP653 人間の用事", status: "todo", assigneeType: "human", project: "rp653" }, AI)).json.task;
const done = await req("PATCH", `/api/tasks/${h.id}`, { status: "done" });
check("the human can still finish a task without any report", done.status === 200 && done.json.task.status === "done", JSON.stringify(done.json).slice(0, 120));

await mcp.close();
console.log(fail ? `${fail} FAILED` : "ALL PASS");
process.exit(fail ? 1 : 0);
