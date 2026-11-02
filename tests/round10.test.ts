/**
 * 10回目のレビュー対応のテスト。
 * 9回目に足したAIの制限の「外側」に残った経路(繰り返しによる自動承認・取り下げ・先送り・
 * 欄の持ち主・着手の時刻・コメントでの回答・質問の重ね掛け)を固定する
 */
import { placeOf } from "../lib/place";
import "./setup";
import { reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment,
  addNote,
  claimTask,
  completeTask,
  createTask,
  deleteTask,
  findTaskByClientId,
  getTask,
  listAnswered,
  listUnreviewed,
  releaseStaleAssignments,
  revertStatus,
  reviewTask,
  staleTasks,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, answerViaComment, askQuestion, listOpenQuestions } from "../lib/questions";
import { isQueued, sessionView } from "../lib/aiView";
import { releasedRecently } from "../lib/reminderJob";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const today = () => day(0);

function backdate(id: string, fields: Partial<{ updatedAt: string; claimedAt: string; createdAt: string }>) {
  getDb().update(tasks).set(fields).where(eq(tasks.id, id)).run();
}
function backdateLogs(taskId: string, at: string) {
  getDb().update(activityLog).set({ createdAt: at }).where(eq(activityLog.taskId, taskId)).run();
}
const logsOf = (id: string, action: string) =>
  getDb().select().from(activityLog).where(and(eq(activityLog.taskId, id), eq(activityLog.action, action))).all();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const nextOf = (id: string) => getDb().select().from(tasks).all().filter((x) => x.recurFrom === id);

test("自動承認しない: AIの日課も人間の日課も、報告として人間の番に残る。繰り返し・条件はAIが変えられない(#268)", () => {
  const one = createTask({ title: "単発の委任", status: "todo", assigneeType: "ai", acceptance: "OK" }, "human");
  throwsWith(() => updateTask(one.id, { recur: "day" }, AI1), /繰り返しは人間が決めます/);

  const own = createTask({ title: "AIの日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK", scheduledDate: today() }, AI1);
  updateTask(own.id, { status: "doing" }, AI1);
  completeTask(own.id, "やった", AI1);
  assert.ok(listUnreviewed().some((t) => t.id === own.id));

  // 人間が出した日課も、次回分(system が作る)も、人間が「完了にする」を選ぶまで残る。次回分は完了にした時に作る(#459)
  const human = createTask({ title: "人間の日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK", scheduledDate: today() }, "human");
  updateTask(human.id, { status: "doing" }, AI1);
  assert.equal(completeTask(human.id, "やった", AI1)?.task.reviewedAt, null);
  assert.ok(listUnreviewed().some((t) => t.id === human.id));
  assert.equal(nextOf(human.id).length, 0, "報告では次回分を作らない");
  reviewTask(human.id, "approve", undefined, "human");
  const next = nextOf(human.id)[0];
  assert.ok(next, "完了にすると次回分ができる");
  updateTask(next.id, { status: "todo", scheduledDate: today() }, "human");
  updateTask(next.id, { status: "doing" }, AI1);
  assert.equal(completeTask(next.id, "やった", AI1)?.task.reviewedAt, null);
  reviewTask(next.id, "approve", undefined, "human");
  // 次回分の繰り返し・受け入れ条件もAIは変えられない
  throwsWith(() => updateTask(nextOf(next.id)[0].id, { acceptance: "緩めた" }, AI1), /受け入れ条件は人間が決めます/);
});

test("欄の持ち主: AIの起票でも、人間が直したタイトル・書いた受け入れ条件はAIが戻せない", () => {
  const t = createTask({ title: "AIの下書き", status: "todo", assigneeType: "ai" }, AI1);
  assert.equal(updateTask(t.id, { description: "メモ" }, AI1)?.description, "メモ");
  updateTask(t.id, { title: "人間が直した題", acceptance: "3件以上" }, "human");
  throwsWith(() => updateTask(t.id, { title: "AIの下書き" }, AI1), /タイトル/);
  throwsWith(() => updateTask(t.id, { acceptance: "" }, AI1), /受け入れ条件/);
  // 人間が触っていない欄は、起票したAIが直せる
  const u = createTask({ title: "AIの起票", status: "todo", assigneeType: "ai" }, AI1);
  assert.equal(updateTask(u.id, { title: "AIが直した題", acceptance: "テストが通る" }, AI1)?.acceptance, "テストが通る");
  // 人間の起票で空の受け入れ条件にも、AIは足せない(案内は「人間が決めます」)
  const h = createTask({ title: "条件なしの発注", status: "todo", assigneeType: "ai" }, "human");
  throwsWith(() => updateTask(h.id, { acceptance: "AIが決めた条件" }, AI1), /人間が決めます/);
});

