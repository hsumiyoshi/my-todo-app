/**
 * 32回目のレビューの高(タスク管理の達人が挙げた2件)。
 * 1. 名指しのタスクを作業用の子(#814 の C。「親の名前-札」)が着手すると、子は ask_human を断られた。
 *    子はコメントで聞き、人間の画面では「AIの番」に入ったまま、子も人間も24時間止まった
 * 2. 人間の担当のタスクに急ぎの知らせ(#877)を出すと、人間の返事(コメント)がどのAIにも届かなかった。
 *    人間担当へのコメントは自分用メモとして扱う決まりのため。AI 画面でも「自分で続ける」に入った
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, claimTask, createTask, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { aiFeedColumn } from "../lib/aiFeed";
import { raiseAlert } from "../lib/urgent";
import { ALERT_REPLY_MS, repliesToAlert } from "../lib/alertReply";

const PARENT = "ai:claude-code:r32p";
const CHILD = "ai:claude-code:r32p-w1";
const OTHER = "ai:claude-code:r32other";
const LOOKALIKE = "ai:claude-code:r32pw1";
const view = (me: string) => sessionView(me as never).buckets;

/* ===== 1. 名指しのタスクを子が着手して、質問する ===== */

function namedTaskClaimedByChild(title: string) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: "claude-code:r32p" }, "human");
  assert.ok(claimTask(t.id, CHILD as never).ok);
  updateTask(t.id, { status: "doing" }, CHILD as never);
  return t;
}

test("名指しのAIの作業用の子は、名指しのタスクに質問できる", () => {
  const t = namedTaskClaimedByChild("R32 子が聞く");
  const q = askQuestion(t.id, "どちらの形で出しますか", ["A", "B"], CHILD as never);
  assert.equal(q.askedBy, CHILD);
  const row = getDb().get<{ status: string }>(sql`SELECT status FROM tasks WHERE id = ${t.id}`)!;
  assert.equal(row.status, "waiting", "判断待ちになり、人間のあなたの番に出る");
  const col = aiFeedColumn("claude-code:r32p", "受付");
  assert.equal(col.threads.find((x) => x.task.id === t.id)?.phase, "ask", "人間の画面では、AIの番でなく質問として出る");
});

test("子の質問への回答は、質問した子に届く", () => {
  const t = namedTaskClaimedByChild("R32 子に答える");
  const q = askQuestion(t.id, "急ぎますか", ["急ぐ", "急がない"], CHILD as never);
  answerQuestion(q.id, "急ぐ", "human");
  assert.ok(
    view(CHILD).answered.some((v) => v.id === t.id),
    "質問した子の answered に出る"
  );
});

test("名指しのAIでも、その子でもないAIは、今までどおり名指しのタスクに質問できない", () => {
  const t = createTask({ title: "R32 他人は聞けない", status: "todo", assigneeType: "ai", assigneeId: "claude-code:r32p" }, "human");
  assert.throws(() => askQuestion(t.id, "聞きます", undefined, OTHER as never), /名指しです/);
  assert.throws(() => askQuestion(t.id, "聞きます", undefined, LOOKALIKE as never), /名指しです/, "名前が前で重なるだけの別のAIは子ではない");
});

test("子が占有している間、親の質問は今までどおり占有で断る(作業している子が聞く)", () => {
  const t = namedTaskClaimedByChild("R32 親は占有で断る");
  assert.throws(() => askQuestion(t.id, "親が聞きます", undefined, PARENT as never), /占有/);
});

/* ===== 2. 急ぎの知らせへの人間の返事を、知らせたAIへ届ける ===== */

const humanTask = (title: string) => createTask({ title, status: "todo", assigneeType: "human" }, "human");
/** 知らせの時刻を、指定した分だけ昔にする(48時間の境目を試す) */
const ageAlert = (taskId: string, ms: number) => {
  const at = new Date(Date.now() - ms).toISOString();
  getDb().run(sql`UPDATE urgent_alerts SET created_at = ${at} WHERE task_id = ${taskId}`);
  // 知らせの記録(履歴)も同じ時刻に寄せる
  getDb().run(sql`UPDATE activity_log SET created_at = ${at} WHERE task_id = ${taskId} AND actor LIKE 'ai:%'`);
};

test("人間の担当のタスクに知らせた後の人間のコメントは、知らせたAIの返信待ちに出る", () => {
  const t = humanTask("R32 書類が足りない");
  raiseAlert(t.id, "今日が期限の書類が1枚足りません", PARENT as never);
  ageAlert(t.id, 1000);
  assert.equal(view(PARENT).needsResponse.some((v) => v.id === t.id), false, "人間が返す前は出ない");
  addComment(t.id, "代わりに何を出せばいいか調べて", "human");
  const item = view(PARENT).needsResponse.find((v) => v.id === t.id);
  assert.ok(item, "知らせたAIに届く");
  assert.equal(item.detail?.alertReply, true);
  assert.equal(item.detail?.canStart, false, "人間の担当なので、着手には数えない");
  assert.equal(item.detail?.comment, "代わりに何を出せばいいか調べて");
  assert.equal(view(OTHER).needsResponse.some((v) => v.id === t.id), false, "ほかのAIには届かない");
});

