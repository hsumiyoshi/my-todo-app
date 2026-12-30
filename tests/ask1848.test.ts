/**
 * #1848: 声で話す相手の AI(Claude アプリ)が、人間の頼みとしてほかの AI のタスクに書いたコメントを、担当の AI に届ける。
 * 前は AI の書き込みなので、担当の AI のどの欄にも出なかった。会話の外で書いた物は、覚え書きとして見分ける。題名は作り物
 */
import "./setup";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as mcp } from "../app/api/mcp/route";
import { writerInfo } from "../components/types";
import { aiFeedColumn } from "../lib/aiFeed";
import { sessionView } from "../lib/aiView";
import { buildBriefing } from "../lib/briefing";
import { getDb } from "../lib/db";
import { talkKey } from "../lib/live/rules";
import { endTalk, inTalk, noteStart } from "../lib/live/talks";
import { fromHuman, penOf, TALK_PEN } from "../lib/pen";
import { setPushTransport } from "../lib/pushQueue";
import { askQuestion, questionsForTask } from "../lib/questions";
import { replyFrom, writeHumanComment } from "../lib/reach";
import { addComment, awaitingAiReply, besideNote, claimTask, completeTask, createTask, getTask, getTaskActivity, humanAwaitsReply, isReportPending, reviewTask, type Task, updateTask } from "../lib/tasks";

const APP = "ai:ClaudeTalk" as const;
const BIZ = "claude-code:haruki";
const AI = `ai:${BIZ}` as const;
const DEV = "ai:claude-code:app-dev" as const;
const WORDS = "運ぶ費用も比べてほしい";
const MARKED = `【声の会話の AI が、人間の頼みとして書いた】${WORDS}`;
const REPORT = "**何の話か**: 見積もりの件です。\n\n**あなたの分は、ありません**";

