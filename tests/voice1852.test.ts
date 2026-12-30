/**
 * #1852: 画面で答えづらい質問と報告に「声で話す」の印を付け、声の会話でまとめて話す。題名は作り物
 * - 返事待ちのまま残る。更新にも数えない。付け外しは人間だけ(画面か、声の live_do)
 * - 答えるか、AI に何か書くと消える。話して決まらなければ残る。次の質問や報告には、前の印は付かない
 */
import "./setup";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as getRoute, PATCH as patchRoute } from "../app/api/tasks/[id]/route";
import { aiFeed } from "../lib/aiFeed";
import { chatView } from "../lib/chat/store";
import { getDb } from "../lib/db";
import { type LiveInput, liveDo, undoAct } from "../lib/live/acts";
import { liveStart, liveTask } from "../lib/live/list";
import { LIVE_ROWS, LIVE_RULES, talkKey } from "../lib/live/rules";
import { noteStart } from "../lib/live/talks";
import { answerQuestion, askQuestion, questionsForTask } from "../lib/questions";
import { addComment, addMemo, completeTask, createTask, getTask, getTaskActivity, reviewTask, type Task, updateTask, ValidationError } from "../lib/tasks";
import { setVoiceMark, voiceKind, voiceMarked } from "../lib/voiceMark";
import { yourTurnCounts } from "../lib/waitOn";

