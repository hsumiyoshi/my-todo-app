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
const DB = __E2E.db;
let fail = 0;
const check = (n, ok, info = "") => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", n, info); };
const login = await fetch(B + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: __E2E.password }) });
const COOKIE = login.headers.get("set-cookie").split(";")[0];
const H = (ai) => ai ? { Authorization: `Bearer ${__E2E.token}`, "content-type": "application/json", "X-Actor-Id": ai } : { Cookie: COOKIE, "content-type": "application/json" };
const req = async (m, p, b, ai) => { const r = await fetch(B + p, { method: m, headers: H(ai), body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };
const all = async () => (await req("GET", "/api/tasks?view=all")).json.tasks;
const fmt = (d) => d.toLocaleDateString("sv-SE");
const today = fmt(new Date());

// recur undo removes next, redo makes one
const r1 = (await req("POST", "/api/tasks", { title: "R 日課", status: "todo", recur: "day", scheduledDate: today })).json.task;
await req("PATCH", `/api/tasks/${r1.id}`, { status: "done" });
check("recur: next created", (await all()).filter((t) => t.recurFrom === r1.id).length === 1);
await req("PATCH", `/api/tasks/${r1.id}`, { revert: true });
check("recur: undo removes untouched next", (await all()).filter((t) => t.recurFrom === r1.id).length === 0);
await req("PATCH", `/api/tasks/${r1.id}`, { status: "done" });
const nx = (await all()).filter((t) => t.recurFrom === r1.id);
check("recur: redo creates exactly one", nx.length === 1);
// stop series from done original
await req("PATCH", `/api/tasks/${r1.id}`, { recur: "" });
const nx2 = (await all()).find((t) => t.id === nx[0].id);
check("recur: clearing on original stops next", nx2.recur === null, String(nx2.recur));

// 報告(#268): 日課も自動承認しない。人間が「完了にする」「続けて依頼する」「取り下げる」から選ぶ
const ai = "claude-code:r2";
const a1 = (await req("POST", "/api/tasks", { title: "AI 日次バックアップ確認", status: "todo", assigneeType: "ai", recur: "day", acceptance: "ログに成功が出ている", scheduledDate: today })).json.task;
await req("PATCH", `/api/tasks/${a1.id}`, { status: "doing" }, ai);
await req("PATCH", `/api/tasks/${a1.id}`, { status: "done", report: "成功を確認" }, ai);
const rv = (await req("GET", "/api/review")).json;
check("report: daily stays in report queue", rv.tasks.some((t) => t.id === a1.id));
check("report: daily not auto-approved", !rv.autoApproved.some((t) => t.id === a1.id));
const a2 = (await req("POST", "/api/tasks", { title: "AI 単発", status: "doing", assigneeType: "ai", acceptance: "x" }, ai)).json.task;
await req("PATCH", `/api/tasks/${a2.id}`, { status: "done", report: "done" }, ai);
check("report: one-off in report queue", (await req("GET", "/api/review")).json.tasks.some((t) => t.id === a2.id));
let r = await req("POST", `/api/review/${a1.id}`, { action: "reject", reason: "ログが古い" });
// AIの報告は作業中のまま待つので、日課の次の回はまだ無い。差し戻しはこの回でやり直す(#459)
check("report: reject daily redoes this occurrence", r.status === 200 && r.json.task.status === "todo" && !r.json.task.reportedAt, JSON.stringify(r.json).slice(0, 80));
r = await req("POST", `/api/review/${a2.id}`, { action: "approve" });
r = await req("POST", `/api/review/${a2.id}`, { action: "undo" });
check("review: undo approve returns to queue", r.status === 200 && (await req("GET", "/api/review")).json.tasks.some((t) => t.id === a2.id));
r = await req("POST", `/api/review/${a2.id}`, { action: "undo" });
check("review: undo without approve → 400", r.status === 400);
// 取り下げる: 完了にせず Archive へ。数秒の取り消しで報告に戻る
r = await req("POST", `/api/review/${a2.id}`, { action: "withdraw" });
check("report: withdraw archives", r.status === 200 && r.json.task.status === "archived", JSON.stringify(r.json).slice(0, 80));
check("report: withdrawn leaves queue", !(await req("GET", "/api/review")).json.tasks.some((t) => t.id === a2.id));
r = await req("POST", `/api/review/${a2.id}`, { action: "undo" });
check("report: undo withdraw returns to queue", r.status === 200 && r.json.task.status === "doing" && (await req("GET", "/api/review")).json.tasks.some((t) => t.id === a2.id));
r = await req("POST", `/api/review/${a2.id}`, { action: "withdraw" }, ai);
check("report: AI cannot withdraw", r.status === 400 || r.status === 403, String(r.status));
await req("POST", `/api/review/${a2.id}`, { action: "withdraw" });
const st = (await req("GET", "/api/stats")).json.kpis;
check("stats: no auto-approve, withdraw counted", st.reviewAuto30d === 0 && st.reviewApproved30d === 0 && st.reviewWithdrawn30d === 1, JSON.stringify([st.reviewAuto30d, st.reviewApproved30d, st.reviewWithdrawn30d]));

// dated quick → todo; today view excludes inbox
let q = (await req("POST", "/api/tasks", { quick: "日付付き sched:today" })).json.task;
check("quick: sched → todo", q.status === "todo");
q = (await req("POST", "/api/tasks", { quick: "締切付き due:tomorrow" })).json.task;
check("quick: due → todo", q.status === "todo");
q = (await req("POST", "/api/tasks", { quick: "日付なし" })).json.task;
// 人間が書いた物は、日付が無くても Todo(#1484)。AI が書いた物は前のまま Inbox
check("quick: plain (human) → todo", q.status === "todo");
q = (await req("POST", "/api/tasks", { quick: "日付なし AI" }, "claude-code:app-dev")).json.task;
check("quick: plain (AI) → inbox", q.status === "inbox");
const inboxToday = (await req("POST", "/api/tasks", { title: "Inboxだが今日", status: "inbox", scheduledDate: today })).json.task;
const tv = (await req("GET", "/api/tasks?view=today")).json.tasks;
check("today view excludes inbox", !tv.some((t) => t.id === inboxToday.id) && tv.some((t) => t.title === "日付付き"));

// human-side radar (backdate via DB)
const old = (await req("POST", "/api/tasks", { title: "古いInbox" })).json.task;
const todoOld = (await req("POST", "/api/tasks", { title: "放置Todo", status: "todo" })).json.task;
const rvOld = (await req("POST", "/api/tasks", { title: "検収放置", status: "doing", assigneeType: "ai" }, ai)).json.task;
await req("PATCH", `/api/tasks/${rvOld.id}`, { status: "done", report: "r" }, ai);
const db = new Database(DB);
const d10 = new Date(Date.now() - 10 * 86400000).toISOString();
const d20 = new Date(Date.now() - 20 * 86400000).toISOString();
const h72 = new Date(Date.now() - 72 * 3600000).toISOString();
db.prepare("UPDATE tasks SET created_at=?, updated_at=? WHERE id=?").run(d10, d10, old.id);
db.prepare("UPDATE tasks SET updated_at=? WHERE id=?").run(d20, todoOld.id);
// 報告待ちの放置は、報告の時刻から数える(#459)
db.prepare("UPDATE tasks SET reported_at=?, updated_at=? WHERE id=?").run(h72, h72, rvOld.id);
db.close();
const radar = (await req("GET", "/api/radar")).json.stale;
const kinds = radar.map((s) => s.kind);
check("radar: inbox_stale", radar.some((s) => s.kind === "inbox_stale" && s.task.id === old.id));
check("radar: todo_stale", radar.some((s) => s.kind === "todo_stale" && s.task.id === todoOld.id));
check("radar: review_stale", radar.some((s) => s.kind === "review_stale" && s.task.id === rvOld.id));
check("radar: sorted by severity (review before inbox before todo)", kinds.indexOf("review_stale") < kinds.indexOf("inbox_stale") && kinds.indexOf("inbox_stale") < kinds.indexOf("todo_stale"), JSON.stringify(kinds));
console.log(fail ? `FAILED ${fail}` : "ALL PASS");
