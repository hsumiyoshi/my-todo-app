import { execFile } from "node:child_process";
// #906 の B1: 見張り(queue-check.mjs)は start_session を peek で呼び、読んだ印を付けない。
// 印を付けると、人間のコメントが届いて1分で「読んだ」になり、読まずに書くのを断る守り(#879)が効かなくなっていた。
// 本物のサーバーで、見張りがのぞいた後も、読まずに書く AI のコメントを断る事を確かめる。scripts/e2e/run.sh から起動する
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const AI = "claude-code:pk906";
const H = (ai) => (ai ? { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" });
const req = async (m, p, b, ai) => {
  const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const mcpRaw = async (name, args) => {
  const text = await fetch(`${B}/api/mcp`, {
    method: "POST",
    headers: { ...H(AI), Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((r) => r.text());
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line.slice(5)).result;
};
const mcp = async (name, args) => {
  const res = await mcpRaw(name, args);
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const script = new URL("../queue-check.mjs", import.meta.url).pathname;
const queue = () =>
  new Promise((resolve) =>
    execFile("node", [script], { env: { PATH: process.env.PATH, TODO_URL: B, TODO_API_TOKEN: TOKEN, TODO_ACTOR: AI, RECENT_MIN: "1440" } }, (_err, stdout) => resolve(JSON.parse(stdout)))
  );

// AI の担当で作業中のタスクに、人間がコメントを書く
const t = (await req("POST", "/api/tasks", { title: "PK906 見張りののぞき", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, AI);
await mcp("add_comment", { id: t.id, text: "始めました" });
await new Promise((r) => setTimeout(r, 30));
await req("POST", `/api/tasks/${t.id}/comments`, { text: "PK906 色は青にして" });

// 1. 見張りは、人間のコメントに気づく
const q = await queue();
check("1 見張りは、作業中のタスクへの人間のコメントで起きる", q.status === "work" && q.items.some((i) => i.seq === t.seq), JSON.stringify(q).slice(0, 200));

// 2. 見張りがのぞいた後も、読まずに書くと断る(#879 の守りが効く)
const refused = await mcp("add_comment", { id: t.id, text: "別の件です" });
check("2 見張りがのぞいた後も、読まずに書くと断る", typeof refused.error === "string" && refused.error.includes("PK906 色は青にして"), JSON.stringify(refused).slice(0, 200));

// 3. peek の返事は小さい(guide と言葉の表を省く)。欄は同じ
const peek = await mcp("start_session", { peek: true });
const full = await mcp("start_session", {});
check("3 peek は guide を省く", peek.guide === undefined && typeof full.guide === "string" && full.guide.length > 1000);
check("3 peek と peek なしで、欄の中身は同じ", JSON.stringify(peek.inProgress) === JSON.stringify(full.inProgress) && JSON.stringify(peek.delegatedTodo) === JSON.stringify(full.delegatedTodo));

// 4. peek なしで呼ぶ(AI 本人が読む)と、読んだ事になり、書ける
const ok = await mcp("add_comment", { id: t.id, text: "青にします" });
check("4 peek なしで読んだ後は、書ける", ok.ok === true, JSON.stringify(ok).slice(0, 200));

// 5. 道具の説明に、peek と写し直しを書く(ほかの AI が見張りを写し直せるように)
const list = await fetch(`${B}/api/mcp`, {
  method: "POST",
  headers: { ...H(AI), Accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
}).then((r) => r.text());
const tools = JSON.parse(list.split("\n").find((l) => l.startsWith("data:")).slice(5)).result.tools;
const ss = tools.find((x) => x.name === "start_session");
check("5 start_session に peek の引数と、写し直しの説明がある", !!ss?.inputSchema?.properties?.peek && ss.description.includes("peek: true") && ss.description.includes("写し直す"));

console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
