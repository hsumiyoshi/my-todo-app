/**
 * 27回目 QA: 26回目以降に足した判定(#329 の守り・#333 の測り値・#335 の選択肢・#275・#279・#306・#338)の、
 * 変異テストで素通りした壊し方を塞ぐ。どれも今の判定では通り、壊すと失敗する
 */
import "./setup";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import { authenticateApi, isSessionValid, issueSession, loginFailed, loginSucceeded, loginWait, resetLoginStrikes } from "../lib/auth";
import { alertFor, hasLoggedInFrom, recordEvent, resetThinning, track } from "../lib/security";
import { issueToken, listTokens } from "../lib/tokens";
import { appendViewportLog, cleanEntry, readViewportLog } from "../lib/viewportLog";
import { subscriptionError } from "../lib/push";
import {
  addComment,
  ambiguousArchiveOption,
  claimTask,
  completeTask,
  createTask,
  humanAwaitsReply,
  reviewTask,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { aiFeedColumn } from "../lib/aiFeed";

const env = process.env as Record<string, string | undefined>;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const DEV = "claude-code:app-dev";
const BIZ = "claude-code:haruki";
const PRIV = "claude-code:private";

// ---------------------------------------------------------------- ログインのクッキーと試行(#329)

test("R27-Q1 発行時刻が5分より先のクッキーは通さない(先の日付で作ると90日を超えて使える)", () => {
  env.APP_PASSWORD = "pw-r27-q1";
  try {
    const now = Date.UTC(2026, 9, 25);
    assert.ok(isSessionValid(issueSession(now + 4 * 60_000)!, now), "時計のずれ(5分まで)は許す");
    assert.ok(!isSessionValid(issueSession(now + 10 * 86_400_000)!, now), "10日先に発行したことになっているクッキー");
  } finally {
    delete env.APP_PASSWORD;
  }
});

test("R27-Q2 最後の失敗から24時間空いたら、ログインの失敗を数え直す", () => {
  resetLoginStrikes();
  const t0 = Date.UTC(2026, 9, 25);
  for (let i = 0; i < 6; i++) loginFailed("198.18.0.2", t0);
  assert.ok(loginWait("198.18.0.2", t0) > 0);
  const nextDay = t0 + 25 * 3600_000;
  loginFailed("198.18.0.2", nextDay);
  assert.equal(loginWait("198.18.0.2", nextDay), 0, "翌日の1回目の打ち間違いで待たせない");
  resetLoginStrikes();
});

test("R27-Q3 待ち時間には上限がある(IP ごと15分・全体1分)", () => {
  resetLoginStrikes();
  const now = Date.UTC(2026, 9, 25);
  for (let i = 0; i < 40; i++) loginFailed("198.18.0.3", now);
  const own = loginWait("198.18.0.3", now);
  assert.ok(own > 0 && own <= 15 * 60_000, `IP ごとの待ち ${own}ms`);
  resetLoginStrikes();
  for (let i = 0; i < 60; i++) loginFailed(`198.18.1.${i}`, now);
  const all = loginWait("198.18.2.1", now);
  assert.ok(all > 0 && all <= 60_000, `全体の待ち ${all}ms`);
  resetLoginStrikes();
});

test("R27-Q4 持ち主がログインできたら、全体の待ちを解く", () => {
  resetLoginStrikes();
  const now = Date.UTC(2026, 9, 25);
  for (let i = 0; i < 30; i++) loginFailed(`198.18.3.${i}`, now);
  assert.ok(loginWait("198.18.4.1", now) > 0, "初めての場所は全体の待ちを受ける");
  loginSucceeded("198.18.5.5");
  assert.equal(loginWait("198.18.4.1", now), 0);
  resetLoginStrikes();
});

test("R27-Q5 覚える IP が多すぎて捨てる時も、全体の失敗の数は残す", () => {
  resetLoginStrikes();
  const now = Date.UTC(2026, 9, 25);
  // 全体の1行 + IP 10000 行を超えた所で、IP ごとの分だけを捨てる
  for (let i = 0; i <= 10_000; i++) loginFailed(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, now);
  assert.ok(loginWait("198.18.6.1", now) > 0, "IP を替え続けても、全体の待ちを逃れられない");
  resetLoginStrikes();
});

test("R27-Q6 環境の API_TOKEN が無くても、違う鍵の呼び出しはクッキーの認証に回さない", () => {
  const saved = { a: env.API_TOKEN, b: env.API_TOKEN_NEXT };
  delete env.API_TOKEN;
  delete env.API_TOKEN_NEXT;
  env.APP_PASSWORD = "pw-r27-q6";
  try {
    const cron = issueToken("毎時の cron(R27)", null, "cron");
    const cookie = issueSession()!;
    const req = (path: string, token: string) =>
      ({
        method: "GET",
        headers: new Headers({ authorization: `Bearer ${token}` }),
        cookies: { get: () => ({ value: cookie }) },
        nextUrl: { pathname: path },
      }) as never;
    assert.equal(authenticateApi(req("/api/tasks", "mt_wrong-r27")), null, "違う鍵");
    assert.equal(authenticateApi(req("/api/export", cron.token)), null, "用途の外の鍵");
  } finally {
    delete env.APP_PASSWORD;
    if (saved.a !== undefined) env.API_TOKEN = saved.a;
    if (saved.b !== undefined) env.API_TOKEN_NEXT = saved.b;
  }
});

test("R27-Q7 失敗しかしていない IP は「前にログインできた場所」に数えない", () => {
  resetLoginStrikes();
  getDb().run(sql`DELETE FROM security_events`);
  const ip = "198.18.7.7";
  recordEvent("login_fail", { headers: new Headers({ "fly-client-ip": ip }) });
  recordEvent("login_wait", { headers: new Headers({ "fly-client-ip": ip }) });
  assert.equal(hasLoggedInFrom(ip), false);
  const now = Date.now();
  for (let i = 0; i < 30; i++) loginFailed(`198.18.8.${i}`, now);
  assert.ok(loginWait(ip, now) > 0, "失敗を送った場所は、全体の待ちを受ける");
  resetLoginStrikes();
});

// ---------------------------------------------------------------- 守りの知らせ(#329)

test("R27-Q8 鍵の違う呼び出しの知らせは、直近10分の回数で決める", () => {
  getDb().run(sql`DELETE FROM security_events`);
  getDb().run(sql`DELETE FROM meta WHERE key LIKE 'alert.%'`);
  resetThinning();
  const t0 = Date.UTC(2026, 9, 25, 3);
  mock.timers.enable({ apis: ["Date"], now: t0 });
  try {
    const h = new Headers({ "fly-client-ip": "198.18.9.9" });
    for (let i = 0; i < 4; i++) track("token_fail", { headers: h, detail: "/api/export" });
    mock.timers.setTime(t0 + 30 * 60_000);
    track("token_fail", { headers: h, detail: "/api/export" });
    const alerted = getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = 'alert.token_fail'`);
    assert.equal(alerted, undefined, "30分前の4回と今の1回では、続いているとは知らせない");
  } finally {
    mock.timers.reset();
    resetThinning();
  }
});

test("R27-Q9 待たせている間の試行でも、失敗が続いていれば知らせる", () => {
  getDb().run(sql`DELETE FROM security_events`);
  getDb().run(sql`DELETE FROM meta WHERE key LIKE 'alert.%'`);
  const now = new Date(Date.UTC(2026, 9, 25, 5));
  const h = new Headers({ "fly-client-ip": "198.18.10.1" });
  for (let i = 0; i < 5; i++) recordEvent("login_fail", { headers: h }, now);
  const a = alertFor(recordEvent("login_wait", { headers: h }, now), now, {});
  assert.match(a?.title ?? "", /失敗が続いて/);
});

// ---------------------------------------------------------------- 用途ごとの鍵・通知の届け先(#329)

test("R27-Q10 鍵に結び付けるAIの名前は「ai:」を外して残す(ai:ai:… で名乗らない)", () => {
  const saved = env.API_TOKEN;
  env.API_TOKEN = "legacy-r27";
  try {
    const t = issueToken("事業AI(R27)", "ai:claude-code:r27z", "full");
    assert.equal(listTokens().find((x) => x.id === t.id)?.actor, "claude-code:r27z");
    const req = { method: "GET", headers: new Headers({ authorization: `Bearer ${t.token}` }), cookies: { get: () => undefined }, nextUrl: { pathname: "/api/tasks" } } as never;
    assert.equal(authenticateApi(req), "ai:claude-code:r27z");
  } finally {
    if (saved === undefined) delete env.API_TOKEN;
    else env.API_TOKEN = saved;
  }
});

test("R27-Q25 通知の届け先は、名前の末尾が知られた届け先の物だけ", () => {
  assert.equal(subscriptionError("https://wns2-par02p.notify.windows.com/w/?token=x", 0), null);
  assert.match(subscriptionError("https://wns2.notify.windows.com.evil.example/x", 0) ?? "", /届け先ではありません/);
});

// ---------------------------------------------------------------- 画面の測り値(#333)

test("R27-Q11 選んでいた欄の名前に、決まった形以外の文字(タスクの中身など)を残さない", () => {
  const now = new Date();
  assert.equal(cleanEntry({ at: now.toISOString(), why: "tick", el: "住民票を取る" }, now)?.el, undefined);
  assert.equal(cleanEntry({ at: now.toISOString(), why: "tick", el: "input:" + "t".repeat(40) }, now)?.el, undefined, "長すぎる");
  assert.equal(cleanEntry({ at: now.toISOString(), why: "tick", el: "textarea" }, now)?.el, "textarea");
});

test("R27-Q12 1回に41件以上届いた時は、新しい方の40件を残す", () => {
  const now = new Date();
  const at = (i: number) => new Date(now.getTime() - (100 - i) * 1000).toISOString();
  const before = readViewportLog().length;
  assert.equal(appendViewportLog(Array.from({ length: 45 }, (_, i) => ({ at: at(i), why: "tick", ih: 1000 + i })), now), 40);
  const kept = readViewportLog().slice(before).map((e) => e.ih);
  assert.equal(kept[0], 1005, "古い5件を捨てる");
  assert.equal(kept.at(-1), 1044, "一番新しい物は残す");
});

// ---------------------------------------------------------------- 片付けの選択肢(#335)

test("R27-Q13 括弧の番号を付けた「Archive する」も、質問の受付で断る", () => {
  for (const ng of ["(1) Archive する", "〔2〕アーカイブする", "[3] Archive する"]) assert.equal(ambiguousArchiveOption(ng), true, ng);
  assert.equal(ambiguousArchiveOption("(1) 続ける"), false);
});

// ---------------------------------------------------------------- AIの発言の知らせ(#278)

test("R27-Q14 選択肢を選んだだけの回答の後は、AIが続けて書いても人間へ知らせない", () => {
  const t = createTask({ title: "R27 選んだだけ", status: "todo", assigneeType: "ai", assigneeId: DEV }, "human");
  const q = askQuestion(t.id, "形式は?", ["CSV", "JSON"], `ai:${DEV}`);
  answerQuestion(q.id, "CSV", "human");
  addComment(t.id, "受け取りました。CSV で作ります", `ai:${DEV}`);
  assert.equal(humanAwaitsReply(t.id), false);
});

// ---------------------------------------------------------------- 申し送り・作業中の決まり(#275)

test("R27-Q15 前の占有の間に書かれた申し送りは、後から占有したAIの欄に出さない", () => {
  const t = createTask({ title: "R27 申し送りの区切り", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, `ai:${DEV}`);
  updateTask(t.id, { status: "doing" }, `ai:${DEV}`);
  addComment(t.id, "開発AIへの手がかり", `ai:${BIZ}`);
  updateTask(t.id, { status: "todo" }, `ai:${DEV}`);
  // 前の占有の記録を1時間前にする(同じミリ秒に並ばないように)
  getDb().update(activityLog).set({ createdAt: hoursAgo(1) }).where(eq(activityLog.taskId, t.id)).run();
  claimTask(t.id, `ai:${PRIV}`);
  updateTask(t.id, { status: "doing" }, `ai:${PRIV}`);
  const ip = sessionView(`ai:${PRIV}`).buckets.inProgress.find((v) => v.id === t.id)!;
  assert.ok(ip, "プライベートAIの着手中に出る");
  assert.equal(ip.detail?.otherAiComments, undefined, "開発AIあての古い申し送りを渡さない");
});

test("R27-Q16 作業中の先の予定日を、同じ日付のまま送り直しても作業中のまま", () => {
  const t = createTask({ title: "R27 先に始めた作業", status: "todo" }, "human");
  updateTask(t.id, { status: "doing", scheduledDate: day(5) }, "human");
  // 詳細の画面は、変えていない欄も一緒に送る
  assert.equal(updateTask(t.id, { title: "R27 先に始めた作業(題名だけ直す)", scheduledDate: day(5) }, "human")?.status, "doing");
});

// ---------------------------------------------------------------- 自分で続ける(#279・#306)

function reported(title: string) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: PRIV }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${PRIV}`);
  completeTask(t.id, "調べました。残り(あなたの分): 書類を取る", `ai:${PRIV}`);
  return t;
}

test("R27-Q19 引き取った後に作業中へ動かして Todo に戻した物は、取り消せない", () => {
  const t = reported("R27 引き取って動かした");
  reviewTask(t.id, "takeover", undefined, "human");
  updateTask(t.id, { status: "doing" }, "human");
  updateTask(t.id, { status: "todo" }, "human");
  assert.throws(() => reviewTask(t.id, "undo", undefined, "human"), ValidationError);
});

test("R27-Q21 占有の切れた人間担当は「自分で続ける」に置く(AIの番に残さない)", () => {
  const t = createTask({ title: "R27 手伝いの占有が切れた", status: "todo", assigneeType: "human" }, "human");
  addComment(t.id, "手伝って", "human");
  claimTask(t.id, `ai:${PRIV}`);
  addComment(t.id, "受け取りました", `ai:${PRIV}`);
  getDb().update(tasks).set({ claimedAt: hoursAgo(25) }).where(eq(tasks.id, t.id)).run();
  assert.equal(aiFeedColumn(PRIV, "プライベートAI").threads.find((x) => x.task.id === t.id)?.phase, "yours");
});

// ---------------------------------------------------------------- AI画面の数と印(#338・#275)

test("R27-Q22 続けて依頼した数を数える", () => {
  const t = reported("R27 続けて依頼した");
  reviewTask(t.id, "reject", "表にして", "human");
  const th = aiFeedColumn(PRIV, "プライベートAI").threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.counts.rejects, 1);
});

test("R27-Q24 占有の切れた物を「AIが作業中」(working)と出さない", () => {
  const t = createTask({ title: "R27 止まった作業", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  claimTask(t.id, `ai:${BIZ}`);
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  addComment(t.id, "進んでる?", "human");
  getDb().update(tasks).set({ claimedAt: hoursAgo(25) }).where(eq(tasks.id, t.id)).run();
  const th = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)!;
  assert.equal(th.working, false);
});