beforeEach(() => {
  for (const t of ["live_acts", "live_talks", "ai_reads", "chat_proposals", "chat_messages", "chat_conversations", "push_pending", "push_log", "questions", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  getDb().run(sql`DELETE FROM meta WHERE key = 'live.last_start'`);
});

const mk = (extra: Record<string, unknown> = {}): Task => createTask({ title: "見積もりを比べる", status: "todo", assigneeType: "ai", assigneeId: BIZ, ...extra }, "human");
/** 声の会話の間に書く */
const talk = () => noteStart(APP);
const quiet = () => getDb().run(sql`DELETE FROM meta WHERE key = 'live.last_start'`);
const now = (t: Task) => getTask(t.id)!;
const work = (t: Task) => {
  claimTask(t.id, AI);
  updateTask(t.id, { status: "doing" }, AI);
};
const reported = (extra = {}) => {
  const t = mk(extra);
  work(t);
  completeTask(t.id, REPORT, AI);
  return t;
};
const wait = (actor: `ai:${string}`, t: Task) => sessionView(actor).buckets.needsResponse.find((v) => v.id === t.id);
const last = (t: Task): Record<string, unknown> => {
  const c = getTaskActivity(t.id).find((a) => a.action === "comment")!;
  return { actor: c.actor, ...JSON.parse(c.detail!) };
};

test("報告が返事を待つ物: 会話の間に書いた頼みが、報告した AI の返信待ちに出る。返すと消える", () => {
  const t = reported();
  talk();
  addComment(t.id, WORDS, APP);
  assert.deepEqual(last(t), { actor: APP, text: WORDS, pen: TALK_PEN }, "書き手は AI のまま、印だけを付ける");
  const row = wait(AI, t)!;
  assert.deepEqual([row.detail?.comment, row.detail?.awaitingReview, row.detail?.canStart], [MARKED, true, false]);
  assert.equal(wait(DEV, t), undefined, "ほかの AI には出ない");
  assert.deepEqual(replyFrom(now(t)).map((w) => w.ai), [BIZ], "人間の画面にも、返事待ちと出る");
  assert.match(besideNote(t.id)!, /人間の頼みとして届きます/);
  assert.match(buildBriefing(t.id)!.markdown, /運ぶ費用も比べてほしい/);
  addComment(t.id, "比べました", AI);
  assert.deepEqual([wait(AI, t), replyFrom(now(t)).length, isReportPending(now(t))], [undefined, 0, true]);
});

test("始める前の物・作業中の物でも、担当の AI に届く", () => {
  const t = mk();
  talk();
  addComment(t.id, WORDS, APP);
  assert.deepEqual([wait(AI, t)?.detail?.comment, wait(AI, t)?.detail?.canStart], [MARKED, true]);

  const w = mk({ title: "棚の色" });
  work(w);
  addComment(w.id, WORDS, APP);
  assert.deepEqual(last(w), { actor: APP, text: WORDS, pen: TALK_PEN }, "作業中でも、申し送りにしない");
  const row = sessionView(AI).buckets.inProgress.find((v) => v.id === w.id)!;
  assert.equal(row.detail?.humanComment, MARKED);
  addComment(w.id, "入れます", AI);
  assert.equal(sessionView(AI).buckets.inProgress.find((v) => v.id === w.id)!.detail?.humanComment, undefined);
});

test("質問の答えを待つ物: 質問した AI に届き、質問は残る。人間が画面で書いた物は、今までどおり答えと一緒に読む", () => {
  const t = mk();
  work(t);
  askQuestion(t.id, "何社で比べますか", ["2社", "3社"], AI, { purpose: "棚を安く買うため" });
  writeHumanComment(now(t), "少し待って");
  assert.deepEqual([wait(AI, t), replyFrom(now(t))], [undefined, []]);
  talk();
  addComment(t.id, WORDS, APP);
  const row = wait(AI, t)!;
  assert.deepEqual([row.detail?.openQuestion, row.detail?.canStart, row.detail?.comment], [true, false, MARKED]);
  assert.deepEqual([wait(DEV, t), replyFrom(now(t)).map((w) => w.ai)], [undefined, [BIZ]]);
  addComment(t.id, "費用も入れます", AI);
  assert.deepEqual([wait(AI, t), questionsForTask(t.id)[0].answeredAt, now(t).status], [undefined, null, "waiting"]);
  // 人間の担当の物に AI が聞いた時も、聞いた AI に届く
  const mine = mk({ title: "棚を直す", assigneeType: "human", assigneeId: undefined });
  askQuestion(mine.id, "板は何枚ですか", ["2枚", "3枚"], AI, { purpose: "棚を注文するため" });
  addComment(mine.id, WORDS, APP);
  assert.deepEqual([last(mine).pen, wait(AI, mine)?.detail?.comment], [TALK_PEN, MARKED]);
});

test("会話の外で書いた物は、覚え書き。返信待ちに出ず、人間のコメントへの返事にも数えない", () => {
  const t = mk();
  writeHumanComment(now(t), "2社で比べて");
  addComment(t.id, "きのうの様子のメモ", APP);
  assert.deepEqual(last(t), { actor: APP, text: "きのうの様子のメモ", cross: true });
  assert.deepEqual([wait(AI, t)?.detail?.comment, replyFrom(now(t)).map((w) => w.ai)], ["2社で比べて", [BIZ]], "人間のコメントは、まだ返事待ち");
  assert.match(besideNote(t.id)!, /覚え書き.*live_do の ask/);
  addComment(t.id, "2社で比べます", AI);
  addComment(t.id, "けさの様子のメモ", APP);
  assert.equal(wait(AI, t), undefined);
  // 報告が返事を待つ物でも、人間が書いた事は、AI が返すまで残る
  const r = reported({ title: "棚の色" });
  writeHumanComment(now(r), "黒も見たい");
  addComment(r.id, "夕方の様子のメモ", APP);
  assert.deepEqual([[...awaitingAiReply([r.id])], humanAwaitsReply(r.id)], [[r.id], true]);
  addComment(r.id, "黒も比べます", AI);
  assert.deepEqual([...awaitingAiReply([r.id])], []);
  // 着手の前に人間が書いた事も、メモの後ろに隠れない
  const s = mk({ title: "棚の板" });
  writeHumanComment(now(s), "板は2枚で");
  addComment(s.id, "あしたの天気のメモ", APP);
  work(s);
  assert.match(JSON.stringify(completeTask(s.id, REPORT, AI)), /板は2枚で/);
  // 作業中の物へは、今までどおり申し送り
  work(t);
  addComment(t.id, "昼の様子のメモ", APP);
  assert.deepEqual([last(t).kind, last(t).relay], ["note", true]);
  assert.match(besideNote(t.id)!, /覚え書き/);
});

test("通知: 横から書いた物は、AI の返信として人間に知らせない。担当の AI が頼みに返した時は、知らせる", async () => {
  const sent: string[] = [];
  setPushTransport({ enabled: () => true, send: async (p) => (sent.push(p.body), 1) });
  try {
    const t = mk();
    writeHumanComment(now(t), "2社で比べて");
    addComment(t.id, "きのうの様子のメモ", APP);
    talk();
    addComment(t.id, WORDS, APP);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(sent, []);
    const u = mk({ title: "棚の色" });
    addComment(u.id, WORDS, APP);
    assert.equal(humanAwaitsReply(u.id), true);
    addComment(u.id, "比べます", AI);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([sent.length, /比べます/.test(sent[0] ?? "")], [1, true]);
  } finally {
    setPushTransport(null);
  }
});

test("会話の間か: live_start か、最後に要約か変えた物が届いてから60分まで。ほかの AI の会話は数えない", () => {
  assert.equal(inTalk(APP), false);
  const at = (min: number) => new Date(Date.now() + min * 60_000);
  noteStart(APP, at(-59));
  assert.deepEqual([inTalk(APP), inTalk("ai:ClaudeOther")], [true, false]);
  noteStart(APP, at(-61));
  assert.equal(inTalk(APP), false);
  endTalk({ talk: talkKey(at(-61)), about: "棚の話をした" }, APP);
  assert.equal(inTalk(APP), true, "始めてから60分を過ぎても、話が続いていれば会話の間");
  assert.equal(inTalk(APP, at(61)), false);
});

test("受け持ちの AI が書いた物・人間の担当の物・作業のセッションが書いた物は、ふつうのコメントのまま", () => {
  talk();
  noteStart(APP);
  const own = mk({ title: "日記の下書き", assigneeId: "ClaudeTalk" });
  addComment(own.id, "書きました", APP);
  assert.deepEqual(last(own), { actor: APP, text: "書きました" });
  const human = mk({ title: "棚を直す", assigneeType: "human", assigneeId: undefined });
  addComment(human.id, "調べた事のメモ", APP);
  assert.deepEqual([last(human), besideNote(human.id)], [{ actor: APP, text: "調べた事のメモ" }, null]);
  const t = mk();
  writeHumanComment(now(t), "2社で比べて");
  addComment(t.id, "横から失礼します", DEV);
  assert.deepEqual([last(t), besideNote(t.id)], [{ actor: DEV, text: "横から失礼します" }, null]);
  // 印は、人間の頼みを運ぶ AI の物にだけ効く
  assert.deepEqual([fromHuman("human", null), fromHuman(APP, { pen: TALK_PEN }), fromHuman(APP, {}), fromHuman("system", { pen: TALK_PEN })], [true, true, false, false]);
});

test("名指しの無い AI の物にも届く。完了した物には届かないと知らせる", () => {
  talk();
  const pool = mk({ assigneeId: undefined });
  addComment(pool.id, WORDS, APP);
  assert.equal(last(pool).pen, TALK_PEN);
  const t = reported({ title: "棚の色" });
  reviewTask(t.id, "approve", undefined, "human");
  addComment(t.id, WORDS, APP);
  assert.deepEqual(last(t), { actor: APP, text: WORDS });
  assert.match(besideNote(t.id)!, /完了したタスク.*live_do の ask/);
});

test("報告した時に、まだ返していない頼みがあれば知らせる。差し戻した時は、頼みも添える", () => {
  const t = mk();
  work(t);
  talk();
  addComment(t.id, WORDS, APP);
  const res = completeTask(t.id, REPORT, AI)!;
  assert.match(JSON.stringify(res), /運ぶ費用も比べてほしい/);
  reviewTask(t.id, "reject", "続けて", "human");
  assert.match(JSON.stringify(sessionView(AI).buckets.rejected.find((v) => v.id === t.id)), /運ぶ費用も比べてほしい/);
  // 覚え書きは、頼みに混ぜない
  const m = mk({ title: "棚の色" });
  addComment(m.id, "着手の前のメモ", APP);
  quiet();
  work(m);
  addComment(m.id, "途中のメモ", APP);
  assert.doesNotMatch(JSON.stringify(completeTask(m.id, REPORT, AI)), /途中のメモ/);
});

test("担当の AI は、頼みを読まずには書けない(人間のコメントと同じ)", () => {
  const t = mk();
  talk();
  addComment(t.id, WORDS, APP);
  assert.throws(() => addComment(t.id, "別の件です", AI, undefined, { requireRead: true }), /運ぶ費用も比べてほしい/);
  assert.ok(addComment(t.id, "読みました。比べます", AI, undefined, { requireRead: true }));
});

test("画面: AI の名前のまま、頼みの印が付く。AI の画面では、人間の側に並ぶ", () => {
  const t = reported();
  talk();
  addComment(t.id, WORDS, APP);
  const c = getTaskActivity(t.id).find((a) => a.action === "comment")!;
  assert.deepEqual([writerInfo(c).kind, writerInfo(c).mark, penOf(c.detail)], ["ai", "声の頼み", TALK_PEN]);
  const thread = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)!;
  const m = thread.messages.at(-1)!;
  assert.deepEqual([m.actor, m.text, m.penned], ["human", WORDS, TALK_PEN]);
});

test("MCP: add_comment の返事で、届いたか・覚え書きになったかが分かる", async () => {
  process.env.API_TOKEN = "ask-token";
  const post = async (id: string, text: string) => {
    const res = await mcp(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer ask-token", "x-actor-id": APP.slice(3) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_comment", arguments: { id, text } } }),
      })
    );
    return await res.text();
  };
  try {
    const t = reported();
    assert.match(await post(t.id, "きのうの様子のメモ"), /覚え書きとして残しました/);
    talk();
    assert.match(await post(t.id, WORDS), /人間の頼みとして届きます/);
    assert.ok(wait(AI, t));
  } finally {
    delete process.env.API_TOKEN;
  }
});
