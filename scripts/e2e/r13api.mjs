import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// 13回目: MCP の応答の形(返信待ちの印・next_ai_tasks・quick と他の欄)。scripts/e2e/run.sh から起動する。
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
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: __E2E.password }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => ai ? { Authorization: `Bearer ${__E2E.token}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const all = async () => (await req("GET", "/api/tasks?view=all")).json.tasks;
const today = new Date().toLocaleDateString("sv-SE");
const AI = "claude-code:r13";
const tr = new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${__E2E.token}`, "X-Actor-Id": AI } } });
const mcp = new Client({ name: "t", version: "1" });
await mcp.connect(tr);
const call = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); return { err: r.isError, text: r.content[0].text, json: (() => { try { return JSON.parse(r.content[0].text); } catch { return null; } })() }; };

// --- 返信待ちに canStart・awaitingReview・hint を載せる(sessionView の印を MCP の応答で落とさない)
const t = (await req("POST", "/api/tasks", { title: "R13 返信待ち", status: "todo", assigneeType: "ai" })).json.task;
const w = (await req("POST", "/api/tasks", { title: "R13 他者待ち", status: "waiting_ext", waitingFor: "見積", assigneeType: "ai" })).json.task;
await req("POST", `/api/tasks/${t.id}/comments`, { text: "急ぎで" });
await req("POST", `/api/tasks/${w.id}/comments`, { text: "見積が届いたら進めて" });
let s = (await call("start_session", {})).json;
const nt = s.needsResponse.find((n) => n.task.id === t.id);
const nw = s.needsResponse.find((n) => n.task.id === w.id);
check("needsResponse: Todo は canStart=true", nt?.canStart === true, JSON.stringify(nt));
check("needsResponse: 他者待ちは canStart=false と hint", nw?.canStart === false && typeof nw?.hint === "string", JSON.stringify(nw));

// --- next_ai_tasks は差し戻し・着手できる返信待ちも返す
const r = (await req("POST", "/api/tasks", { title: "R13 差し戻し", status: "todo", assigneeType: "ai" })).json.task;
await call("update_task", { id: r.id, status: "doing" });
await call("complete_task", { purpose: "画面の流れを試すため", id: r.id, report: "何の話か: テストの報告です。やった。あなたの分は、ありません" });
await req("POST", `/api/review/${r.id}`, { action: "reject", reason: "違う" });
const next = (await call("next_ai_tasks", {})).json.tasks.map((x) => x.id);
check("next_ai_tasks: 差し戻しを含む", next.includes(r.id));
check("next_ai_tasks: 着手できる返信待ちを含む", next.includes(t.id));
check("next_ai_tasks: 着手できない返信待ちは含まない", !next.includes(w.id));

// --- quick と一緒に渡した欄も生かす(assigneeId: "" で共有プール、説明も残す)
const q = (await call("create_task", { quick: "R13 共有プールへ @ai", assigneeId: "", description: "手順はこちら" })).json.task;
check("quick: assigneeId の空文字で共有プール", q.assigneeId === null, String(q.assigneeId));
check("quick: 説明も残る", q.description === "手順はこちら");

await mcp.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
