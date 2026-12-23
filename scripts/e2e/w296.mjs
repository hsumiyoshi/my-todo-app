import { execFile } from "node:child_process";
// #296: 差し戻しの欄に出たままのタスクへ人間がコメントすると、queue-check の sig が変わる(1分見張りが起きる)。
// 本物の start_session(MCP)を通し、欄の項目に人間の最新の発言の時刻が載ることを確かめる。scripts/e2e/run.sh から起動する
const __E2E = {
  base: process.env.E2E_BASE ?? "http://127.0.0.1:4024",
  password: process.env.E2E_PASSWORD ?? "testpass",
  token: process.env.E2E_TOKEN ?? "testtoken",
};

const B = __E2E.base;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: __E2E.password }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => ai ? { Authorization: `Bearer ${__E2E.token}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };

const AI = "claude-code:w296";
const script = new URL("../queue-check.mjs", import.meta.url).pathname;
// queue-check.mjs を1回動かし、JSON を返す(対応が要る時は終了コード10)
const queue = () =>
  new Promise((resolve) =>
    execFile("node", [script], { env: { PATH: process.env.PATH, TODO_URL: B, TODO_API_TOKEN: __E2E.token, TODO_ACTOR: AI } }, (_err, stdout) =>
      resolve(JSON.parse(stdout))
    )
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const t = (await req("POST", "/api/tasks", { title: "W296 見積もりの見直し", status: "todo", assigneeType: "ai", assigneeId: AI })).json.task;
await req("PATCH", `/api/tasks/${t.id}`, { status: "doing" }, AI);
await req("PATCH", `/api/tasks/${t.id}`, { status: "done", report: "見積もりを出した" }, AI);
await req("POST", `/api/review/${t.id}`, { action: "reject", reason: "単価の根拠が無い" });
const item = (q) => q.items.find((i) => i.seq === t.seq);

const q0 = await queue();
check("reject: 差し戻しの欄に出る", item(q0)?.bucket === "rejected", JSON.stringify(item(q0)));

await sleep(20);
await req("POST", `/api/tasks/${t.id}/comments`, { text: "去年の単価表を使って" });
const q1 = await queue();
check("comment 1: 欄は変わらない", item(q1)?.bucket === "rejected");
check("comment 1: 人間の発言の時刻が載る(start_session が humanCommentAt を返す)", !!item(q1)?.at, JSON.stringify(item(q1)));
check("comment 1: sig が変わる(見張りが起きる)", q1.sig !== q0.sig, `${q0.sig} -> ${q1.sig}`);

await sleep(20);
await req("POST", `/api/tasks/${t.id}/comments`, { text: "税込みで出して" });
const q2 = await queue();
check("comment 2: 時刻が進む", item(q2)?.at > item(q1)?.at, `${item(q1)?.at} -> ${item(q2)?.at}`);
check("comment 2: sig が変わる", q2.sig !== q1.sig);

await req("POST", `/api/tasks/${t.id}/comments`, { text: "受け取りました" }, AI);
const q3 = await queue();
check("AI reply: 時刻が消える(見張りは時刻が消えただけでは起きない)", item(q3)?.bucket === "rejected" && !item(q3)?.at, JSON.stringify(item(q3)));

// #1665: 作業用の子(「受付の名前-札」)が自分あてに作って報告した物を、人間が差し戻す。受付の見張りが、その場で起きる
const CHILD = `${AI}-news`;
const c = (await req("POST", "/api/tasks", { title: "W296 子の日報", status: "todo", assigneeType: "ai", assigneeId: CHILD, project: "company" }, CHILD)).json.task;
await req("PATCH", `/api/tasks/${c.id}`, { status: "doing" }, CHILD);
await req("PATCH", `/api/tasks/${c.id}`, { status: "done", report: "表にまとめた" }, CHILD);
const childItem = (q) => q.items.find((i) => i.seq === c.seq);
const q4 = await queue();
check("child: 報告しただけでは、受付は起きない", !childItem(q4), JSON.stringify(childItem(q4)));
await req("POST", `/api/review/${c.id}`, { action: "reject", reason: "表がよく分からない" });
const q5 = await queue();
check("child: 差し戻しが、受付の欄にその場で出る", childItem(q5)?.bucket === "rejected" && q5.sig !== q4.sig, JSON.stringify(childItem(q5)));
await req("PATCH", `/api/tasks/${c.id}`, { status: "doing" }, AI);
const done = await req("PATCH", `/api/tasks/${c.id}`, { status: "done", report: "文で書き直した" }, AI);
const q6 = await queue();
check("child: 受付が引き取って報告すると、欄から消える", done.status === 200 && !childItem(q6), `${done.status} ${JSON.stringify(childItem(q6))}`);

console.log(fail ? `FAILED ${fail}` : "ALL PASS");
process.exit(fail ? 1 : 0);
