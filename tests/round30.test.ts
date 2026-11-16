/**
 * 30回目のレビューで直した高の指摘。
 * - 通知(#646): アプリを閉じる時に画面が送る記録を「画面で何かをした」に数えていた。
 *   見ないまま閉じた質問・報告の通知を「見た」として捨て、二度と送らなかった(達人)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { authenticateApi, issueSession, SELF_REPORT_PATHS, SESSION_COOKIE } from "../lib/auth";
import { humanSeenState, markHumanActed, markHumanSeen, resetHumanSeen } from "../lib/humanSeen";
import { ACTED_KINDS, appendPageLog, lastActedMs } from "../lib/pageLog";
import type { PushPayload } from "../lib/push";
import { flushDuePushes, notifyHuman, pendingPushes, pushCounts, setPushTransport } from "../lib/pushQueue";

const MIN = 60_000;
/**
 * 出来事の時刻。本物の今より10分前に置く。
 * 認証の口(authenticateApi)は本物の今で時刻を覚えるので、「出来事の後に届いた呼び出し」をそのまま再現できる
 */
const T = Math.floor(Date.now() / 1000) * 1000 - 10 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const ev = (o: Record<string, unknown>) => ({ at: iso(T - MIN), kind: "view", path: "/ai", device: "phone", app: true, sid: "abc123", ...o });

const sent: PushPayload[] = [];
const clear = () => {
  const db = getDb();
  db.run(sql`DELETE FROM push_pending`);
  db.run(sql`DELETE FROM push_log`);
  db.run(sql`DELETE FROM page_views`);
  db.run(sql`DELETE FROM meta WHERE key = 'push.lastBundleAt'`);
  resetHumanSeen();
  sent.length = 0;
  setPushTransport({ enabled: () => true, send: async (p) => (sent.push(p), 1) });
};
const text = (n: number, kind = "報告") => ({ title: `📦 事業AI の${kind}`, body: `#${n} 題名${n}`, url: `/ai?task=t${n}`, tag: `delivered-t${n}` });

/** ログインした人間の画面からの呼び出しを、本物の認証の口に通す */
function asHuman<R>(run: (call: (path: string, method?: string) => unknown) => R): R {
  process.env.APP_PASSWORD = "pw-r30";
  process.env.API_TOKEN = "token-r30";
  try {
    const cookie = `${SESSION_COOKIE}=${issueSession()}`;
    return run((path, method = "GET") =>
      authenticateApi(new NextRequest(`http://localhost${path}`, { method, headers: { origin: "http://localhost", cookie }, ...(method === "GET" ? {} : { body: "{}" }) }))
    );
  } finally {
    delete process.env.APP_PASSWORD;
    delete process.env.API_TOKEN;
  }
}

/** アプリを閉じる。画面は、閉じる時に「離れた」の記録(と、ためていた記録)を送る */
function closeApp(atMs: number, queued: Record<string, unknown>[] = []): void {
  asHuman((call) => assert.equal(call("/api/page-log", "POST"), "human"));
  appendPageLog([...queued, ev({ kind: "leave", at: iso(atMs), stayMs: 20_000 })], new Date(atMs));
}

test("画面が自分で送る記録の呼び出しは、読み直しにも操作にも数えない(ふつうの読み書きは数える)", () => {
  resetHumanSeen();
  assert.deepEqual([...SELF_REPORT_PATHS].sort(), ["/api/page-log", "/api/viewport-log"]);
  asHuman((call) => {
    for (const path of SELF_REPORT_PATHS) {
      assert.equal(call(path, "POST"), "human", `${path} は、人間の画面として通す`);
      assert.deepEqual(humanSeenState(), { pollMs: null, actMs: null }, `${path} では、時刻を覚えない`);
    }
    const before = Date.now();
    // 読み直し(GET)は読みに来た時刻だけ、書き込みは何かをした時刻も覚える
    assert.equal(call("/api/questions"), "human");
    assert.equal((humanSeenState().pollMs ?? 0) >= before, true);
    assert.equal(humanSeenState().actMs, null);
    assert.equal(call("/api/tasks", "POST"), "human");
    assert.equal((humanSeenState().actMs ?? 0) >= before, true);
    // 名前の似た別の口は、記録の口として扱わない
    resetHumanSeen();
    assert.equal(call("/api/page-log/extra", "POST"), "human");
    assert.equal((humanSeenState().actMs ?? 0) >= before, true);
  });
  resetHumanSeen();
});

