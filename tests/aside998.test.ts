/**
 * #998: AI の画面の「あとで」。待つしかないやり取りを1行にしまい、あなたの番の数から外す。
 * しまった後に AI か人間が書くか、次の朝(7時)になると、元の番に戻る
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, completeTask, createTask, updateTask, ValidationError } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { aiFeedColumn } from "../lib/aiFeed";
import { asideItems, asideUntil, clearAside, setAside } from "../lib/aside";
import { waitOn, yourTurnCounts } from "../lib/waitOn";
import { DELETE as asideDelete, POST as asidePost } from "../app/api/tasks/[id]/aside/route";

const ME = "claude-code:a998";
const AI = `ai:${ME}`;
/**
 * 「あとで」にしまう。しまう前のやり取りを2分前へずらし、しまった時刻を1分前にする
 * (しまった後の発言が、しまった時刻と同じミリ秒にならないように)
 */
function putAside(id: string) {
  const two = new Date(Date.now() - 120_000).toISOString();
  getDb().run(sql`UPDATE activity_log SET created_at = ${two} WHERE task_id = ${id} AND created_at > ${two}`);
  getDb().run(sql`UPDATE questions SET created_at = ${two} WHERE task_id = ${id} AND created_at > ${two}`);
  // 1分前が朝(7時)の前だと、しまった直後に戻ってしまう(7時ちょうどに流した時に落ちた)。またぐ時は1秒前にしまう
  let at = Date.now() - 60_000;
  if (new Date(asideUntil(new Date(at).toISOString())).getTime() <= Date.now() + 60_000) at = Date.now() - 1000;
  return setAside(id, "human", at)!;
}
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const threadOf = (id: string, now = Date.now()) => aiFeedColumn(ME, "あとでのAI", now).threads.find((t) => t.task.id === id);

/** AIが報告した、人間が選ぶ前の項目(あなたの番) */
function reported(title: string) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "メールの転送を設定した。届くかは、DNS が行き渡るまで待って確かめる", AI);
  return t;
}

test("次の朝: 7時より前にしまった物はその日の7時、7時以降は次の日の7時に戻る", () => {
  const at = (h: number, m: number) => new Date(2026, 11, 1, h, m).toISOString();
  assert.equal(asideUntil(at(6, 59)), new Date(2026, 11, 1, 7, 0).toISOString());
  assert.equal(asideUntil(at(7, 0)), new Date(2026, 11, 2, 7, 0).toISOString(), "7時ちょうどは次の日");
  assert.equal(asideUntil(at(15, 30)), new Date(2026, 11, 2, 7, 0).toISOString());
  assert.equal(asideUntil(at(23, 59)), new Date(2026, 11, 2, 7, 0).toISOString());
  assert.equal(asideUntil(new Date(2026, 11, 31, 22, 0).toISOString()), new Date(2027, 0, 1, 7, 0).toISOString(), "年をまたぐ");
});

test("報告を「あとで」にしまう: 元の番(報告)を残してしまい、あなたの番の数から外す", () => {
  const t = reported("A998 メールの転送を確かめる");
  assert.equal(threadOf(t.id)?.phase, "review");
  const before = yourTurnCounts();
  const res = putAside(t.id);
  assert.equal(res.task.id, t.id);
  const th = threadOf(t.id)!;
  assert.equal(th.phase, "aside");
  assert.equal(th.heldPhase, "review", "元の番を残す(開いた時に、報告の選択肢を出す)");
  assert.equal(th.asideUntil, res.until);
  const after = yourTurnCounts();
  assert.equal(after.review, before.review - 1);
  assert.equal(after.aside, before.aside + 1);
});

test("AI が書くと、元の番に戻る(書いた中身を見落とさない)", () => {
  const t = reported("A998 AIが書くと戻る");
  putAside(t.id);
  assert.equal(threadOf(t.id)?.phase, "aside");
  addComment(t.id, "テストのメールが届きました", AI);
  assert.equal(threadOf(t.id)?.phase, "review");
  assert.equal(asideItems([t.id]).size, 0);
});

test("人間が書いても戻る(返信したら、もう待っていない)", () => {
  const t = reported("A998 人間が書くと戻る");
  putAside(t.id);
  addComment(t.id, "まだ届かないので、もう少し待ってみます", "human");
  assert.notEqual(threadOf(t.id)?.phase, "aside");
});

