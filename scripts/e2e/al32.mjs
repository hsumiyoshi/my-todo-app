import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
// 32回目のレビューの高(タスク管理の達人)を、本物の MCP と画面で確かめる。scripts/e2e/run.sh から起動する
// 1. 人間の担当のタスクに急ぎの知らせ(#877)を出し、人間がコメントで返すと、知らせたAIに届く
//    (start_session の needsResponse・next_ai_tasks の replies・AI 画面の「AIの番」)。AIが返すと外れる
// 2. 名指しのタスクを作業用の子(#814 の C)が着手すると、子は ask_human で聞ける(前は断られ、24時間止まった)
const B = process.env.E2E_BASE ?? "http://127.0.0.1:4024";
const PASSWORD = process.env.E2E_PASSWORD ?? "testpass";
const TOKEN = process.env.E2E_TOKEN ?? "testtoken";
const SP = new URL("./out", import.meta.url).pathname;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = { Cookie: COOKIE, "content-type": "application/json" };
const req = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const AI = "claude-code:al32";
const call = async (actor, name, args = {}) => {
  const mcp = new Client({ name: "t", version: "1" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${B}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, "X-Actor-Id": actor } } }));
  const r = await mcp.callTool({ name, arguments: args });
  await mcp.close();
  const text = r.content?.[0]?.text ?? "";
  try { return { error: !!r.isError, json: JSON.parse(text), text }; } catch { return { error: !!r.isError, json: null, text }; }
};
const feedPhase = async (id) => {
  const cols = (await req("GET", "/api/ai-feed")).json?.columns ?? [];
  for (const c of cols) for (const t of c.threads ?? []) if (t.task.id === id) return t.phase;
  return null;
};

// AI 画面は、呼び名のあるAIの列を出す(本番の事業AI・私用AIと同じに、呼び名を付ける)
await req("PUT", "/api/ai-sessions", { id: AI, alias: "AL32" });

// ===== 1. 急ぎの知らせへの人間の返事 =====
const t = (await req("POST", "/api/tasks", { title: "AL32 今日が期限の書類", status: "todo", assigneeType: "human" })).json.task;
const alert = await call(AI, "alert_human", { task_id: t.id, text: "今日が期限の書類が1枚足りません\n代わりの書類を調べます" });
check("alert_human works on a human task", !alert.error && alert.json?.remaining >= 0, alert.text.slice(0, 200));
check("the result says the reply comes as a comment", /コメントで届く/.test(alert.json?.note ?? ""), alert.json?.note);
await new Promise((r) => setTimeout(r, 30));
await req("POST", `/api/tasks/${t.id}/comments`, { text: "代わりに何を出せばいいか調べて" });

const next = (await call(AI, "next_ai_tasks")).json;
const rep = (next.replies ?? []).find((x) => x.task.id === t.id);
check("next_ai_tasks: the alerting AI gets the reply", !!rep && rep.comment === "代わりに何を出せばいいか調べて" && /急ぎの知らせ/.test(rep.nextStep ?? ""), JSON.stringify(rep ?? null).slice(0, 300));
check("next_ai_tasks: the reply is not a task to start", !next.tasks.some((x) => x.id === t.id));
const other = (await call("claude-code:al32other", "next_ai_tasks")).json;
check("next_ai_tasks: another AI does not get it", ![...(other.replies ?? []), ...other.tasks.map((task) => ({ task }))].some((x) => x.task.id === t.id));
const peek = (await call(AI, "start_session", { peek: true })).json;
const nr = (peek.needsResponse ?? []).find((x) => x.task?.id === t.id);
check("start_session: it is in needsResponse with alertReply", !!nr && nr.alertReply === true && nr.canStart === false && /急ぎの知らせ/.test(nr.hint ?? ""), JSON.stringify(nr ?? null).slice(0, 300));

check("the AI screen puts it in the AI's turn", (await feedPhase(t.id)) === "ai", String(await feedPhase(t.id)));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.request.post(`${B}/api/login`, { data: { password: PASSWORD } });
const p = await ctx.newPage();
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(`${B}/ai`);
const th = p.locator(`#ai-thread-${t.id}`);
const shown = await th.waitFor({ timeout: 10_000 }).then(() => true).catch(() => false);
const section = shown
  ? await th.evaluate((el) => {
      for (let n = el.previousElementSibling; n; n = n.previousElementSibling) {
        if (n.classList.contains("ai-section")) return (n.textContent ?? "").replace(/\s*\d+.*$/, "").trim();
      }
      return null;
    })
  : null;
check("on screen, the thread sits under AIの番", section === "AIの番", String(section));
await p.screenshot({ path: `${SP}/al32-alert-reply.png` });

// AIが読み(印を付けて)返すと、外れる。担当は人間のまま
await call(AI, "start_session");
const replied = await call(AI, "add_comment", { id: t.id, text: "窓口に電話で延ばせるか聞くのが早いです" });
check("the AI can answer with add_comment", !replied.error, replied.text.slice(0, 200));
check("after the AI answers, replies is empty for it", !((await call(AI, "next_ai_tasks")).json.replies ?? []).some((x) => x.task.id === t.id));
check("after the AI answers, the AI screen is back to 自分で続ける", (await feedPhase(t.id)) === "yours", String(await feedPhase(t.id)));
check("the task stays the human's", (await req("GET", `/api/tasks/${t.id}`)).json?.task?.assigneeType === "human");

// ===== 2. 名指しのタスクを、作業用の子が聞く =====
const CHILD = `${AI}-w1`;
const n = (await req("POST", "/api/tasks", { title: "AL32 子が聞く", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await call(AI, "add_comment", { id: n.id, text: "始めました。作業用のセッションで進めます" });
const claimed = await call(CHILD, "claim_task", { task_id: n.id });
check("the child can claim the parent's named task", !claimed.error, claimed.text.slice(0, 200));
await call(CHILD, "update_task", { id: n.id, status: "doing" });
const asked = await call(CHILD, "ask_human", { purpose: "画面の流れを試すため", task_id: n.id, question: "A と B のどちらで出しますか", options: ["A", "B"] });
check("the child can ask_human on the named task", !asked.error, asked.text.slice(0, 200));
check("the AI screen shows the question in your turn", (await feedPhase(n.id)) === "ask", String(await feedPhase(n.id)));
const stranger = (await req("POST", "/api/tasks", { title: "AL32 他人は聞けない", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
const refused = await call("claude-code:al32w1", "ask_human", { purpose: "画面の流れを試すため", task_id: stranger.id, question: "聞きます" });
check("an AI whose name only looks alike is still refused", refused.error && /名指し/.test(refused.text), refused.text.slice(0, 200));

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
