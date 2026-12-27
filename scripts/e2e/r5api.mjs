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
const get = async (id) => (await req("GET", `/api/tasks/${id}`)).json;
const AI = "claude-code:r5";
const mk = async (name) => {
  const c = new Client({ name, version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${__E2E.token}`, "X-Actor-Id": name } } }));
  return async (tool, args = {}) => { const r = await c.callTool({ name: tool, arguments: args }); let json = null; try { json = JSON.parse(r.content[0].text); } catch {} return { err: r.isError, text: r.content[0].text, json }; };
};
const call = await mk(AI);
const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString();
const db = new Database(DBP);

// A1: doing にしたら自動で claim、inProgress に出る
const t1 = (await req("POST", "/api/tasks", { title: "R5 claimなしdoing", status: "todo", assigneeType: "ai" }, AI)).json.task;
await call("update_task", { id: t1.id, status: "doing" });
let t = (await get(t1.id)).task;
check("A1: doing auto-claims", t.claimedBy === `ai:${AI}` && !!t.claimedAt, JSON.stringify([t.claimedBy]));
let ss = (await call("start_session")).json;
check("A1: shows in inProgress", ss.inProgress.some((x) => x.id === t1.id));

// A2: 占有が切れた doing は cron で Todo・共有プールへ
const t2 = (await req("POST", "/api/tasks", { title: "R5 落ちたセッション", status: "todo", assigneeType: "ai", assigneeId: "ghost" }, "claude-code:ghost")).json.task;
const ghost = await mk("claude-code:ghost");
await ghost("update_task", { id: t2.id, status: "doing" });
db.prepare("UPDATE tasks SET claimed_at = ?, updated_at = ? WHERE id = ?").run(ago(30), ago(30), t2.id);
await req("GET", "/api/cron", null, AI);
const d2 = await get(t2.id);
check("A2: expired doing → todo", d2.task.status === "todo" && d2.task.claimedBy === null && d2.task.assigneeId === null, JSON.stringify([d2.task.status, d2.task.claimedBy, d2.task.assigneeId]));
check("A2: 🔓 comment", d2.activity.some((a) => a.action === "comment" && String(a.detail).includes("24時間止まった")));
ss = (await call("start_session")).json;
check("A2: other session can pick it up", ss.delegatedTodo.some((x) => x.id === t2.id));

// A4: system の🔓が人間のコメントを埋めない
const t3 = (await req("POST", "/api/tasks", { title: "R5 名指し放置+指示", status: "todo", assigneeType: "ai", assigneeId: "ghost2" })).json.task;
await req("POST", `/api/tasks/${t3.id}/comments`, { text: "ついでにREADMEも直して" });
db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(ago(30), t3.id);
await req("GET", "/api/cron", null, AI);
check("A4: released", (await get(t3.id)).task.assigneeId === null);
ss = (await call("start_session")).json;
check("A4: human comment still in needsResponse", ss.needsResponse.some((n) => n.task.id === t3.id), JSON.stringify(ss.needsResponse.map((n) => n.task.seq)));

// A3: 週次の📝で停滞から外れる
const t4 = (await req("POST", "/api/tasks", { title: "R5 古いBacklog", status: "backlog" })).json.task;
db.prepare("UPDATE tasks SET updated_at = ?, created_at = ? WHERE id = ?").run(ago(24 * 20), ago(24 * 20), t4.id);
let radar = (await req("GET", "/api/radar")).json;
check("A3: old backlog is stale", radar.stale.some((s) => s.task.id === t4.id));
await req("POST", `/api/tasks/${t4.id}/comments`, { text: "📝 週次レビューで「このまま」と判断" });
radar = (await req("GET", "/api/radar")).json;
check("A3: 📝 note clears stale", !radar.stale.some((s) => s.task.id === t4.id));

// A7: 完了取り消しで質問ゼロの判断待ちを作らない
const t5 = (await req("POST", "/api/tasks", { title: "R5 取り消し", status: "doing", assigneeType: "ai" }, AI)).json.task;
await call("ask_human", { purpose: "画面の流れを試すため", task_id: t5.id, question: "続ける?", options: ["はい", "いいえ"] });
await req("PATCH", `/api/tasks/${t5.id}`, { status: "done" });
await req("PATCH", `/api/tasks/${t5.id}`, { revert: true });
check("A7: revert goes to todo, not waiting", (await get(t5.id)).task.status === "todo", (await get(t5.id)).task.status);

// A8: 人間が引き取った差し戻しはAIの rejected に出ない
const t6 = (await req("POST", "/api/tasks", { title: "R5 差し戻し引き取り", status: "doing", assigneeType: "ai" }, AI)).json.task;
await call("complete_task", { purpose: "画面の流れを試すため", id: t6.id, report: "何の話か: テストの報告です。やった。あなたの分は、ありません" });
await req("POST", `/api/review/${t6.id}`, { action: "reject", reason: "やり直し" });
ss = (await call("start_session")).json;
check("A8: rejected listed while AI", ss.rejected.some((r) => r.task.id === t6.id));
await req("PATCH", `/api/tasks/${t6.id}`, { assigneeType: "human" });
ss = (await call("start_session")).json;
check("A8: taken over by human → not listed", !ss.rejected.some((r) => r.task.id === t6.id));

// C4: start_session の要約・並び・停滞の絞り込み
const keys = Object.keys(ss.delegatedTodo[0] ?? {});
check("C4: delegatedTodo summarized", keys.length > 0 && keys.length <= 9 && !keys.includes("description"), keys.join(","));
const order = ss.delegatedTodo.map((x) => x.priority ?? 9);
check("C4: priority ordered", order.every((v, i) => i === 0 || order[i - 1] <= v), JSON.stringify(order));
check("C4: stale only AI bundle", ss.stale.every((s) => ["claim_expired", "ai_unstarted"].includes(s.kind)), JSON.stringify(ss.stale.map((s) => s.kind)));
check("C4: humanStaleCount present", typeof ss.humanStaleCount === "number");
check("C4: guide mentions auto-claim", ss.guide.includes("自動で作業占有"));
const ask = await call("ask_human", { purpose: "画面の流れを試すため", task_id: t1.id, question: "確認?" });
check("ask_human note", ask.json?.note?.includes("回答が付くまで"));
db.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(0);
