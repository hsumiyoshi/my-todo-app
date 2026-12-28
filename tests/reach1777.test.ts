/**
 * 人間の担当のタスクに書いたコメントを、AI に届ける(#1777)。
 * 初めの値はアプリが決め(手順・最後の発言・前に届けたか)、人間は送る前に変えられる。題名は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { addComment, addNote, completeTask, createTask, getTask, updateTask, type Task } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { awaitsAi, commentReach, lastWord, writeHumanComment } from "../lib/reach";
import { stepsAskComment } from "../lib/reachRules";
import { POST } from "../app/api/tasks/[id]/comments/route";
import { GET } from "../app/api/tasks/[id]/route";

const BIZ = "claude-code:haruki";
const PRIV = "claude-code:private";
const START = ["このタスクのコメントに `始める` と書く(AI が案内を返す)", "案内の通りに動かす"];

beforeEach(() => {
  for (const t of ["urgent_alerts", "questions", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});

const mk = (extra: Record<string, unknown> = {}, by = `ai:${BIZ}`): Task => createTask({ title: "練習を始める", status: "todo", assigneeType: "human", steps: ["道具を出す"], ...extra }, by as `ai:${string}`);
const inbox = (ai: string, id: string) => sessionView(`ai:${ai}`).buckets.needsResponse.find((v) => v.id === id);
const on = (t: Task) => commentReach(getTask(t.id)!)?.on;

test("手順が「コメントに書く」と頼んでいるか: 書く・返す・貼る などを拾い、読むだけの手順は拾わない", () => {
  for (const s of [START[0], "結果をコメントに書く", "コメント欄に写真を貼る", "コメントで番号を返す", "このタスクのコメントへ、選んだ物を送る"]) assert.equal(stepsAskComment(["前の手順", s]), true, s);
  for (const s of ["AI のコメントを読む", "コメントを見て、道具を出す", "コメントに出ている店を開く。日記に書く", "紙に書く"]) assert.equal(stepsAskComment([s]), false, s);
  assert.equal(stepsAskComment([]), false);
});

test("終わりの印: 手順に「コメントに始めると書く」とあるタスクに「始める」と書くと、その AI の一覧に出る。担当と状態は変わらない", () => {
  const t = mk({ steps: START });
  assert.deepEqual(commentReach(t), { ai: BIZ, name: "事業AI", on: true });
  assert.deepEqual(writeHumanComment(t, "始める"), { sentTo: "事業AI" });
  const row = inbox(BIZ, t.id)!;
  assert.deepEqual([row.detail?.sentByHuman, row.detail?.canStart], [true, false]);
  assert.equal(inbox(PRIV, t.id), undefined, "ほかの AI には出ない");
  const now = getTask(t.id)!;
  assert.deepEqual([now.assigneeType, now.status], ["human", "todo"]);
  addComment(t.id, "1. 道具を出してください", `ai:${BIZ}`);
  assert.equal(inbox(BIZ, t.id), undefined, "AI が返したら消える");
});

test("初めの値: 最後の発言が AI の物なら届ける。覚え書きを書いた後は、届けない。前に届けていれば、続けて届ける", () => {
  const t = mk();
  assert.equal(on(t), false, "AI がまだ何も言っていない");
  addComment(t.id, "材料です", `ai:${PRIV}`);
  assert.deepEqual(commentReach(getTask(t.id)!), { ai: PRIV, name: "プライベートAI", on: true }, "最後に書いた AI に届ける");
  addNote(t.id, "予定日を動かしました", "human");
  assert.equal(on(t), true, "定型の記録は、発言に数えない");
  assert.deepEqual(writeHumanComment(getTask(t.id)!, "覚え書き", null), { sentTo: null });
  assert.equal(lastWord(t.id)!.to, null);
  assert.equal(inbox(PRIV, t.id), undefined, "覚え書きは、どの AI にも出ない");
  assert.equal(on(t), false);
  assert.deepEqual(writeHumanComment(getTask(t.id)!, "もう1つ"), { sentTo: null });
  assert.deepEqual(writeHumanComment(getTask(t.id)!, "これを頼む", PRIV), { sentTo: "プライベートAI" });
  assert.equal(on(t), true);
  assert.ok(inbox(PRIV, t.id));
});

test("届け先を出さない時: AI の担当・質問の答え待ち・報告の返事待ち・済んだ物・届ける AI がいない物", () => {
  assert.equal(commentReach(mk({ assigneeType: "ai", assigneeId: BIZ })), null);
  assert.equal(commentReach(createTask({ title: "棚を捨てる", status: "todo", assigneeType: "human", steps: START }, "human")), null);
  for (const status of ["done", "archived"]) {
    const t = mk({ steps: START });
    updateTask(t.id, { status }, "human");
    assert.equal(commentReach(getTask(t.id)!), null, status);
  }
  const asked = mk({ steps: START });
  askQuestion(asked.id, "どちらにしますか", ["A", "B"], `ai:${BIZ}`);
  assert.equal(commentReach(getTask(asked.id)!), null);
  const reported = mk({ steps: START });
  completeTask(reported.id, "調べました", `ai:${BIZ}`);
  assert.equal(commentReach(getTask(reported.id)!), null);
  for (const status of ["inbox", "backlog", "doing"]) {
    const t = mk({ steps: START, status });
    assert.equal(commentReach(getTask(t.id)!)?.on, true, status);
  }
});

test("急ぎの知らせの後は、前からの道で届くので、届け先を付けない", () => {
  const t = mk({ steps: START });
  getDb().run(sql`INSERT INTO urgent_alerts (task_id, actor, text, created_at) VALUES (${t.id}, ${`ai:${BIZ}`}, '急ぎ', ${new Date(Date.now() - 60_000).toISOString()})`);
  assert.equal(commentReach(t), null);
  assert.deepEqual(writeHumanComment(t, "見ました"), { sentTo: null });
  assert.ok(inbox(BIZ, t.id), "知らせた AI には、前から届く");
});

test("相手の名前: 子の会話の名前は親に直す。続けて書く時と、知らない名前の時は、前に届けた相手のまま", () => {
  const t = mk({ steps: START });
  addComment(t.id, "材料です", `ai:${BIZ}`);
  writeHumanComment(t, "頼む", `${PRIV}-child`);
  assert.equal(lastWord(t.id)!.to, PRIV);
  assert.deepEqual(commentReach(t), { ai: PRIV, name: "プライベートAI", on: true });
  writeHumanComment(t, "頼む", "nobody");
  assert.equal(lastWord(t.id)!.to, PRIV, "知らない名前");
});

test("AI の返事を待っているか: 人間が届けた後、AI が返すまで。覚え書きと、手順に無いコメントは待たない", () => {
  const t = mk({ steps: START });
  assert.equal(awaitsAi(t), null, "まだ何も書いていない");
  // 直す前に書いた物(届け先の印が無い)も、手順が頼んでいれば待っていると見る
  addComment(t.id, "始める", "human");
  assert.equal(awaitsAi(t)?.text, "始める");
  addComment(t.id, "案内です", `ai:${BIZ}`);
  assert.equal(awaitsAi(t), null);
  const memo = mk();
  addComment(memo.id, "買う物は3つ", "human");
  assert.equal(awaitsAi(memo), null);
  writeHumanComment(memo, "店を調べて", BIZ);
  assert.equal(awaitsAi(memo)?.text, "店を調べて");
  assert.equal(awaitsAi({ ...memo, assigneeType: "ai" }), null, "AI の担当は、前からの欄で見る");
});

// ---- 口(API) ----

const post = async (id: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await POST(new NextRequest(`http://localhost/api/tasks/${id}/comments`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: res.status, body: (await res.json()) as { sentTo?: string } };
};
const reachOf = async (id: string) => ((await (await GET(new NextRequest(`http://localhost/api/tasks/${id}`), { params: Promise.resolve({ id }) })).json()) as { reach?: unknown }).reach;

test("口: 画面で選んだ相手に届ける。null は届けない。渡さなければ、初めの値にする。知らせの名前を返す", async () => {
  const t = mk({ steps: START });
  assert.deepEqual(await reachOf(t.id), { ai: BIZ, name: "事業AI", on: true });
  assert.deepEqual(await post(t.id, { text: "覚え書き", to: null }), { status: 201, body: { ok: true } });
  assert.equal(inbox(BIZ, t.id), undefined);
  assert.equal((await post(t.id, { text: "始める" })).body.sentTo, "事業AI");
  assert.ok(inbox(BIZ, t.id));
  const plain = mk();
  assert.equal((await post(plain.id, { text: "頼む", to: BIZ })).body.sentTo, "事業AI");
  assert.equal((await post("no-such-task", { text: "x" })).status, 404);
  // 定型の記録(kind=note)には、届け先を付けない
  const noted = mk({ steps: START });
  assert.equal((await post(noted.id, { text: "このまま", kind: "note", to: BIZ })).body.sentTo, undefined);
  assert.equal(inbox(BIZ, noted.id), undefined);
});

test("口: 写真を添えた返信でも、届け先を選べる", async () => {
  const t = mk();
  const form = new FormData();
  form.append("text", "見てください");
  form.append("to", BIZ);
  const res = await POST(new NextRequest(`http://localhost/api/tasks/${t.id}/comments`, { method: "POST", body: form }), { params: Promise.resolve({ id: t.id }) });
  assert.deepEqual([res.status, ((await res.json()) as { sentTo?: string }).sentTo], [201, "事業AI"]);
  assert.equal(lastWord(t.id)!.to, BIZ);
});
