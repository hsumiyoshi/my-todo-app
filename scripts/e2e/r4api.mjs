import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import Database from "better-sqlite3";
// E2E テスト(リポジトリ外から取り込んだ物)。scripts/e2e/run.sh から起動する。
// 接続先は環境変数で渡す: E2E_BASE / E2E_PASSWORD / E2E_TOKEN / E2E_DB(直接書き換える物だけ)
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
  db: process.env.E2E_DB ?? "",
  out: new URL("./out", import.meta.url).pathname,
  chromium: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
};

const B = __E2E.base;
const DBP = __E2E.db;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: __E2E.password }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => ai ? { Authorization: `Bearer ${__E2E.token}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const today = new Date().toLocaleDateString("sv-SE");
const AI = "claude-code:r4";
const tr = new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${__E2E.token}`, "X-Actor-Id": AI } } });
const mcp = new Client({ name: "t", version: "1" });
await mcp.connect(tr);
const call = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); return { err: r.isError, text: r.content[0].text, json: (() => { try { return JSON.parse(r.content[0].text); } catch { return null; } })() }; };
const openQ = async (id) => (await req("GET", "/api/questions")).json.questions.filter((q) => q.taskId === id).length;

// 1. 未回答の質問があると AI は完了できない
// 名指しは質問するセッション自身にする(13回目から、名指し以外のセッションは質問できない)
const q = (await req("POST", "/api/tasks", { title: "R4 質問付き", status: "doing", assigneeType: "ai", assigneeId: AI }, AI)).json.task;
await call("ask_human", { purpose: "画面の流れを試すため", task_id: q.id, question: "AとBどちら?", options: ["A", "B"] });
let c = await call("complete_task", { purpose: "画面の流れを試すため", id: q.id, report: "何の話か: テストの報告です。やった。あなたの分は、ありません" });
// 判断待ちのAIは完了できない(9回目から「着手・完了は Todo・作業中から」の判定で止まる)
check("done blocked with open question (MCP)", c.err && /未回答/.test(c.text), c.text.slice(0, 80));
let r = await req("PATCH", `/api/tasks/${q.id}`, { status: "done", report: "やった" }, AI);
check("done blocked with open question (REST)", r.status === 400, JSON.stringify(r.json));
check("no fake report comment written", !(await req("GET", `/api/tasks/${q.id}`)).json.activity.some((a) => a.action === "comment" && String(a.detail).includes("完了報告")));
// 2. AI が todo に戻すと取り下げ
c = await call("update_task", { id: q.id, status: "todo" });
check("AI withdraw: update_task ok", !c.err, c.text.slice(0, 80));
check("AI withdraw: question closed", (await openQ(q.id)) === 0);
const act = (await req("GET", `/api/tasks/${q.id}`)).json.activity;
check("AI withdraw: comment says AI withdrew", act.some((a) => a.action === "comment" && String(a.detail).includes("AIが状態を todo に戻し")));
c = await call("complete_task", { purpose: "画面の流れを試すため", id: q.id, report: "何の話か: テストの報告です。質問を取り下げて完了。あなたの分は、ありません" });
check("AI can complete after withdraw", !c.err, c.text.slice(0, 60));
// 3. 人間が完了にすると取り下げ(判断待ち以外から)
const q2 = (await req("POST", "/api/tasks", { title: "R4 人間が完了", status: "doing", assigneeType: "ai" }, AI)).json.task;
await call("ask_human", { purpose: "画面の流れを試すため", task_id: q2.id, question: "続ける?" });
await req("PATCH", `/api/tasks/${q2.id}`, { status: "done" });
check("human done withdraws question", (await openQ(q2.id)) === 0);

// 4. 引き継いだ差し戻しは取り消せない / 通常の承認は取り消せる
const rt = (await req("POST", "/api/tasks", { title: "R4 日課", status: "doing", assigneeType: "ai", recur: "day", acceptance: "OK", scheduledDate: today }, AI)).json.task;
await call("complete_task", { purpose: "画面の流れを試すため", id: rt.id, report: "何の話か: テストの報告です。確認した。あなたの分は、ありません" });
r = await req("POST", `/api/review/${rt.id}`, { action: "reject", reason: "ログ未確認" });
check("carried reject ok", r.status === 200, JSON.stringify(r.json).slice(0, 80));
r = await req("POST", `/api/review/${rt.id}`, { action: "undo" });
check("undo refused on carried reject", r.status === 400, JSON.stringify(r.json));
const one = (await req("POST", "/api/tasks", { title: "R4 単発", status: "doing", assigneeType: "ai" }, AI)).json.task;
await call("complete_task", { purpose: "画面の流れを試すため", id: one.id, report: "何の話か: テストの報告です。やった。あなたの分は、ありません" });
await req("POST", `/api/review/${one.id}`, { action: "approve" });
r = await req("POST", `/api/review/${one.id}`, { action: "undo" });
check("undo works on normal approve", r.status === 200 && r.json.task.reviewedAt === null, JSON.stringify(r.json).slice(0, 80));

