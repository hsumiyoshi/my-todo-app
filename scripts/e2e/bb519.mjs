import { execFile } from "node:child_process";
// #519: 前提待ち(blockedBy)が、start_session の差し戻し・回答・返信待ちの欄に出る。
// 見張り(queue-check.mjs)は、前提待ちの差し戻しと委任を数えない。前提が終わると数える。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const AI = "claude-code:bb519";
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => {
  const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mcp = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { ...H(AI), Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const res = JSON.parse(line.slice(5)).result;
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const script = new URL("../queue-check.mjs", import.meta.url).pathname;
const queue = () =>
  new Promise((resolve) =>
    execFile("node", [script], { env: { PATH: process.env.PATH, TODO_URL: B, TODO_API_TOKEN: TOKEN, TODO_ACTOR: AI } }, (_err, stdout) => resolve(JSON.parse(stdout)))
  );
const task = async (title, extra = {}) => (await req("POST", "/api/tasks", { title, status: "todo", assigneeType: "ai", assigneeId: AI, ...extra })).json.task;

// 前提(人間のタスク)と、それを待つAIのタスク
const pre = await task("BB519 前提", { assigneeType: "human", assigneeId: "" });
const rej = await task("BB519 差し戻し");
await req("PATCH", `/api/tasks/${rej.id}`, { status: "doing" }, AI);
await req("PATCH", `/api/tasks/${rej.id}`, { status: "done", report: "やった" }, AI);
await req("POST", `/api/review/${rej.id}`, { action: "reject", reason: "前提が終わってからやり直して" });
const ans = await task("BB519 回答");
await req("PATCH", `/api/tasks/${ans.id}`, { status: "doing" }, AI);
const asked = await mcp("ask_human", { purpose: "画面の流れを試すため", task_id: ans.id, question: "どっち?", options: ["X", "Y"] });
await req("POST", `/api/questions/${asked.question.id}/answer`, { answer: "X" });
const del = await task("BB519 委任");
const nr = await task("BB519 返信待ち");
for (const t of [rej, ans, del, nr]) {
  const r = await mcp("set_dependencies", { task_id: t.id, depends_on: [String(pre.seq)] });
  check(`#${t.seq} waits for the prerequisite`, r.ok === true, JSON.stringify(r));
}
// 29回目: 1件足すつもりで新しい前提だけを渡すと、今の前提が黙って外れた。台帳は断り、replace_all の時だけ外す
const extra = await task("BB519 足す前提", { assigneeType: "human", assigneeId: "" });
const swap = await mcp("set_dependencies", { task_id: del.id, depends_on: [String(extra.seq)] });
check("set_dependencies refuses to drop a prerequisite silently", !!swap.error && swap.error.includes(`#${pre.seq}`), JSON.stringify(swap));
const both = await mcp("set_dependencies", { task_id: del.id, depends_on: [String(pre.seq), String(extra.seq)] });
check("set_dependencies adds when the current prerequisites are kept", both.ok === true && both.prerequisites?.length === 2, JSON.stringify(both));
const back = await mcp("set_dependencies", { task_id: del.id, depends_on: [String(pre.seq)], replace_all: true });
check("set_dependencies removes with replace_all", back.ok === true && back.removed?.length === 1 && back.removed[0].seq === extra.seq, JSON.stringify(back));

const ss = await mcp("start_session", {});
const r1 = ss.rejected.find((v) => v.task.id === rej.id);
check("start_session: the rejected item carries blockedBy", JSON.stringify(r1?.blockedBy) === JSON.stringify([pre.seq]), JSON.stringify(r1));
const a1 = ss.answered.find((v) => v.task.id === ans.id);
check("start_session: the answered item carries blockedBy and does not resume", JSON.stringify(a1?.blockedBy) === JSON.stringify([pre.seq]) && a1.resume === false, JSON.stringify(a1));
const d1 = ss.delegatedTodo.find((v) => v.id === del.id);
check("start_session: the delegated item carries blockedBy", JSON.stringify(d1?.blockedBy) === JSON.stringify([pre.seq]), JSON.stringify(d1));

// 返信待ち: 前提待ちは返信だけ。着手できると言わない
await req("POST", `/api/tasks/${nr.id}/comments`, { text: "BB519 進み具合は?" });
const n1 = (await mcp("start_session", {})).needsResponse.find((v) => v.task.id === nr.id);
check("start_session: a blocked comment is reply-only", n1 && n1.canStart === false && JSON.stringify(n1.blockedBy) === JSON.stringify([pre.seq]) && n1.hint.includes(`#${pre.seq}`), JSON.stringify(n1));
await req("POST", `/api/tasks/${nr.id}/comments`, { text: "前提待ちです" }, AI);

// 見張りは、前提待ちの差し戻しと委任を数えない
const item = (q, t) => q.items.find((i) => i.seq === t.seq);
const skip = (q, t) => q.skipped.find((i) => i.seq === t.seq);
const q0 = await queue();
check("queue-check skips the blocked rejection", !item(q0, rej) && skip(q0, rej)?.reason === "blocked", JSON.stringify(q0));
check("queue-check skips the blocked delegation", !item(q0, del) && skip(q0, del)?.reason === "blocked");

// 差し戻しの後に人間が書けば、前提待ちでも数える(返事が要る)
await req("POST", `/api/tasks/${rej.id}/comments`, { text: "BB519 前提の進みを見て" });
const q1 = await queue();
check("queue-check counts a blocked rejection when the human wrote", item(q1, rej)?.bucket === "rejected" && !!item(q1, rej)?.at, JSON.stringify(item(q1, rej)));
await req("POST", `/api/tasks/${rej.id}/comments`, { text: "受け取りました" }, AI);
check("queue-check skips it again after the AI replies", !item(await queue(), rej));

// 前提が終わると数える(組が変わり、見張りが起きる)
await req("PATCH", `/api/tasks/${pre.id}`, { status: "done" });
const q2 = await queue();
check("queue-check counts the rejection once the prerequisite is done", item(q2, rej)?.bucket === "rejected", JSON.stringify(q2.items));
check("queue-check counts the delegation once the prerequisite is done", item(q2, del)?.bucket === "delegatedTodo");
check("the sig changes", q2.sig !== q0.sig);
const ss2 = await mcp("start_session", {});
check("start_session drops blockedBy once the prerequisite is done", ss2.rejected.find((v) => v.task.id === rej.id)?.blockedBy === undefined);

console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