const AI = "ai:claude-code:haruki" as const;
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const theirs = (title: string) => createTask({ title, status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
const now = (t: Task) => getTask(t.id)!;
const REPORT = "**何の話か**: 棚の色を比べた件です。\n\n白は明るく、黒は汚れが目立ちません。\n\n**あなたの分**: 色を選ぶ";
const reported = (title = "棚の色を比べる") => {
  const t = theirs(title);
  completeTask(t.id, REPORT, AI, { purpose: "棚を買うため" });
  return now(t);
};
const asked = (title = "板の枚数を決める", text = "**何の話か**: 棚の板の件です。\n\n板は何枚にしますか。3枚だと重くなります。") => {
  const t = theirs(title);
  askQuestion(t.id, text, ["2枚", "3枚"], AI, { purpose: "棚を買うため" });
  return now(t);
};
const say = (over: Partial<LiveInput>) => liveDo({ talk: talkKey(new Date()), what: "voice_on", said: "後で声で話す", ...over }, "ai:VoiceTalk");
const acts = () => (chatView().conversation?.items ?? []).flatMap((i) => (i.kind === "talk" ? i.acts : []));
const on = (t: Task) => voiceKind(now(t));

beforeEach(() => {
  for (const t of ["live_acts", "live_talks", "chat_proposals", "chat_messages", "chat_conversations", "questions", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  getDb().run(sql`DELETE FROM meta WHERE key = 'live.last_start'`);
});

test("報告にも質問にも付く。返事待ちのまま残り、更新にも履歴にも数えない", async () => {
  const r = reported();
  const q = asked();
  const before = [now(r), now(q)].map((t) => [t.status, t.reportedAt, t.updatedAt, t.updatedBy, t.movedAt, getTaskActivity(t.id).length]);
  const turn = yourTurnCounts();
  await wait();
  for (const t of [r, q]) assert.ok(setVoiceMark(t.id, true, "human")!.voiceAt);
  assert.deepEqual([on(r), on(q)], ["report", "question"]);
  assert.deepEqual([now(r), now(q)].map((t) => [t.status, t.reportedAt, t.updatedAt, t.updatedBy, t.movedAt, getTaskActivity(t.id).length]), before);
  assert.deepEqual(yourTurnCounts(), turn, "あなたの番の数は変わらない");
  assert.equal(questionsForTask(q.id)[0].answeredAt, null);
  // 付け直しても、付けた順は動かない
  const at = now(r).voiceAt;
  await wait();
  assert.equal(setVoiceMark(r.id, true, "human")!.voiceAt, at);
  assert.deepEqual(voiceMarked().map((v) => [v.task.id, v.kind]), [[r.id, "report"], [q.id, "question"]]);
  assert.equal(setVoiceMark(r.id, false, "human")!.voiceAt, null);
  assert.deepEqual([on(r), voiceMarked().length], [null, 1]);
  assert.equal(setVoiceMark("no-such-id", true, "human"), null);
});

test("返事を待つ物が無いタスクには付かない。外すのはできる。AI は付け外しできない", () => {
  const t = theirs("棚を探す");
  assert.throws(() => setVoiceMark(t.id, true, "human"), /質問か報告にだけ/);
  assert.equal(setVoiceMark(t.id, false, "human")!.voiceAt, null);
  assert.throws(() => setVoiceMark(reported().id, true, AI), ValidationError);
  const r = reported("棚の幅を測る");
  setVoiceMark(r.id, true, "human");
  assert.throws(() => setVoiceMark(r.id, false, AI), ValidationError);
  assert.equal(on(r), "report");
});

test("答えると、外さなくても消える。完了を戻すと、また出る", async () => {
  const r = reported();
  const q = asked();
  for (const t of [r, q]) setVoiceMark(t.id, true, "human");
  await wait();
  answerQuestion(questionsForTask(q.id)[0].id, "2枚", "human");
  reviewTask(r.id, "approve", undefined, "human");
  assert.deepEqual([on(r), on(q), voiceMarked().length], [null, null, 0]);
  reviewTask(r.id, "undo", undefined, "human");
  assert.equal(on(r), "report");
});

test("AI に何か書くと消える。声の会話の AI が人間の頼みとして書いた物も同じ。自分用のメモと、AI の書き込みでは消えない", async () => {
  const r = reported();
  setVoiceMark(r.id, true, "human");
  await wait();
  addMemo(r.id, "灰色もよさそう");
  addComment(r.id, "寸法を足しました", AI);
  assert.equal(on(r), "report");
  addComment(r.id, "灰色も見たい", "human");
  assert.equal(on(r), null);
  // もう一度付けられる
  await wait();
  setVoiceMark(r.id, true, "human");
  assert.equal(on(r), "report");
  await wait();
  noteStart("ai:ClaudeTalk");
  addComment(r.id, "灰色の値段も知りたい、との事", "ai:ClaudeTalk");
  assert.equal(on(r), null);
});

test("前の印は、AI の次の質問と報告には付かない", async () => {
  const r = reported();
  setVoiceMark(r.id, true, "human");
  await wait();
  reviewTask(r.id, "reject", "灰色も比べて", "human");
  assert.equal(on(r), null);
  await wait();
  completeTask(r.id, REPORT, AI);
  assert.equal(on(r), null);
  const q = asked();
  setVoiceMark(q.id, true, "human");
  await wait();
  updateTask(q.id, { status: "todo" }, "human");
  await wait();
  askQuestion(q.id, "**何の話か**: 棚の件です。色は?", ["白"], AI);
  assert.equal(on(q), null);
  setVoiceMark(q.id, true, "human");
  assert.equal(on(q), "question");
  // AI が自分で取り下げて、聞き直した時も同じ(人間は何も書いていない)
  await wait();
  updateTask(q.id, { status: "todo" }, AI);
  assert.equal(on(q), null);
  await wait();
  askQuestion(q.id, "**何の話か**: 棚の件です。取っ手は?", ["丸"], AI);
  assert.equal(on(q), null);
});

test("済んだタスクに答えの無い質問が残っていても、声で話す物に出さない", () => {
  const q = asked();
  setVoiceMark(q.id, true, "human");
  getDb().run(sql`UPDATE tasks SET status = 'done' WHERE id = ${q.id}`);
  assert.deepEqual([on(q), voiceMarked().length], [null, 0]);
  assert.throws(() => setVoiceMark(q.id, true, "human"), /質問か報告にだけ/);
});

test("声の会話: 始まりの一覧に、付けた順で件数・題名・種類が出る。1件を読むと、話すための全文も返る", async () => {
  assert.deepEqual(liveStart().voice, { count: 0, rows: [] });
  const r = reported("【棚の計画】棚の色を比べる");
  const q = asked();
  for (const t of [q, r]) {
    setVoiceMark(t.id, true, "human");
    await wait();
  }
  assert.deepEqual(liveStart().voice, {
    count: 2,
    rows: [
      { seq: q.seq, say: "板の枚数を決める", kind: "質問" },
      { seq: r.seq, say: "棚の色を比べる", kind: "報告" },
    ],
  });
  assert.ok(LIVE_RULES.some((l) => l.includes("「声で話す」の印")));
  const one = liveTask(r.seq!) as { voice?: boolean; full?: string; report: string | null };
  assert.equal(one.voice, true);
  assert.match(one.full!, /黒は汚れが目立ちません。.*色を選ぶ$/);
  assert.doesNotMatch(one.full!, /\*\*/);
  assert.match((liveTask(q.seq!) as { full?: string }).full!, /3枚だと重くなります/);
  setVoiceMark(r.id, false, "human");
  const plain = liveTask(r.seq!) as { voice?: boolean; full?: string; report: string | null };
  assert.deepEqual([plain.voice, plain.full, plain.report], [undefined, undefined, one.report]);
  for (let i = 0; i < LIVE_ROWS; i++) setVoiceMark(asked(`棚の質問 ${i}`).id, true, "human");
  assert.deepEqual([liveStart().voice.count, liveStart().voice.rows.length], [LIVE_ROWS + 1, LIVE_ROWS]);
});

test("声で付け外しできる。秘書の窓に残り、戻すと前の形に戻る。付かない物は断る", async () => {
  const r = reported();
  assert.match(say({ seq: r.seq! }), /「棚の色を比べる」に「声で話す」の印を付けました。秘書の窓の「戻す」/);
  assert.equal(on(r), "report");
  assert.equal(say({ seq: r.seq! }), "もうその形です。何も変えていません");
  assert.deepEqual(acts().map((a) => [a.said, a.canUndo]), [["後で声で話す", true]]);
  undoAct(acts()[0].id);
  assert.equal(on(r), null);
  setVoiceMark(r.id, true, "human");
  const at = now(r).voiceAt;
  assert.match(say({ what: "voice_off", seq: r.seq! }), /の「声で話す」の印を外しました/);
  assert.equal(on(r), null);
  undoAct(acts()[1].id);
  assert.equal(now(r).voiceAt, at, "付けた順も戻る");
  // 戻す前に、画面で変えていたら上書きしない
  say({ what: "voice_off", seq: r.seq! });
  setVoiceMark(r.id, true, "human");
  assert.throws(() => undoAct(acts()[2].id), /印が変わっています/);
  assert.throws(() => say({ seq: theirs("棚を探す").seq! }), /質問か報告にだけ/);
});

test("話して決まった事は、いつもの声の頼みと同じ形で残り、印は消える", async () => {
  const r = reported();
  setVoiceMark(r.id, true, "human");
  await wait();
  say({ what: "ask", seq: r.seq!, text: "灰色も比べて" });
  const last = JSON.parse(getTaskActivity(r.id).find((a) => a.action === "comment")!.detail!) as { text: string; pen?: string };
  assert.deepEqual([last.text, last.pen, on(r)], ["灰色も比べて", "voice", null]);
  undoAct(acts()[0].id);
  assert.equal(on(r), "report", "頼みを戻すと、印も戻る");
});

test("画面: 口と AI の画面の一覧が、印を返す。AI と、形の違う値は断る", async () => {
  const r = reported();
  const ctx = { params: Promise.resolve({ id: r.id }) };
  const req = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost/api/tasks/${r.id}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const read = async () => ((await (await getRoute(req("GET"), ctx)).json()) as { voice: boolean }).voice;
  const inFeed = () => aiFeed().flatMap((c) => c.threads).find((t) => t.task.id === r.id)?.voice;
  assert.deepEqual([await read(), inFeed()], [false, undefined]);
  assert.equal((await patchRoute(req("PATCH", { voice: true }), ctx)).status, 200);
  assert.deepEqual([await read(), inFeed()], [true, true]);
  assert.equal((await patchRoute(req("PATCH", { voice: "yes" }), ctx)).status, 400);
  process.env.API_TOKEN = "voice-1852";
  try {
    const ai = { authorization: "Bearer voice-1852", "x-actor-id": "claude-code:app-dev" };
    assert.equal((await patchRoute(req("PATCH", { voice: false }, ai), ctx)).status, 403);
    assert.equal(on(r), "report");
  } finally {
    delete process.env.API_TOKEN;
  }
  // ほかの欄と一緒に送っても、どちらも効く
  assert.equal((await patchRoute(req("PATCH", { voice: false, pinned: true }), ctx)).status, 200);
  assert.deepEqual([await read(), !!now(r).pinnedAt], [false, true]);
  // 返事を書いた後は、印の時刻が残っていても、出さない
  setVoiceMark(r.id, true, "human");
  await wait();
  addComment(r.id, "灰色も見たい", "human");
  assert.deepEqual([await read(), inFeed(), !!now(r).voiceAt], [false, undefined, true]);
});