// 5. 名指しの AI 委任が24h未着手なら共有プールへ
const named = (await req("POST", "/api/tasks", { title: "R4 名指し放置", status: "todo", assigneeType: "ai", assigneeId: "ghost" })).json.task;
const fresh = (await req("POST", "/api/tasks", { title: "R4 名指し新しい", status: "todo", assigneeType: "ai", assigneeId: "ghost" })).json.task;
const db = new Database(DBP);
db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(new Date(Date.now() - 30 * 3600_000).toISOString(), named.id);
db.close();
r = await req("GET", "/api/cron", null, AI);
check("cron ok", r.status === 200, JSON.stringify(r.json));
const n1 = (await req("GET", `/api/tasks/${named.id}`)).json;
check("stale named task released to pool", n1.task.assigneeId === null, n1.task.assigneeId);
check("release comment written", n1.activity.some((a) => String(a.detail).includes("共有プール")));
check("fresh named task kept", (await req("GET", `/api/tasks/${fresh.id}`)).json.task.assigneeId === "ghost");

// 6. start_session: inProgress / answered / takeover 表記
const ip = (await req("POST", "/api/tasks", { title: "R4 着手中", status: "todo", assigneeType: "ai" }, AI)).json.task;
await call("claim_task", { task_id: ip.id });
await call("update_task", { id: ip.id, status: "doing" });
const ans = (await req("POST", "/api/tasks", { title: "R4 回答待ち", status: "doing", assigneeType: "ai" }, AI)).json.task;
const asked = await call("ask_human", { purpose: "画面の流れを試すため", task_id: ans.id, question: "どっち?", options: ["X", "Y"] });
const qid = asked.json.question.id;
r = await req("POST", `/api/questions/${qid}/answer`, { answer: "X" });
check("answer ok", r.status === 200, JSON.stringify(r.json).slice(0, 80));
let ss = (await call("start_session", {})).json;
check("start_session: inProgress has own doing", ss.inProgress.some((t) => t.id === ip.id), JSON.stringify(ss.inProgress));
check("start_session: answered has answered task", ss.answered.some((a) => a.task.id === ans.id && a.answer.includes("X")), JSON.stringify(ss.answered).slice(0, 120));
check("start_session: guide mentions answered", ss.guide.includes("answered"));
await call("claim_task", { task_id: ans.id });
ss = (await call("start_session", {})).json;
check("answered cleared once AI touches task", !ss.answered.some((a) => a.task.id === ans.id));
const tools = (await mcp.listTools()).tools.map((t) => t.name);
// #114 で set_ai_digest を足して14本。#239 で get_attachments を足して21本。#382 でお返し帳の3本を足して26本。#401 でおすすめの2本を足して28本。#398 で聞き取りの2本を足して30本。#596 で定期の仕事の記録の2本を足して41本
// #736 で計画のメモを書く set_plan_note を足した(42)
// #1122 の B で、タスクのしおりの2本(set_resume_note・resume_note_candidates)を足して53本。
// #1202 その2 で、聞き取りからの引き継ぎの2本(voice_add_handoff・voice_handoff)を足して55本
// #1754 で、秘書の問いに答える answer_secretary を足して56本
// #1757 で、道筋を読む get_path と書く write_path を足して58本
// #1794 で、添えたファイルを読む get_files を足して61本
// #1923 で、枝の地図の4つ(mind_list・mind_read・mind_edit・mind_sync)を足して70本
check("70 tools", tools.length === 70 && ["mind_list", "mind_read", "mind_edit", "mind_sync"].every((t) => tools.includes(t)) && tools.includes("live_start") && tools.includes("live_do") && tools.includes("live_yes") && tools.includes("get_files") && tools.includes("mark_read") && tools.includes("answer_secretary") && tools.includes("get_path") && tools.includes("write_path") && tools.includes("voice_add_handoff") && tools.includes("voice_handoff") && tools.includes("set_resume_note") && tools.includes("resume_note_candidates") && ["item_list", "item_get", "item_add", "item_update", "item_link", "item_mark"].every((t) => tools.includes(t)) && tools.includes("alert_human") && tools.includes("glossary_search") && tools.includes("glossary_propose") && tools.includes("set_plan_note") && tools.includes("record_job_run") && tools.includes("list_job_runs") && tools.includes("bookmark_add") && tools.includes("lifelog_intake") && tools.includes("lifelog_week") && tools.includes("voice_pending") && tools.includes("voice_search") && tools.includes("get_attachments") && tools.includes("get_viewport_log") && tools.includes("get_usage_log") && tools.includes("okaeshi_list") && tools.includes("add_suggestions"), tools.join(","));
await mcp.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