test("画面の行き来の記録: 移動とタスクを開いた事だけを、記録の中の時刻で「何かをした」と覚える", () => {
  clear();
  const now = new Date(T);
  assert.deepEqual([...ACTED_KINDS], ["view", "modal"]);
  assert.equal(lastActedMs([]), null);
  assert.equal(lastActedMs([{ at: iso(T), kind: "leave" }]), null);
  assert.equal(lastActedMs([{ at: iso(T - 9000), kind: "view" }, { at: iso(T - 3000), kind: "modal" }, { at: iso(T), kind: "leave" }]), T - 3000);

  // 「離れた」だけの記録では、覚えない(離れた事は、見た事ではない)
  assert.equal(appendPageLog([ev({ kind: "leave", at: iso(T - 5000), stayMs: 1000 })], now), 1);
  assert.deepEqual(humanSeenState(), { pollMs: null, actMs: null });
  // 移動の記録は、届いた時刻(今)ではなく、記録の中の時刻で覚える。同じ束の「離れた」は数えない
  appendPageLog([ev({ at: iso(T - 40_000) }), ev({ kind: "leave", at: iso(T - 5000) })], now);
  assert.deepEqual(humanSeenState(), { pollMs: T - 40_000, actMs: T - 40_000 });
  // タスクを開いた事も数える。束の中の、いちばん新しい時刻を採る(並びの順ではない)
  appendPageLog([ev({ kind: "modal", path: "/tasks/:id", from: "/ai", at: iso(T - 20_000) }), ev({ at: iso(T - 30_000) })], now);
  assert.equal(humanSeenState().actMs, T - 20_000);
  // 古い記録が後から届いても、時刻を戻さない(電波の無い間にためた分)
  appendPageLog([ev({ at: iso(T - 60 * MIN) })], now);
  assert.deepEqual(humanSeenState(), { pollMs: T - 20_000, actMs: T - 20_000 });
  // 端末の時計が進んでいても、今より先にはしない
  appendPageLog([ev({ at: iso(T + 2 * MIN) })], now);
  assert.deepEqual(humanSeenState(), { pollMs: T, actMs: T });
  // 読みに来た時刻が先に進んでいる時は、何かをした時刻だけを覚える
  resetHumanSeen();
  markHumanSeen(T);
  markHumanActed(T - MIN, T);
  assert.deepEqual(humanSeenState(), { pollMs: T, actMs: T - MIN });
  resetHumanSeen();
});

test("通知(#646): 見ないままアプリを閉じた質問と報告は、捨てずに送る", async () => {
  clear();
  // 20秒前に画面を移り、5秒前に読み直した(画面を見ている最中)。そこへ、質問と報告が届く
  markHumanSeen(T - 20_000, true);
  markHumanSeen(T - 5000);
  assert.equal(await notifyHuman("question", text(1, "質問"), new Date(T)), "hold-active");
  assert.equal(await notifyHuman("report", text(2), new Date(T)), "hold-active");
  // 4秒後、次の読み直しが来る前に、アプリを閉じる
  closeApp(T + 4000);
  assert.deepEqual(humanSeenState(), { pollMs: T - 5000, actMs: T - 20_000 }, "閉じた事は、読み直しにも操作にも数えない");
  // 3分後に確かめる。見ていないので、どちらも送る
  assert.equal(await flushDuePushes(new Date(T + 3 * MIN - 1000)), 0, "3分たつ前は、持ったまま");
  assert.equal(pendingPushes().length, 2);
  assert.equal(await flushDuePushes(new Date(T + 3 * MIN)), 2);
  assert.deepEqual(sent, [text(1, "質問"), text(2)]);
  assert.equal(pushCounts(1, new Date(T + 4 * MIN)).seen, 0, "「見たので送らなかった」に数えない");
});

test("通知(#646): 閉じる時にまとめて届いた、出来事より前の移動の記録では「見た」にしない", async () => {
  clear();
  markHumanSeen(T - 20_000, true);
  markHumanSeen(T - 5000);
  assert.equal(await notifyHuman("question", text(3, "質問"), new Date(T)), "hold-active");
  // 出来事の3秒前に画面を移っていた。その記録は、閉じる時(出来事の4秒後)に「離れた」と一緒に届く
  closeApp(T + 4000, [ev({ at: iso(T - 3000), path: "/timeline", from: "/ai" })]);
  assert.equal(humanSeenState().actMs, T - 3000);
  assert.equal(await flushDuePushes(new Date(T + 3 * MIN)), 1);
  assert.deepEqual(sent, [text(3, "質問")]);
});

test("通知(#646): 出来事の後に画面を移った・タスクを開いた時は、今までどおり捨てる", async () => {
  for (const kind of ["view", "modal"]) {
    clear();
    markHumanSeen(T - 20_000, true);
    markHumanSeen(T - 5000);
    assert.equal(await notifyHuman("question", text(4, "質問"), new Date(T)), "hold-active");
    // 出来事の10秒後に画面で動き、その後に閉じた
    closeApp(T + 30_000, [ev({ kind, at: iso(T + 10_000), path: kind === "modal" ? "/tasks/:id" : "/", from: "/ai" })]);
    assert.equal(await flushDuePushes(new Date(T + 3 * MIN)), 0, kind);
    assert.deepEqual(pendingPushes(), [], kind);
    assert.deepEqual(sent, [], kind);
    assert.equal(pushCounts(1, new Date(T + 4 * MIN)).seen, 1, kind);
  }
});

test("通知(#646): サーバーの覚えが消えた後も、「離れた」の記録だけでは「見た」にしない", async () => {
  clear();
  markHumanSeen(T - 20_000, true);
  markHumanSeen(T - 5000);
  assert.equal(await notifyHuman("question", text(5, "質問"), new Date(T)), "hold-active");
  assert.equal(await notifyHuman("question", text(6, "質問"), new Date(T + 1000)), "hold-active");
  closeApp(T + 4000);
  // サーバーを作り直すと、覚えは消える。残るのは、画面の行き来の記録だけになる
  resetHumanSeen();
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM page_views WHERE kind = 'leave'`)!.n, 1);
  assert.equal(await flushDuePushes(new Date(T + 3 * MIN)), 1, "1件目は、3分たったので送る");
  // 2件目を確かめる前に、アプリを開き直した(移動の記録が残る)。こちらは「見た」として捨てる
  appendPageLog([ev({ at: iso(T + 3 * MIN + 500), path: "/ai" })], new Date(T + 3 * MIN + 500));
  resetHumanSeen();
  assert.equal(await flushDuePushes(new Date(T + 3 * MIN + 1000)), 0);
  assert.deepEqual(pendingPushes(), []);
  assert.deepEqual(sent, [text(5, "質問")]);
});