test("知らせたAIが返すと、返信待ちから外れる。担当は人間のまま", () => {
  const t = humanTask("R32 返したら外れる");
  raiseAlert(t.id, "期限が今日です", PARENT as never);
  ageAlert(t.id, 1000);
  addComment(t.id, "どうすればいい?", "human");
  assert.ok(view(PARENT).needsResponse.some((v) => v.id === t.id));
  addComment(t.id, "窓口に電話で延ばせるか聞くのが早いです", PARENT as never);
  assert.equal(view(PARENT).needsResponse.some((v) => v.id === t.id), false);
  const row = getDb().get<{ assignee_type: string }>(sql`SELECT assignee_type FROM tasks WHERE id = ${t.id}`)!;
  assert.equal(row.assignee_type, "human");
});

test("知らせより前のコメントと、48時間を過ぎたコメントは届けない", () => {
  const before = humanTask("R32 知らせの前");
  addComment(before.id, "自分用のメモ", "human");
  raiseAlert(before.id, "急ぎです", PARENT as never);
  assert.equal(view(PARENT).needsResponse.some((v) => v.id === before.id), false, "知らせの前のメモは返事ではない");

  const late = humanTask("R32 48時間の後");
  raiseAlert(late.id, "急ぎです", PARENT as never);
  ageAlert(late.id, ALERT_REPLY_MS + 60_000);
  addComment(late.id, "3日後に書いたメモ", "human");
  assert.equal(view(PARENT).needsResponse.some((v) => v.id === late.id), false);

  const edge = { at: "2026-01-01T00:00:00.000Z" };
  assert.equal(repliesToAlert(edge, "2026-01-01T00:00:00.000Z"), false, "同じ時刻は後ではない");
  assert.equal(repliesToAlert(edge, "2026-01-03T00:00:00.000Z"), true, "ちょうど48時間は届ける");
  assert.equal(repliesToAlert(edge, "2026-01-03T00:00:00.001Z"), false);
  assert.equal(repliesToAlert(undefined, "2026-01-02T00:00:00.000Z"), false);
});

test("作業用の子が出した知らせへの返事は、子と受付の親に届く", () => {
  const t = humanTask("R32 子の知らせ");
  raiseAlert(t.id, "急ぎです", CHILD as never);
  ageAlert(t.id, 1000);
  addComment(t.id, "見ました。どうする?", "human");
  assert.ok(view(CHILD).needsResponse.some((v) => v.id === t.id), "知らせた子に届く");
  assert.ok(view(PARENT).needsResponse.some((v) => v.id === t.id), "受付の親にも届く(子は終わる事が多い)");
  assert.equal(view(LOOKALIKE).needsResponse.some((v) => v.id === t.id), false);
});

test("AI 画面: 知らせの後に人間が返すと、知らせたAIの列の「AIの番」に置く。AIが返すと「自分で続ける」へ戻る", () => {
  const t = humanTask("R32 画面の置き場");
  raiseAlert(t.id, "急ぎです", PARENT as never);
  ageAlert(t.id, 1000);
  const phase = () => aiFeedColumn("claude-code:r32p", "受付").threads.find((x) => x.task.id === t.id)?.phase;
  assert.notEqual(phase(), "ai", "人間が返す前は、AIの番に出さない(人間が書いていない物は列に出ない)");
  addComment(t.id, "どうすればいい?", "human");
  assert.equal(phase(), "ai", "人間が返した後は、知らせたAIの返事を待つ");
  addComment(t.id, "延ばせるか聞きましょう", PARENT as never);
  assert.equal(phase(), "yours", "AIが返した後は、人間の担当なので自分で続ける");
});

test("AI 担当のタスクへの知らせの後の返事は、今までどおりの届け先(印を付けない)", () => {
  const t = createTask({ title: "R32 AI担当", status: "todo", assigneeType: "ai", assigneeId: "claude-code:r32p" }, "human");
  raiseAlert(t.id, "急ぎです", PARENT as never);
  ageAlert(t.id, 1000);
  addComment(t.id, "了解。続けて", "human");
  const item = view(PARENT).needsResponse.find((v) => v.id === t.id);
  assert.ok(item);
  assert.equal(item.detail?.alertReply, undefined);
  assert.equal(item.detail?.canStart, true);
});
