/**
 * #596: 定期の仕事の記録(lib/jobRuns.ts・/api/job-runs・AI 画面の上の欄)。
 * メールの取り込みは、起票が0件の回に何も残さず、「11:47 動いた?」を人間が聞かないと分からなかった。
 * 併せて、名指しの無い委任の差し戻しに、前に報告したAIと持ち場(project)を添える
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { JOB_NAME_MAX, JOB_RUN_KEEP, JOB_RUN_LIST_MAX, JOB_SUMMARY_MAX, listJobRuns, recordJobRun } from "../lib/jobRuns";
import { GET as listRoute, POST as addRoute } from "../app/api/job-runs/route";
import { anyStopped, latestPerJob, runTime, type JobRun } from "../components/jobRunTime";
import { completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { sessionView } from "../lib/aiView";

const MAIL = "ai:claude-code:mail";
const clear = () => getDb().run(sql`DELETE FROM job_runs`);
const at = (iso: string) => new Date(iso);

test("1回の記録: 名前・1行の結果・時刻・送った主体を残す。ok は既定で true", () => {
  clear();
  const run = recordJobRun({ job: " メールの取り込み ", summary: "12通を見て、\n 0件を起票 " }, MAIL, at("2026-11-11T02:48:05.000Z"));
  assert.equal(run.job, "メールの取り込み");
  assert.equal(run.summary, "12通を見て、 0件を起票", "改行と続く空白は、空白1つに畳む");
  assert.equal(run.at, "2026-11-11T02:48:05.000Z", "時刻はデータベースが付ける");
  assert.equal(run.actor, MAIL);
  assert.equal(run.ok, true);
  const stopped = recordJobRun({ job: "メールの取り込み", summary: "Gmail の道具が無い", ok: false }, MAIL, at("2026-11-11T06:48:00.000Z"));
  assert.equal(stopped.ok, false);
  assert.deepEqual(
    listJobRuns().map((r) => [r.at, r.ok]),
    [
      ["2026-11-11T06:48:00.000Z", false],
      ["2026-11-11T02:48:05.000Z", true],
    ],
    "新しい順に読む"
  );
});

test("送る側の時刻は使わない(at を送っても、データベースの時刻になる)", () => {
  clear();
  const run = recordJobRun({ job: "j", summary: "s", at: "2020-01-01T00:00:00.000Z" }, MAIL, at("2026-11-11T03:00:00.000Z"));
  assert.equal(run.at, "2026-11-11T03:00:00.000Z");
});

test("断る物: 名前や結果が無い・長すぎる・ok が真偽でない", () => {
  clear();
  assert.throws(() => recordJobRun({ summary: "s" }, MAIL), /job\(仕事の名前\)が要ります/);
  assert.throws(() => recordJobRun({ job: "  ", summary: "s" }, MAIL), /job\(仕事の名前\)が要ります/);
  assert.throws(() => recordJobRun({ job: 3, summary: "s" }, MAIL), /job\(仕事の名前\)が要ります/);
  assert.throws(() => recordJobRun({ job: "j" }, MAIL), /summary\(1行の結果\)が要ります/);
  assert.throws(() => recordJobRun({ job: "j", summary: " \n " }, MAIL), /summary\(1行の結果\)が要ります/);
  assert.throws(() => recordJobRun({ job: "あ".repeat(JOB_NAME_MAX + 1), summary: "s" }, MAIL), new RegExp(`job は${JOB_NAME_MAX}文字まで`));
  assert.throws(() => recordJobRun({ job: "j", summary: "あ".repeat(JOB_SUMMARY_MAX + 1) }, MAIL), new RegExp(`summary は${JOB_SUMMARY_MAX}文字まで`));
  assert.throws(() => recordJobRun({ job: "j", summary: "s", ok: "false" }, MAIL), /ok は true か false/);
  assert.throws(() => recordJobRun(null, MAIL), /job\(仕事の名前\)が要ります/);
  assert.equal(recordJobRun({ job: "あ".repeat(JOB_NAME_MAX), summary: "あ".repeat(JOB_SUMMARY_MAX) }, MAIL).ok, true, "上限ちょうどは通る");
  assert.equal(listJobRuns().length, 1, "断った物は残らない");
});

test("読む: 件数を絞る。仕事の名前で絞る。上限を超える件数は上限に丸める", () => {
  clear();
  for (let i = 0; i < 5; i++) recordJobRun({ job: i % 2 ? "朝のまとめ" : "メールの取り込み", summary: `${i}件` }, MAIL, at(`2026-11-11T0${i}:00:00.000Z`));
  assert.deepEqual(listJobRuns(2).map((r) => r.summary), ["4件", "3件"]);
  assert.deepEqual(listJobRuns(20, "朝のまとめ").map((r) => r.summary), ["3件", "1件"]);
  assert.deepEqual(listJobRuns(20, "無い仕事"), []);
  assert.equal(listJobRuns(0).length, 5, "0 や読めない数は、既定の件数で読む");
  assert.equal(listJobRuns(Number.NaN).length, 5);
  assert.equal(listJobRuns(-3).length, 1, "負の数は1件に丸める");
  for (let i = 0; i < JOB_RUN_LIST_MAX + 5; i++) recordJobRun({ job: "多い仕事", summary: `${i}` }, MAIL);
  assert.equal(listJobRuns(JOB_RUN_LIST_MAX + 50).length, JOB_RUN_LIST_MAX);
});

test("古い記録は消す: 残すのは新しい方から JOB_RUN_KEEP 件", () => {
  clear();
  for (let i = 0; i < JOB_RUN_KEEP + 3; i++) recordJobRun({ job: "j", summary: `${i}` }, MAIL);
  const n = getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM job_runs`)!.n;
  assert.equal(n, JOB_RUN_KEEP);
  const oldest = getDb().get<{ summary: string }>(sql`SELECT summary FROM job_runs ORDER BY id LIMIT 1`)!.summary;
  assert.equal(oldest, "3", "古い方から3件が消える");
  assert.equal(listJobRuns(1)[0].summary, String(JOB_RUN_KEEP + 2));
});

test("受け口: AIの鍵で送り、人間の画面とAIの鍵で読む。名前の無い鍵では書けない", async () => {
  clear();
  const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  process.env.API_TOKEN = "jr-596-route";
  process.env.APP_PASSWORD = "pw-596";
  try {
    const ai = { authorization: "Bearer jr-596-route", "x-actor-id": "claude-code:mail" };
    const created = await addRoute(req("POST", "/api/job-runs", { job: "メールの取り込み", summary: "12通を見て、0件を起票" }, ai));
    assert.equal(created.status, 201);
    const run = ((await created.json()) as { run: JobRun }).run;
    assert.equal(run.actor, MAIL);
    assert.equal(run.ok, true);
    assert.ok(Math.abs(Date.parse(run.at) - Date.now()) < 60_000, "時刻は受けた時");

    assert.equal((await addRoute(req("POST", "/api/job-runs", { job: "j" }, ai))).status, 400);
    assert.equal((await addRoute(req("POST", "/api/job-runs", "{", ai))).status, 400, "読めない JSON");
    assert.equal((await addRoute(req("POST", "/api/job-runs", { job: "j", summary: "x".repeat(3000) }, ai))).status, 413);
    const anonymous = await addRoute(req("POST", "/api/job-runs", { job: "j", summary: "s" }, { authorization: "Bearer jr-596-route" }));
    assert.equal(anonymous.status, 400);
    assert.match(((await anonymous.json()) as { error: string }).error, /X-Actor-Id/);
    assert.equal((await addRoute(req("POST", "/api/job-runs", { job: "j", summary: "s" }, { authorization: "Bearer wrong" }))).status, 401);
    assert.equal((await addRoute(req("POST", "/api/job-runs", { job: "j", summary: "s" }))).status, 401, "鍵も画面のログインも無い");
    assert.equal((await listRoute(req("GET", "/api/job-runs"))).status, 401);

    recordJobRun({ job: "朝のまとめ", summary: "1日のまとめを書いた" }, "ai:claude-code:voice");
    const all = (await (await listRoute(req("GET", "/api/job-runs?limit=10", undefined, ai))).json()) as { runs: JobRun[] };
    assert.deepEqual(all.runs.map((r) => r.job), ["朝のまとめ", "メールの取り込み"]);
    const one = (await (await listRoute(req("GET", "/api/job-runs?job=%E6%9C%9D%E3%81%AE%E3%81%BE%E3%81%A8%E3%82%81", undefined, ai))).json()) as { runs: JobRun[] };
    assert.deepEqual(one.runs.map((r) => r.summary), ["1日のまとめを書いた"]);
    const bad = (await (await listRoute(req("GET", "/api/job-runs?limit=abc", undefined, ai))).json()) as { runs: JobRun[] };
    assert.equal(bad.runs.length, 2, "読めない件数は、既定の件数で読む");
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
  // 開発モード(パスワードなし)では、画面からの読みは人間として通る
  assert.equal((await listRoute(req("GET", "/api/job-runs"))).status, 200);
});

test("画面の時刻: 今日の回は時刻だけ、ほかの日の回は月日も出す", () => {
  const now = new Date(2026, 10, 11, 12, 0, 0);
  assert.equal(runTime(new Date(2026, 10, 11, 11, 47, 48).toISOString(), now), "11:47");
  assert.equal(runTime(new Date(2026, 10, 11, 7, 5, 0).toISOString(), now), "7:05");
  assert.equal(runTime(new Date(2026, 10, 10, 19, 47, 0).toISOString(), now), "11/10 19:47");
  assert.equal(runTime(new Date(2025, 10, 11, 11, 47, 0).toISOString(), now), "11/11 11:47", "去年の同じ月日は、今日ではない");
  assert.equal(runTime("読めない", now), "");
});

test("上の欄を赤くするのは、仕事ごとの最後の回が止まった時だけ", () => {
  const run = (id: number, job: string, ok: boolean): JobRun => ({ id, at: "2026-11-11T00:00:00.000Z", job, actor: MAIL, ok, summary: "s" });
  const runs = [run(5, "メール", true), run(4, "まとめ", true), run(3, "メール", false), run(2, "まとめ", false), run(1, "メール", true)];
  assert.deepEqual(latestPerJob(runs).map((r) => r.id), [5, 4]);
  assert.equal(anyStopped(runs), false, "前の回が止まっていても、最後の回が動けば赤くしない");
  assert.equal(anyStopped([run(6, "まとめ", false), ...runs]), true);
  assert.equal(anyStopped([]), false);
});

test("差し戻しに、前に報告したAIを添える(名指しの無い委任は、どのAIの欄にも出るため)", () => {
  const PRIVATE = "ai:claude-code:private";
  const DEV = "ai:claude-code:app-dev";
  const t = createTask({ title: "メール: 内見の予定を確保する", status: "todo", assigneeType: "ai", assigneeId: "", project: "private" }, MAIL);
  assert.equal(t.assigneeId, null, "空の文字を明示すると、名指しなし(共有プール)になる");
  updateTask(t.id, { status: "doing" }, PRIVATE);
  completeTask(t.id, "先に読んで整理した", PRIVATE);
  reviewTask(t.id, "reject", "再仮審査の結果を待つ", "human");
  for (const me of [PRIVATE, DEV]) {
    const hit = sessionView(me).buckets.rejected.find((v) => v.id === t.id);
    assert.ok(hit, `${me} の差し戻しの欄に出る`);
    assert.equal(hit.detail?.reportedBy, PRIVATE);
    assert.equal(hit.task.project, "private");
  }
});

// ── 見張り(scripts/queue-check.mjs)を、偽の MCP サーバーへ向けて動かす ──

const ROOT = path.resolve(__dirname, "..");
const ME = "claude-code:app-dev";

async function fakeServer(view: Record<string, unknown>) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const msg = JSON.parse(body);
      const result = msg.method === "initialize" ? {} : { content: [{ type: "text", text: JSON.stringify(view) }] };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

type Check = { status: string; items: { bucket: string; seq: number }[]; skipped: { bucket: string; seq: number; reason?: string }[] };
function check(url: string, project = "my-todo-app"): Promise<{ code: number; out: Check }> {
  return new Promise((resolve) => {
    execFile(
      "node",
      [path.join(ROOT, "scripts/queue-check.mjs")],
      { env: { NODE_ENV: "test", PATH: process.env.PATH, TODO_URL: url, TODO_API_TOKEN: "t", TODO_ACTOR: ME, TODO_PROJECT: project } },
      (err: { code?: unknown } | null, stdout: string) => resolve({ code: err ? Number(err.code) : 0, out: JSON.parse(stdout) })
    );
  });
}

test("見張りは、名指しの無い別のプロジェクトの続きでは起きない。自分が報告した物と、自分の持ち場の物では起きる", async () => {
  const task = (seq: number, extra: Record<string, unknown>) => ({ seq, title: `t${seq}`, assigneeType: "ai", assigneeId: null, project: null, ...extra });
  const s = await fakeServer({
    inProgress: [],
    rejected: [
      { task: task(623, { project: "private" }), reportedBy: "ai:claude-code:private" },
      { task: task(700, { project: "private" }), reportedBy: `ai:${ME}` },
      { task: task(701, { project: "my-todo-app" }), reportedBy: "ai:claude-code:private" },
      { task: task(702, { project: null }), reportedBy: "ai:claude-code:private" },
      { task: task(703, { project: "private", assigneeId: ME }) },
      { task: task(704, { project: "private", assigneeType: "human" }) },
      // project を返さない古いサーバーの形は、前と同じに数える
      { task: { seq: 705, title: "t705" } },
    ],
    answered: [{ task: task(710, { project: "private" }) }, { task: task(711, { project: "my-todo-app" }) }],
    needsResponse: [{ task: task(720, { project: "hobby" }) }, { task: task(721, { project: "my-todo-app" }) }],
    delegatedTodo: [],
  });
  try {
    const r = await check(s.url);
    assert.equal(r.code, 10);
    assert.deepEqual(r.out.items.map((i) => `${i.bucket}:${i.seq}`).sort(), [
      "answered:711",
      "needsResponse:721",
      "rejected:700",
      "rejected:701",
      "rejected:702",
      "rejected:703",
      "rejected:704",
      "rejected:705",
    ]);
    assert.deepEqual(
      r.out.skipped.map((i) => `${i.bucket}:${i.seq}:${i.reason}`).sort(),
      ["answered:710:other", "needsResponse:720:other", "rejected:623:other"]
    );
  } finally {
    await s.close();
  }
});

test("別のプロジェクトの続きしか無ければ、見張りは起きない", async () => {
  const s = await fakeServer({
    inProgress: [],
    rejected: [{ task: { seq: 623, title: "t", assigneeType: "ai", assigneeId: null, project: "private" }, reportedBy: "ai:claude-code:private" }],
    answered: [],
    needsResponse: [],
    delegatedTodo: [],
  });
  try {
    const r = await check(s.url);
    assert.equal(r.code, 0);
    assert.equal(r.out.status, "empty");
  } finally {
    await s.close();
  }
});

test("#821: 持ち場が2つ以上の AI は、TODO_PROJECT をカンマで区切る。どちらの持ち場の委任でも起きる", async () => {
  const task = (seq: number, project: string) => ({ seq, title: `t${seq}`, assigneeType: "ai", assigneeId: null, project });
  const s = await fakeServer({
    inProgress: [],
    rejected: [
      { task: task(830, "hobby"), reportedBy: "ai:claude-code:private" },
      { task: task(831, "company"), reportedBy: "ai:claude-code:haruki" },
    ],
    answered: [],
    needsResponse: [{ task: task(832, "private") }],
    delegatedTodo: [task(833, "private"), task(834, "hobby"), task(835, "my-todo-app")],
  });
  try {
    const r = await check(s.url, "private, hobby");
    assert.equal(r.code, 10);
    assert.deepEqual(r.out.items.map((i) => `${i.bucket}:${i.seq}`).sort(), [
      "delegatedTodo:833",
      "delegatedTodo:834",
      "needsResponse:832",
      "rejected:830",
    ]);
    assert.deepEqual(r.out.skipped.map((i) => `${i.bucket}:${i.seq}`).sort(), ["delegatedTodo:835", "rejected:831"]);
    const one = await check(s.url, "private");
    assert.deepEqual(one.out.items.map((i) => `${i.bucket}:${i.seq}`).sort(), ["delegatedTodo:833", "needsResponse:832"], "1つだけなら前と同じ");
  } finally {
    await s.close();
  }
});