test("しまった時刻ちょうどの書き込みでは戻らない(しまった後に書いた物だけで戻す)", () => {
  const t = reported("A998 同じ時刻");
  const { task } = putAside(t.id);
  const at = getDb().get<{ at: string }>(sql`SELECT at FROM ai_aside WHERE task_id = ${task.id}`)!.at;
  getDb().run(
    sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${t.id}, ${AI}, 'comment', '{"text":"同じ時刻"}', ${at})`
  );
  assert.equal(threadOf(t.id)?.phase, "aside");
});

test("system の書き込みでは戻らない", () => {
  const t = reported("A998 system では戻らない");
  putAside(t.id);
  getDb().run(
    sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${t.id}, 'system', 'comment', '{"text":"自動の記録"}', ${new Date().toISOString()})`
  );
  assert.equal(threadOf(t.id)?.phase, "aside");
});

test("AI が新しく質問すると、質問の番で戻る", () => {
  const t = createTask({ title: "A998 質問で戻る", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  addComment(t.id, "調べ始めました", AI);
  assert.equal(threadOf(t.id)?.phase, "ai");
  putAside(t.id);
  assert.equal(threadOf(t.id)?.phase, "aside");
  askQuestion(t.id, "どちらの宛先にしますか?", ["会社", "自宅"], AI);
  assert.equal(threadOf(t.id)?.phase, "ask");
});

test("質問をしまい、答えると戻る。しまっている間は、未回答の質問の数から外す", () => {
  const t = createTask({ title: "A998 質問をしまう", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  const q = askQuestion(t.id, "ドメインの更新は済みましたか?", ["済んだ", "まだ"], AI);
  const before = yourTurnCounts();
  putAside(t.id);
  assert.equal(threadOf(t.id)?.phase, "aside");
  assert.equal(threadOf(t.id)?.heldPhase, "ask");
  assert.equal(yourTurnCounts().questions, before.questions - 1);
  answerQuestion(q.id, "済んだ", "human");
  assert.notEqual(threadOf(t.id)?.phase, "aside");
});

test("次の朝(7時)になると戻る", () => {
  const t = reported("A998 次の朝に戻る");
  const { until } = putAside(t.id);
  const u = new Date(until).getTime();
  assert.equal(threadOf(t.id, u - 1)?.phase, "aside", "7時の直前はしまったまま");
  assert.equal(threadOf(t.id, u)?.phase, "review", "7時に戻る");
  assert.equal(yourTurnCounts(u - 1).aside >= 1, true);
  assert.equal(asideItems([t.id], u).size, 0);
});

test("「戻す」で、すぐ元の番に戻る。しまい直すと、しまった時刻を書き換える", () => {
  const t = reported("A998 戻す");
  putAside(t.id);
  clearAside(t.id, "human");
  assert.equal(threadOf(t.id)?.phase, "review");
  // 一度戻った物(AI が書いた後)も、しまい直せる
  putAside(t.id);
  addComment(t.id, "途中の報告です", AI);
  assert.equal(threadOf(t.id)?.phase, "review");
  setAside(t.id, "human", Date.now() + 1000);
  assert.equal(threadOf(t.id)?.phase, "aside");
});

test("AI の番のやり取りもしまえる。あなたの番の数は変えない", () => {
  const t = createTask({ title: "A998 AIの番をしまう", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  addComment(t.id, "次のデータの取り込みを待っています", AI);
  const before = yourTurnCounts();
  putAside(t.id);
  const th = threadOf(t.id)!;
  assert.equal(th.phase, "aside");
  assert.equal(th.heldPhase, "ai");
  assert.deepEqual(yourTurnCounts(), before, "AI の番の物は、元から数に入っていない");
});

test("手続きを待っている物(#460)は「待っている」のまま。予定日待ち・自分で続ける・完了は、しまっても変えない", () => {
  const w = reported("A998 待っている物");
  waitOn(w.id, { title: "銀行の連絡を待つ" }, "human");
  const before = yourTurnCounts();
  putAside(w.id);
  assert.equal(threadOf(w.id)?.phase, "waiting");
  assert.deepEqual(yourTurnCounts(), before, "待っている方で数え、しまった数には入れない");

  const y = createTask({ title: "A998 自分で続ける物", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  addComment(y.id, "調べた結果を書きます", AI);
  addComment(y.id, "ここからは自分でやります", "human");
  updateTask(y.id, { assigneeType: "human" }, "human");
  assert.equal(threadOf(y.id)?.phase, "yours");
  putAside(y.id);
  assert.equal(threadOf(y.id)?.phase, "yours", "しまえる番でなければ、元のまま");
});

test("しまった物は、21日より古くても、新しいやり取りが25件を超えても、列に出す(数から外した物を見失わない)", () => {
  const OTHER = "claude-code:a998-many";
  const col = () => aiFeedColumn(OTHER, "多いAI").threads;
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
  const age = (id: string) => {
    getDb().run(sql`UPDATE activity_log SET created_at = ${old} WHERE task_id = ${id}`);
    getDb().run(sql`UPDATE tasks SET created_at = ${old}, updated_at = ${old} WHERE id = ${id}`);
  };
  // 古い報告(あなたの番)と、古い AI の番のやり取りを1つずつしまう
  const rep = createTask({ title: "A998 古い報告", status: "todo", assigneeType: "ai", assigneeId: OTHER }, "human");
  updateTask(rep.id, { status: "doing" }, `ai:${OTHER}`);
  completeTask(rep.id, "古い報告", `ai:${OTHER}`);
  const work = createTask({ title: "A998 古いAIの番", status: "todo", assigneeType: "ai", assigneeId: OTHER }, "human");
  addComment(work.id, "古い受け取り", `ai:${OTHER}`);
  age(rep.id);
  age(work.id);
  putAside(rep.id);
  putAside(work.id);
  // 新しい、終わったやり取りを30件(上限の25件を超える)
  for (let i = 0; i < 30; i++) {
    const d = createTask({ title: `A998 新しい完了 ${i}`, status: "todo", assigneeType: "ai", assigneeId: OTHER }, "human");
    addComment(d.id, `済ませました ${i}`, `ai:${OTHER}`);
    updateTask(d.id, { status: "done" }, "human");
  }
  assert.equal(col().find((t) => t.task.id === rep.id)?.phase, "aside", "あなたの番の物は、上限に関係なく出す");
  assert.equal(col().find((t) => t.task.id === work.id)?.phase, "aside", "AI の番の物も、古くても出す");
});

test("返事待ちの報告(#714)をしまっても、しまった数には入れない(元からあなたの番に数えていない)", () => {
  const t = reported("A998 返事待ちの報告");
  addComment(t.id, "届いたか、もう一度確かめてもらえますか", "human");
  assert.equal(threadOf(t.id)?.phase, "replied");
  const before = yourTurnCounts();
  putAside(t.id);
  assert.equal(threadOf(t.id)?.phase, "aside");
  assert.equal(threadOf(t.id)?.heldPhase, "replied");
  assert.deepEqual(yourTurnCounts(), before);
});

test("しまうのも戻すのも人間だけ。終わったタスクはしまえない", () => {
  const t = reported("A998 人間だけ");
  throwsWith(() => setAside(t.id, AI), /人間だけ/);
  throwsWith(() => clearAside(t.id, AI), /人間だけ/);
  const done = reported("A998 終わった物");
  updateTask(done.id, { status: "done" }, "human");
  throwsWith(() => setAside(done.id, "human"), /終わったタスク/);
  assert.equal(setAside("no-such-task", "human"), null);
  assert.equal(clearAside("no-such-task", "human"), null);
});

test("API: AI の鍵では断る(403)。人間はしまって、戻せる", async () => {
  const t = reported("A998 API");
  const req = (method: string, ai: boolean) =>
    new NextRequest(`http://localhost/api/tasks/${t.id}/aside`, {
      method,
      headers: ai ? { authorization: `Bearer ${process.env.API_TOKEN ?? "test-token"}`, "x-actor-id": ME } : {},
    });
  const params = { params: Promise.resolve({ id: t.id }) };
  process.env.API_TOKEN = process.env.API_TOKEN ?? "test-token";
  assert.equal((await asidePost(req("POST", true), params)).status, 403);
  assert.equal((await asideDelete(req("DELETE", true), params)).status, 403);
  // 開発モード(APP_PASSWORD 無し)では、クッキーの無い呼び出しは人間になる
  const ok = await asidePost(req("POST", false), params);
  assert.equal(ok.status, 200);
  assert.equal(threadOf(t.id, Date.now() + 1)?.phase === "aside" || asideItems([t.id], Date.now() + 1).size === 1, true);
  assert.equal((await asideDelete(req("DELETE", false), params)).status, 200);
  assert.equal(asideItems([t.id]).size, 0);
  const missing = { params: Promise.resolve({ id: "no-such-task" }) };
  assert.equal((await asidePost(req("POST", false), missing)).status, 404);
});