test("取り下げ: AIが自分の質問を取り下げると、質問前の置き場と待ち相手へ戻す", () => {
  const ext = createTask({ title: "見積り待ち", status: "waiting_ext", waitingFor: "佐藤さんの見積" }, "human");
  askQuestion(ext.id, "催促しますか?", undefined, AI1);
  const back = updateTask(ext.id, { status: "todo" }, AI1)!;
  assert.equal(placeOf(back!), "waiting_ext");
  assert.equal(back.waitingFor, "佐藤さんの見積");
  assert.equal(listOpenQuestions().some((q) => q.taskId === ext.id), false);

  const later = createTask({ title: "先送り", status: "backlog", scheduledDate: day(10), assigneeType: "ai" }, "human");
  askQuestion(later.id, "進めますか?", undefined, AI1);
  assert.equal(updateTask(later.id, { status: "doing" }, AI1)?.status, "backlog");

  // Todo・作業中からの質問は、質問者が作業中へ戻して続けられる
  const t = createTask({ title: "作業中に質問", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "どちら?", undefined, AI1);
  const resumed = updateTask(t.id, { status: "doing" }, AI1)!;
  assert.equal(resumed.status, "doing");
  assert.equal(resumed.claimedBy, AI1);
  // 他のセッションの質問中は、作業中へも動かせない
  askQuestion(t.id, "もう1つ", undefined, AI1);
  throwsWith(() => updateTask(t.id, { status: "doing" }, AI2), /他のセッションの質問|作業占有中/);
});

test("質問の重ね掛け: 他のセッションの質問中は、AIは質問できない(本人の追加の質問はできる)", () => {
  const t = createTask({ title: "質問中", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(t.id, "AかBか", undefined, AI1);
  throwsWith(() => askQuestion(t.id, "Cは?", undefined, AI2), /他のセッションの質問/);
  assert.ok(askQuestion(t.id, "Dは?", undefined, AI1));
  assert.match(getTask(t.id)!.waitingFor ?? "", /質問:/);
});

test("コメントでの回答: 判断待ちへの人間のコメントは、最も古い未回答の質問への回答になる", () => {
  const t = createTask({ title: "コメントで答える", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "AかBか", ["A", "B"], AI1);
  // AIのコメントや判断待ちでないタスクは対象外
  assert.equal(answerViaComment(t.id, "途中経過", AI1), null);
  const answered = answerViaComment(t.id, "Aで。", "human");
  assert.equal(answered?.id, q.id);
  assert.equal(answered?.answer, "Aで。");
  assert.equal(getTask(t.id)?.status, "todo");
  assert.ok(listAnswered().some((a) => a.task.id === t.id));
  assert.equal(answerViaComment(t.id, "ありがとう", "human"), null);
});

test("読み落とし: 着手後に自分の更新を挟んでも、着手より後の人間の指示を知らせる", () => {
  const t = createTask({ title: "見積りだけ更新", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  backdateLogs(t.id, ago(2));
  addComment(t.id, "追加の指示: 英語版も", "human");
  updateTask(t.id, { estimateMin: 30 }, AI1);
  assert.equal(completeTask(t.id, "日本語版を作った", AI1)?.unreadHumanComment, "追加の指示: 英語版も");
});

test("回答の後の補足は、古い順にすべて添える", () => {
  const t = createTask({ title: "補足2件", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "範囲は?", undefined, AI1);
  answerQuestion(q.id, "全部", "human");
  backdateLogs(t.id, ago(3));
  backdate(t.id, { updatedAt: ago(3) });
  addComment(t.id, "補足: カバレッジも出して", "human");
  backdateLogs(t.id, ago(2));
  getDb().update(activityLog).set({ createdAt: ago(3) }).where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "comment"))).run();
  // 回答 → 補足1 → 補足2 の順に時刻を並べ直す
  const comments = logsOf(t.id, "comment").sort((a, b) => a.id - b.id);
  comments.forEach((c, i) => getDb().update(activityLog).set({ createdAt: ago(3 - i * 0.5) }).where(eq(activityLog.id, c.id)).run());
  addComment(t.id, "補足2: 80%以上で", "human");
  const item = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.equal(item?.detail?.followUp, "補足: カバレッジも出して\n補足2: 80%以上で");
});

test("先送り中でも締切が今日以前の委任は、AIの欄・待ち行列・停滞に出す", () => {
  const t = createTask({ title: "締切を過ぎた先送り", status: "todo", assigneeType: "ai", dueDate: day(-2), scheduledDate: day(30) }, "human");
  assert.ok(sessionView(AI1).buckets.delegatedTodo.some((i) => i.id === t.id));
  assert.equal(isQueued(toQueued(t.id)), true);
  backdate(t.id, { updatedAt: ago(30), createdAt: ago(30) });
  assert.equal(staleTasks().find((s) => s.task.id === t.id)?.kind, "ai_unstarted");
  // 締切が先なら先送りのまま
  const u = createTask({ title: "締切の先の先送り", status: "todo", assigneeType: "ai", dueDate: day(40), scheduledDate: day(30) }, "human");
  assert.ok(!sessionView(AI1).buckets.delegatedTodo.some((i) => i.id === u.id));
});
const toQueued = (id: string) => getTask(id)!;

test("朝のダイジェスト: 直近24時間に共有プールへ戻したAI委任を拾う", () => {
  const t = createTask({ title: "名指しが来ない", status: "todo", assigneeType: "ai", assigneeId: "ghost" }, "human");
  backdate(t.id, { updatedAt: ago(30), createdAt: ago(30) });
  releaseStaleAssignments();
  assert.ok(releasedRecently().some((r) => r.id === t.id));
  // 25時間後には数えない
  assert.ok(!releasedRecently(Date.now() + 25 * 3600_000).some((r) => r.id === t.id));
  // 人間担当の占有だけ外した物は数えない
  const h = createTask({ title: "人間の物をAIが占有", status: "todo" }, "human");
  claimTask(h.id, AI1);
  backdate(h.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  assert.ok(logsOf(h.id, "release").length > 0);
  assert.ok(!releasedRecently().some((r) => r.id === h.id));
});

test("定型記録の鍵: 同じ鍵の記録は、1分以上経った再送でも重ねない", () => {
  const t = createTask({ title: "締切を動かす" }, "human");
  addNote(t.id, "📅 締切を 10/10 に変更", "human", "k1abc");
  backdateLogs(t.id, ago(1));
  addNote(t.id, "📅 締切を 10/10 に変更", "human", "k1abc");
  assert.equal(logsOf(t.id, "comment").length, 1);
  // 鍵が違えば、同じ本文でも別の操作として残す(時間の窓は鍵の無い時だけ)
  addNote(t.id, "📅 締切を 10/10 に変更", "human", "k2abc");
  assert.equal(logsOf(t.id, "comment").length, 2);
  assert.equal(JSON.parse(logsOf(t.id, "comment")[1].detail!).kind, "note");
});

/* ===== QA の指摘 ===== */

test("取り消し: 差し戻しを次回分へ引き継いだ完了は取り消せない(日課が2本開かない)", () => {
  const t = createTask({ title: "日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK", scheduledDate: today() }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  reportWithOpenNext(t.id, AI1, "やった");
  reviewTask(t.id, "reject", "違う", "human");
  throwsWith(() => revertStatus(t.id, "human", "done"), /引き継いだ完了/);
  assert.equal(getTask(t.id)?.status, "done");
});

test("完了報告: 他の欄も完了と1回で書く。完了が拒否されたら何も変えない", () => {
  const b = createTask({ title: "Backlog の委任", status: "backlog", assigneeType: "ai", description: "元の説明" }, "human");
  throwsWith(() => completeTask(b.id, "やった", AI1, { fields: { description: "書き換え", tags: ["x"] } }), /着手・完了できません/);
  assert.equal(getTask(b.id)?.description, "元の説明");
  assert.deepEqual(getTask(b.id)?.tags, []);
  const t = createTask({ title: "欄つきの完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const res = completeTask(t.id, "やった", AI1, { actualMin: 25, fields: { description: "手順を書いた" } })!;
  assert.equal(res.task.status, "doing", "報告待ち(#459)");
  assert.ok(res.task.reportedAt);
  assert.equal(res.task.description, "手順を書いた");
  assert.equal(res.task.actualMin, 25);
});

test("検収済みの完了: AIは戻せない(承認の記録を消さない)。報告待ちの自分の報告も動かせない(#459)", () => {
  const t = createTask({ title: "承認済み", status: "todo", assigneeType: "ai", acceptance: "OK" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "approve", undefined, "human");
  throwsWith(() => updateTask(t.id, { status: "todo" }, AI1), /検収済みの完了/);
  assert.equal(getTask(t.id)?.reviewedBy, "human");
  const u = createTask({ title: "未検収", status: "todo", assigneeType: "ai" }, "human");
  updateTask(u.id, { status: "doing" }, AI1);
  completeTask(u.id, "やった", AI1);
  throwsWith(() => updateTask(u.id, { status: "todo" }, AI1), /報告済み/);
  assert.equal(getTask(u.id)?.status, "doing");
});

test("判断待ち: 質問者以外のAIは、名指し・予定日など状態以外の欄も変えられない", () => {
  const t = createTask({ title: "質問中の委任", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(t.id, "どちら?", undefined, AI1);
  throwsWith(() => updateTask(t.id, { assigneeId: "beta", scheduledDate: day(100) }, AI2), /他のセッションの質問/);
  assert.equal(getTask(t.id)?.scheduledDate, null);
  // 補足のコメントは書ける
  assert.equal(addComment(t.id, "関連資料はこちら", AI2), true);
  // 質問者本人は説明を書き足せる
  assert.equal(updateTask(t.id, { description: "調査メモ" }, AI1)?.description, "調査メモ");
});

test("毎月の繰り返し: 締切だけの物は、予定日も最初の回の締切の日に揃える(28日に固定しない)", () => {
  const y = new Date().getFullYear() + 1;
  const t = createTask({ title: "月次の支払い", status: "todo", recur: "month", dueDate: `${y}-01-30` }, "human");
  let cur = t.id;
  const got: string[] = [];
  for (let i = 0; i < 3; i++) {
    updateTask(cur, { status: "done" }, "human");
    const n = nextOf(cur)[0];
    got.push(`${n.scheduledDate}/${n.dueDate}`);
    cur = n.id;
  }
  const feb = `${y}-02-${new Date(y, 2, 0).getDate()}`;
  assert.deepEqual(got, [`${feb}/${feb}`, `${y}-03-30/${y}-03-30`, `${y}-04-30/${y}-04-30`]);
});

test("端末の識別子: _ や % を含む識別子は探さない(LIKE のワイルドカードで別の起票を返さない)", () => {
  const t = createTask({ title: "識別子つき" }, "human", { clientId: "abcdefghX" });
  assert.equal(findTaskByClientId("abcdefghX")?.id, t.id);
  assert.equal(findTaskByClientId("abcdefgh_"), null);
  assert.equal(findTaskByClientId("abcdefgh%"), null);
});

test("claim: AIは Inbox・Backlog・他者待ちを取れない。人間が子を作った親は消せない", () => {
  for (const status of ["inbox", "backlog", "waiting_ext"] as const) {
    const t = createTask({ title: `取れない ${status}`, status, assigneeType: "ai", waitingFor: status === "waiting_ext" ? "相手" : undefined }, "human");
    throwsWith(() => claimTask(t.id, AI1), /claim できません/);
  }
  const parent = createTask({ title: "AIの親", status: "todo", assigneeType: "ai" }, AI1);
  createTask({ title: "人間の子", parentId: parent.id }, "human");
  throwsWith(() => deleteTask(parent.id, AI1), /削除できる/);
});

test("回答の型: 文字列以外の回答は ValidationError(500 や [object Object] にしない)", () => {
  const t = createTask({ title: "型の確認", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "どちら?", undefined, AI1);
  throwsWith(() => answerQuestion(q.id, { a: 1 } as never, "human"), /answer/);
  throwsWith(() => askQuestion(t.id, 123 as never, undefined, AI1), /question text/);
});
