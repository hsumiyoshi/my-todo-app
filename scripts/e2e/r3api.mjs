import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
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
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: __E2E.password }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => ai ? { Authorization: `Bearer ${__E2E.token}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const all = async () => (await req("GET", "/api/tasks?view=all")).json.tasks;
const today = new Date().toLocaleDateString("sv-SE");
const AI = "claude-code:r3";
const tr = new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${__E2E.token}`, "X-Actor-Id": AI } } });
const mcp = new Client({ name: "t", version: "1" });
await mcp.connect(tr);
const call = async (name, args) => { const r = await mcp.callTool({ name, arguments: args }); return { err: r.isError, text: r.content[0].text, json: (() => { try { return JSON.parse(r.content[0].text); } catch { return null; } })() }; };

// A1 + A2: 日課も自動承認しない(#268)。報告は作業中のまま待つので、差し戻しはこの回でやり直し、やり直しも報告として届く(#459)
const t1 = (await req("POST", "/api/tasks", { title: "R3 日次確認", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK", scheduledDate: today })).json.task;
await req("PATCH", `/api/tasks/${t1.id}`, { status: "doing" }, AI);
let c = await call("complete_task", { purpose: "画面の流れを試すため", id: t1.id, report: "何の話か: テストの報告です。確認した。あなたの分は、ありません" });
check("note: daily report message", c.text.includes("完了にする") && !c.text.includes("自動承認"), c.text.slice(0, 80));
const t2 = (await req("POST", "/api/tasks", { title: "R3 単発", status: "doing", assigneeType: "ai", acceptance: "OK" }, AI)).json.task;
c = await call("complete_task", { purpose: "画面の流れを試すため", id: t2.id, report: "何の話か: テストの報告です。やった。あなたの分は、ありません" });
check("note: one-off report message", c.text.includes("完了にする") && !c.text.includes("自動承認"));
// reject t1 → this occurrence goes back to Todo (the next one is made only when the report is approved)
check("report: daily stays doing with no next", (await all()).find((x) => x.id === t1.id).status === "doing" && !(await all()).some((x) => x.recurFrom === t1.id));
let r = await req("POST", `/api/review/${t1.id}`, { action: "reject", reason: "ログ未確認" });
let tasks = await all();
const next1 = tasks.find((x) => x.id === t1.id);
check("redo: this occurrence goes back to todo today", next1 && next1.status === "todo" && next1.scheduledDate === today, JSON.stringify(next1 && [next1.status, next1.scheduledDate]));
check("redo: only one open instance", tasks.filter((x) => x.title === "R3 日次確認" && x.status !== "done").length === 1);
// 7回目以降: AIの帰り道(差し戻し・未応答)は start_session だけが返す(/api/radar からは外した)
const ss1 = (await call("start_session")).json;
check("redo: rejected list shows the occurrence", ss1.rejected.some((x) => x.task.id === t1.id));
// re-complete after reject → not auto
await req("PATCH", `/api/tasks/${t1.id}`, { status: "doing" }, AI);
c = await call("complete_task", { purpose: "画面の流れを試すため", id: next1.id, decided: "なし", report: "何の話か: テストの報告です。ログ確認した。あなたの分は、ありません" });
const rv = (await req("GET", "/api/review")).json;
check("A1: redo after reject goes to manual review", rv.tasks.some((x) => x.id === next1.id) && !c.text.includes("自動承認"), c.text.slice(0, 60));
// A4 needsResponse
const hTask = (await req("POST", "/api/tasks", { title: "R3 人間タスク", status: "todo" })).json.task;
await req("POST", `/api/tasks/${hTask.id}/comments`, { text: "自分用メモ" });
const aTask = (await req("POST", "/api/tasks", { title: "R3 AIタスク", status: "todo", assigneeType: "ai" })).json.task;
await req("POST", `/api/tasks/${aTask.id}/comments`, { text: "これも見て" });
const aTask2 = (await req("POST", "/api/tasks", { title: "R3 AIタスク2", status: "todo", assigneeType: "ai" })).json.task;
// 6回目以降: 定型記録は種類(kind: "note")で見分ける。画面の定型ボタンと同じ送り方にする
await req("POST", `/api/tasks/${aTask2.id}/comments`, { text: "📅 週次レビューで締切を 10/10 に変更", kind: "note" });
const nr = (await call("start_session")).json.needsResponse.map((x) => x.task.id);
check("needsResponse: AI task human comment included", nr.includes(aTask.id));
check("needsResponse: human task excluded", !nr.includes(hTask.id));
check("needsResponse: 📅 note excluded", !nr.includes(aTask2.id));
// A6 due-only backlog not upcoming
const dueBl = (await req("POST", "/api/tasks", { title: "R3 締切だけBacklog", status: "backlog", dueDate: new Date(Date.now() + 2 * 86400000).toLocaleDateString("sv-SE") })).json.task;
const rem = (await req("GET", "/api/reminders")).json;
check("A6: due-only backlog not in upcoming", !rem.upcoming.some((x) => x.id === dueBl.id));
check("A6: due-only backlog in dueSoon", rem.dueSoon.some((x) => x.id === dueBl.id));
// A10 withdraw questions
const qt = (await req("POST", "/api/tasks", { title: "R3 質問タスク", status: "doing", assigneeType: "ai" }, AI)).json.task;
await req("POST", "/api/questions", { taskId: qt.id, text: "AかBか?", options: ["A", "B"] }, AI);
check("question opened", (await req("GET", "/api/questions")).json.questions.some((q) => q.taskId === qt.id));
await req("PATCH", `/api/tasks/${qt.id}`, { status: "todo" });
check("A10: manual move withdraws question", !(await req("GET", "/api/questions")).json.questions.some((q) => q.taskId === qt.id));
// C5 quick tokens removed
const q = (await req("POST", "/api/tasks", { quick: "記法テスト proj:foo status:todo" })).json.task;
// 人間が書いた物は Todo に入る(#1484)。status: は記法として読まず、題名に残す
check("C5: proj:/status: no longer parsed", q.title === "記法テスト proj:foo status:todo" && q.status === "todo" && q.project === null, JSON.stringify([q.title, q.status, q.project]));
// C4 bundles
const st = (await req("GET", "/api/radar")).json.stale;
check("C4: radar items have bundle", st.length === 0 || st.every((s) => ["ai", "me", "idle"].includes(s.bundle) && s.bundleLabel));
await mcp.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
