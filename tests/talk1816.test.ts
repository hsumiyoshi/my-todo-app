/**
 * #1816: 完了したタスクで AI とのやり取りが続く間は、完了のままにしない。
 * 送ると Todo に戻り、答えが届くと報告待ちになる。人間が「完了にする」を選ぶと、元の完了日のまま完了に戻る。題名と文は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { addComment, addMemo, claimTask, completeTask, createTask, getTask, isReportPending, listAnswered, listNeedsResponse, listRejectedOpen, listTasks, listUnreviewed, listReminders, markReadOnly, projectRecurrences, revertStatus, reviewTask, staleTasks, todayStr, updateTask, type Task } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { queueLengthOf, sessionView } from "../lib/aiView";
import { aiFeedColumn } from "../lib/aiFeed";
import { replyFrom, sendInfo, writeHumanComment } from "../lib/reach";
import { sendCase } from "../lib/sendRules";
import { computeStats } from "../lib/stats";
import { runningPlans } from "../lib/plans";
import { openPrerequisiteMap, setPrerequisites } from "../lib/deps";
import { stalledTasks } from "../lib/chief/stall";
import { readTalk, takeTalk, talkLine } from "../lib/talk";
import { planTransition } from "../lib/transitions";
import { waitingItems } from "../lib/waitOn";
import { pendingSends } from "../lib/sent";
import { threeOverview } from "../lib/three/overview";
import { decideDay } from "../lib/three/store";
import { eveningPool } from "../lib/evening/pool";
import { triageTargets } from "../lib/clone/triage";
import { setToday, todayPrepOf, todayTasks } from "../lib/todayMark";
import { estimateTotal, themeCounts } from "../lib/todayMarkRules";
import { refState } from "../lib/refState";
import { requestPrep } from "../lib/prep";
import { resumeNoteCandidates } from "../lib/resumeNote";
import { addItem, itemDetail, linkTask } from "../lib/items/store";
import { suggestionContext } from "../lib/suggest/context";
import { consultText } from "../components/consultText";

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const REPORT = "何の話か: 練習です。あなたの分は、ありません";
const OLD = "2026-01-05T03:00:00.000Z";

beforeEach(() => {
  for (const t of ["urgent_alerts", "questions", "activity_log", "ai_reads", "task_deps", "day_plans", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});

const mk = (extra: Record<string, unknown> = {}): Task => createTask({ title: "棚を直す", status: "todo", assigneeType: "human", ...extra }, "human");
const old = (id: string) => getDb().run(sql`UPDATE tasks SET completed_at = ${OLD} WHERE id = ${id}`);
/** 人間が完了にした物 */
const done = (extra: Record<string, unknown> = {}): Task => {
  const t = mk(extra);
  updateTask(t.id, { status: "done" }, "human");
  old(t.id);
  return getTask(t.id)!;
};
/** AI が報告し、人間が「完了にする」を選んだ物 */
const reported = (ai = BIZ): Task => {
  const t = mk({ assigneeType: "ai", assigneeId: ai });
  claimTask(t.id, `ai:${ai}`);
  completeTask(t.id, REPORT, `ai:${ai}`);
  reviewTask(t.id, "approve", undefined, "human");
  old(t.id);
  return getTask(t.id)!;
};
const send = (id: string, text: string, to = BIZ) => writeHumanComment(getTask(id)!, text, to);
const reply = (id: string, text: string, ai = BIZ) => addComment(id, text, `ai:${ai}`);
const now = (id: string) => {
  const t = getTask(id)!;
  return [t.status, t.assigneeType, t.assigneeId, t.completedAt];
};
const record = (id: string) => {
  const t = getTask(id)!;
  return [t.completedAt, t.completedBy, t.talk];
};
/** AI が一覧で読んだ後の事にする(読まずに付けると断る。#879) */
const readOnly = (id: string, ai = BIZ) => {
  getDb().run(sql`INSERT OR REPLACE INTO ai_reads (task_id, actor, at) VALUES (${id}, ${`ai:${ai}`}, ${new Date(Date.now() + 1000).toISOString()})`);
  return markReadOnly(id, `ai:${ai}`);
};
const all = () => getDb().all<{ id: string }>(sql`SELECT id FROM tasks`).length;
const phase = (id: string, ai = BIZ) => aiFeedColumn(ai, ai).threads.find((x) => x.task.id === id)?.phase;
const inbox = (id: string, ai = BIZ) => sessionView(`ai:${ai}`).buckets.needsResponse.find((v) => v.id === id);

/** 記録の時刻を、1時間ずつ前へずらす(同じミリ秒に並ぶ事を避ける) */
const earlier = (id: string) => getDb().run(sql`UPDATE activity_log SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-1 hour') WHERE task_id = ${id}`);

// ---- 送る → 答える → 完了にする ----

test("1往復: 送ると Todo、答えると報告待ち、「完了にする」で元の完了日のまま完了。担当は変わらない", () => {
  for (const t of [done(), reported()]) {
    const before = record(t.id);
    const who = [t.assigneeType, t.assigneeId];
    assert.deepEqual(send(t.id, "色も直した?"), { sentTo: "事業AI" });
    assert.deepEqual(now(t.id), ["todo", ...who, null]);
    assert.equal(phase(t.id), "ai");
    assert.ok(inbox(t.id));
    assert.equal(listNeedsResponse().filter((x) => x.task.id === t.id).length, 1, "同じ文が、2つの欄に出ない");
    reply(t.id, "はい。白です");
    assert.equal(isReportPending(getTask(t.id)!), true);
    assert.deepEqual([getTask(t.id)!.reportedBy, ...now(t.id)], [`ai:${BIZ}`, "doing", ...who, null]);
    assert.equal(phase(t.id), "review", "あなたの番に出る");
    assert.equal(listUnreviewed().some((x) => x.id === t.id), true);
    assert.equal(inbox(t.id), undefined);
    reviewTask(t.id, "approve", undefined, "human");
    assert.equal(getTask(t.id)!.status, "done");
    assert.deepEqual(record(t.id), before, "完了の記録と担当は、元のまま");
    assert.equal(listUnreviewed().length, 0);
  }
});

test("何往復しても: 答えにまた書くと Todo に戻り、同じ AI に届く。完了日は最初のまま", () => {
  const t = reported();
  for (let i = 0; i < 3; i++) {
    send(t.id, `質問${i}`);
    assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.reportedAt], ["todo", null]);
    assert.ok(inbox(t.id), String(i));
    reply(t.id, `答え${i}`);
  }
  // 「続けて依頼する」の欄から書いた時も、差し戻しにはしない
  reviewTask(t.id, "reject", "寸法も教えて", "human");
  assert.equal(getTask(t.id)!.status, "todo");
  assert.equal(listRejectedOpen().length, 0);
  assert.equal(inbox(t.id)?.detail?.comments ? (inbox(t.id)!.detail!.comments as string[]).at(-1) : null, "寸法も教えて");
  reply(t.id, "90センチです");
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(getTask(t.id)!.completedAt, OLD);
});

test("お礼だけ: AI が「読みました」を付けると、元の完了のまま完了に戻る。ほかの AI の返事を待つ間は戻さない", () => {
  const t = done();
  const before = record(t.id);
  send(t.id, "ありがとう");
  assert.equal(readOnly(t.id), true);
  assert.deepEqual([getTask(t.id)!.status, ...record(t.id)], ["done", ...before]);
  assert.equal(phase(t.id), "done");
  const two = done();
  send(two.id, "ありがとう", BIZ);
  send(two.id, "色は?", DEV);
  readOnly(two.id);
  assert.equal(getTask(two.id)!.status, "todo");
  reply(two.id, "白です", DEV);
  assert.equal(isReportPending(getTask(two.id)!), true);
});

test("答えを待たずに「完了にする」: 元の完了に戻り、AI の返信待ちからも消える。また送れば、また届く", () => {
  const t = done();
  send(t.id, "色は?");
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(getTask(t.id)!.completedAt, OLD);
  assert.equal(inbox(t.id), undefined);
  assert.deepEqual(replyFrom(getTask(t.id)!), []);
  assert.throws(() => claimTask(t.id, `ai:${BIZ}`), /完了/);
  send(t.id, "やっぱり教えて");
  assert.deepEqual((inbox(t.id)!.detail!.comments as string[]).at(-1), "やっぱり教えて");
});

test("AI が作業を始めた時だけ、やり直しになる: 担当がその AI に変わり、次の完了日が新しい完了日になる", () => {
  const t = done({ dueDate: "2026-01-04" });
  send(t.id, "色も直して");
  assert.equal(getTask(t.id)!.dueDate, null, "過ぎた締切は、話の間は出さない");
  claimTask(t.id, `ai:${BIZ}`);
  assert.deepEqual([...now(t.id), getTask(t.id)!.talk, getTask(t.id)!.dueDate], ["todo", "ai", BIZ, null, null, "2026-01-04"]);
  completeTask(t.id, REPORT, `ai:${BIZ}`);
  reviewTask(t.id, "approve", undefined, "human");
  assert.ok(getTask(t.id)!.completedAt! > OLD);
});

test("話の間は、日付を外す(済んだ物を、締切の知らせや今日の案に出さない)。話の間に付け直した締切は、完了に戻しても残る", () => {
  const today = todayStr();
  const t = done({ dueDate: today, scheduledDate: "2099-01-01" });
  send(t.id, "色は?");
  assert.deepEqual([getTask(t.id)!.dueDate, getTask(t.id)!.scheduledDate, listReminders().dueSoon.length], [null, null, 0]);
  updateTask(t.id, { dueDate: "2099-02-01" }, "human");
  reply(t.id, "白です");
  reviewTask(t.id, "approve", undefined, "human");
  assert.deepEqual([getTask(t.id)!.dueDate, getTask(t.id)!.scheduledDate], ["2099-02-01", "2099-01-01"]);
  const redo = done({ dueDate: today });
  send(redo.id, "色を直して");
  claimTask(redo.id, `ai:${BIZ}`);
  assert.equal(getTask(redo.id)!.dueDate, today, "作業を始めたら、日付も戻る");
});

test("2つの AI に順に書いた後でも、先に送った AI は作業を始められる", () => {
  const t = done();
  send(t.id, "色も直して", BIZ);
  reply(t.id, "明日直します");
  earlier(t.id);
  send(t.id, "寸法は?", DEV);
  claimTask(t.id, `ai:${BIZ}`);
  assert.deepEqual([getTask(t.id)!.assigneeId, getTask(t.id)!.talk], [BIZ, null]);
});

test("担当でない AI に送った話も、その AI の答えで報告待ちになる。担当の AI には届かない。取り消すと、答えた AI の報告に戻る", () => {
  const t = reported(BIZ);
  send(t.id, "寸法は?", DEV);
  const sent = getDb().select().from(activityLog).all().filter((r) => r.taskId === t.id && r.action === "comment" && r.actor === "human").map((r) => JSON.parse(r.detail ?? "{}") as Record<string, unknown>);
  assert.deepEqual([sent.at(-1)!.to, sent.at(-1)!.cross], [DEV, undefined]);
  assert.equal(inbox(t.id, BIZ), undefined);
  reply(t.id, "90センチ", DEV);
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(getTask(t.id)!.assigneeId, BIZ);
  reviewTask(t.id, "undo", undefined, "human");
  assert.deepEqual([isReportPending(getTask(t.id)!), getTask(t.id)!.reportedBy], [true, `ai:${DEV}`]);
});

test("状態の決まり: 話で動いた物は、占有も「完了の取り消し」の後始末もしない", () => {
  const kept = takeTalk({ completedAt: OLD }, OLD);
  const base = { claimedBy: null, claimedAt: null, waitingFor: null, assigneeType: "ai" };
  const open = planTransition({ existing: { ...base, status: "done", completedAt: OLD }, next: { status: "todo" }, actor: "human", now: OLD, talking: true });
  assert.equal(open.after.reopened, false);
  const answer = planTransition({ existing: { ...base, status: "todo", talk: kept }, next: { status: "doing" }, actor: `ai:${BIZ}`, now: OLD, talking: true });
  assert.equal(answer.changes.claimedBy, undefined);
});

test("人間が置き場を変えた時も、やり直しにする。他者待ちに見せない", () => {
  const t = done({ waitingFor: null });
  getDb().run(sql`UPDATE tasks SET waiting_for = '田中さん' WHERE id = ${t.id}`);
  send(t.id, "色は?");
  assert.equal(getTask(t.id)!.waitingFor, null);
  updateTask(t.id, { status: "backlog" }, "human");
  assert.deepEqual([getTask(t.id)!.talk, getTask(t.id)!.waitingFor, getTask(t.id)!.completedAt], [null, null, null]);
  const back = done();
  getDb().run(sql`UPDATE tasks SET waiting_for = '田中さん', due_date = '2026-01-04' WHERE id = ${back.id}`);
  send(back.id, "色は?");
  reply(back.id, "白です");
  reviewTask(back.id, "approve", undefined, "human");
  assert.deepEqual([getTask(back.id)!.waitingFor, getTask(back.id)!.dueDate], ["田中さん", "2026-01-04"], "閉じたら、元の欄に戻す");
});

test("話の途中で Archive する・取り下げる: 元の完了の記録のまま片付ける", () => {
  const a = done();
  send(a.id, "色は?");
  updateTask(a.id, { status: "archived" }, "human");
  assert.deepEqual([getTask(a.id)!.status, getTask(a.id)!.completedAt, getTask(a.id)!.talk], ["archived", OLD, null]);
  const b = done();
  send(b.id, "色は?");
  reply(b.id, "白です");
  reviewTask(b.id, "withdraw", undefined, "human");
  assert.deepEqual([getTask(b.id)!.status, getTask(b.id)!.completedAt], ["archived", OLD]);
});

test("取り消し: 「完了にする」を取り消すと、答えが届いた所に戻る。もう一度選べば、また元の完了日", () => {
  const t = reported();
  send(t.id, "色は?");
  reply(t.id, "白です");
  reviewTask(t.id, "approve", undefined, "human");
  reviewTask(t.id, "undo", undefined, "human");
  assert.deepEqual([isReportPending(getTask(t.id)!), getTask(t.id)!.talk?.completedAt], [true, OLD]);
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(getTask(t.id)!.completedAt, OLD);
  // チェックで閉じた物の取り消し
  const c = done();
  send(c.id, "色は?");
  updateTask(c.id, { status: "done" }, "human");
  revertStatus(c.id, "human", "done");
  assert.deepEqual([getTask(c.id)!.status, getTask(c.id)!.talk?.completedAt], ["todo", OLD]);
});

test("取り消し: 話の前に「完了にする」を選んでいても、話の途中で閉じた事だけを取り消す", () => {
  const t = reported();
  send(t.id, "色は?");
  updateTask(t.id, { status: "done" }, "human");
  revertStatus(t.id, "human", "done");
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.reportedAt, getTask(t.id)!.talk?.completedAt], ["todo", null, OLD]);
  assert.ok(inbox(t.id), "閉じた事を取り消したら、また答えを待つ");
  reply(t.id, "白です");
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(getTask(t.id)!.completedAt, OLD);
  // 前の答えを選んだ後に、また送り、待たずに閉じた物
  send(t.id, "寸法は?");
  updateTask(t.id, { status: "done" }, "human");
  revertStatus(t.id, "human", "done");
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.talk?.completedAt], ["todo", OLD]);
  updateTask(t.id, { status: "archived" }, "human");
  revertStatus(t.id, "human", "archived");
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.talk?.completedAt], ["todo", OLD]);
});

test("取り消し: 答えが届いた物を行のチェックで閉じた時は、報告待ちに戻る", () => {
  const t = reported();
  send(t.id, "色は?");
  reply(t.id, "白です");
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(getTask(t.id)!.completedAt, OLD);
  revertStatus(t.id, "human", "done");
  assert.deepEqual([isReportPending(getTask(t.id)!), getTask(t.id)!.talk?.completedAt], [true, OLD]);
});

test("取り消し: 話の答えに「自分で続ける」を選んで取り消しても、元の完了の控えと、外した日付は同じに戻る", () => {
  const t = reported();
  getDb().run(sql`UPDATE tasks SET due_date = '2026-01-04' WHERE id = ${t.id}`);
  send(t.id, "色は?");
  reply(t.id, "白です");
  reviewTask(t.id, "takeover", undefined, "human");
  assert.deepEqual([getTask(t.id)!.talk, getTask(t.id)!.dueDate], [null, "2026-01-04"]);
  reviewTask(t.id, "undo", undefined, "human");
  assert.deepEqual([isReportPending(getTask(t.id)!), getTask(t.id)!.talk?.completedAt, getTask(t.id)!.dueDate], [true, OLD, null]);
  reviewTask(t.id, "approve", undefined, "human");
  assert.deepEqual([getTask(t.id)!.completedAt, getTask(t.id)!.dueDate], [OLD, "2026-01-04"]);
});

test("答えを待たずに閉じた文は、後でほかの AI に送った時も出し直さない。お礼だけなら、完了に戻る", () => {
  const t = done();
  send(t.id, "古い質問", DEV);
  updateTask(t.id, { status: "done" }, "human");
  send(t.id, "ありがとう", BIZ);
  assert.deepEqual(pendingSends(t.id).map((p) => p.to), [BIZ]);
  getDb().run(sql`INSERT INTO ai_reads (task_id, actor, at) VALUES (${t.id}, ${`ai:${BIZ}`}, '2099-01-01T00:00:00.000Z')`);
  markReadOnly(t.id, `ai:${BIZ}`);
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.completedAt], ["done", OLD]);
});

// ---- 動かさない物 ----

test("覚え書きでは戻さない。AI が自分から書いたコメントでも戻さない", () => {
  const t = reported();
  addMemo(t.id, "次は青にする");
  reply(t.id, "補足です");
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.completedAt], ["done", OLD]);
  // 話の途中の覚え書きも、話を動かさない
  send(t.id, "色は?");
  reply(t.id, "白です");
  addMemo(t.id, "白でよい");
  assert.equal(isReportPending(getTask(t.id)!), true);
});

test("話しかけていない AI が横から書いても、答えに数えない", () => {
  const t = done();
  send(t.id, "色は?", BIZ);
  reply(t.id, "別の件です", DEV);
  assert.equal(getTask(t.id)!.status, "todo");
  assert.ok(inbox(t.id));
});

test("文が断られたら、完了から戻した事も取り消す", () => {
  const t = done();
  assert.throws(() => send(t.id, "  "));
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.completedAt], ["done", OLD]);
});

test("繰り返し: 次の回があれば、今までどおり次の回に届く。この回は完了のまま、次の回は増えない", () => {
  const t = mk({ recur: "week", dueDate: "2026-12-01" });
  updateTask(t.id, { status: "done" }, "human");
  const n = all();
  assert.ok(send(t.id, "色は?")!.next);
  assert.deepEqual([getTask(t.id)!.status, all()], ["done", n]);
});

test("繰り返しの次の回を片付けた後: 話をして完了に戻しても、次の回を作り直さない", () => {
  const t = mk({ recur: "week", dueDate: "2026-12-01" });
  updateTask(t.id, { status: "done" }, "human");
  const next = listTasks({}).find((x) => x.id !== t.id)!;
  updateTask(next.id, { status: "archived" }, "human");
  const n = all();
  send(t.id, "色は?");
  reply(t.id, "白です");
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(all(), n);
  assert.equal(getTask(t.id)!.status, "done");
  send(t.id, "寸法は?");
  reply(t.id, "90センチ");
  reviewTask(t.id, "withdraw", undefined, "human");
  assert.deepEqual([getTask(t.id)!.status, all()], ["archived", n], "取り下げても、次の回を作らない");
});

// ---- 質問 ----

test("AI が話の途中で質問した時: 答えると話に戻り、元の完了の控えは残る。完了の前の答えや差し戻しは、出し直さない", () => {
  const t = mk({ assigneeType: "ai", assigneeId: BIZ });
  claimTask(t.id, `ai:${BIZ}`);
  completeTask(t.id, REPORT, `ai:${BIZ}`);
  reviewTask(t.id, "reject", "やり直して", "human");
  claimTask(t.id, `ai:${BIZ}`);
  completeTask(t.id, REPORT, `ai:${BIZ}`);
  reviewTask(t.id, "approve", undefined, "human");
  send(t.id, "色も見て");
  assert.equal(listRejectedOpen().length, 0);
  assert.equal(listAnswered().length, 0);
  const q = askQuestion(t.id, "何の話か: 棚の色です。どちらにしますか?", ["白", "青"], `ai:${BIZ}`);
  assert.equal(getTask(t.id)!.status, "waiting");
  assert.ok(getTask(t.id)!.talk);
  answerQuestion(q.id, "白", "human");
  assert.ok(getTask(t.id)!.talk, "答えただけでは、やり直しにしない");
  assert.equal(listAnswered().length, 1, "今の話の答えは届く");
  reply(t.id, "白にします");
  assert.equal(isReportPending(getTask(t.id)!), true);
});

test("完了する前に、返されずに残っていた差し戻しと答えは、話を始めても出し直さない", () => {
  const t = mk({ assigneeType: "ai", assigneeId: BIZ });
  claimTask(t.id, `ai:${BIZ}`);
  completeTask(t.id, REPORT, `ai:${BIZ}`);
  reviewTask(t.id, "reject", "やり直して", "human");
  assert.equal(listRejectedOpen().length, 1);
  updateTask(t.id, { status: "done" }, "human");
  send(t.id, "色は?");
  assert.equal(listRejectedOpen().length, 0);
  const a = mk({ assigneeType: "ai", assigneeId: BIZ });
  claimTask(a.id, `ai:${BIZ}`);
  answerQuestion(askQuestion(a.id, "何の話か: 棚の色です。どちらにしますか?", ["白", "青"], `ai:${BIZ}`).id, "白", "human");
  assert.equal(listAnswered().length, 1);
  updateTask(a.id, { status: "done" }, "human");
  earlier(a.id);
  send(a.id, "寸法は?");
  assert.equal(listAnswered().length, 0);
});

test("話の途中の質問に「自分でやる」と答えた時・人間が作業中にした時は、人間のやり直しになる", () => {
  const t = done({ dueDate: "2026-01-04" });
  send(t.id, "色も直せる?");
  answerQuestion(askQuestion(t.id, "何の話か: 棚の色です。どちらにしますか?", ["AI がやる", "自分でやる"], `ai:${BIZ}`).id, "自分でやる", "human");
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.assigneeType, getTask(t.id)!.talk, getTask(t.id)!.dueDate], ["todo", "human", null, "2026-01-04"]);
  const w = done();
  send(w.id, "色は?");
  askQuestion(w.id, "何の話か: 棚の色です。どちらにしますか?", ["白", "青"], `ai:${BIZ}`);
  updateTask(w.id, { status: "doing" }, "human");
  assert.deepEqual([getTask(w.id)!.status, getTask(w.id)!.talk], ["doing", null]);
});

// ---- 集計・前提・計画 ----

test("済んだ物を、残っている物に数え直さない: 今日の案・今日やる・今夜の順番・日付なしの下書き・先の回・下調べ・もの", () => {
  const today = todayStr();
  const parent = mk({ title: "棚の計画" });
  const child = mk({ title: "測る", parentId: parent.id, estimateMin: 60, dueDate: today, priority: 0 });
  setToday(child.id, true, "human");
  updateTask(child.id, { status: "done" }, "human");
  const week = mk({ title: "週の掃除", recur: "week", dueDate: today, timeBlockStart: `${today}T10:00` });
  updateTask(week.id, { status: "done" }, "human");
  updateTask(listTasks({}).find((x) => x.recurFrom === week.id)!.id, { status: "archived" }, "human");
  const look = () => {
    const o = threeOverview(today, false).suggestion;
    const ids = [...(o?.picks ?? []), ...(o?.more ?? []), ...(o?.rest ?? [])].map((p) => p.taskId);
    return {
      suggested: ids.includes(child.id) || ids.includes(week.id),
      left: estimateTotal(todayTasks()),
      tonight: eveningPool().ready.map((p) => p.task.title),
      triage: triageTargets().map((x) => x.task.title),
      ahead: projectRecurrences(today, "2099-01-01").length,
      stalled: stalledTasks().map((s) => s.task.title),
    };
  };
  const before = look();
  assert.deepEqual([before.suggested, before.left.open, before.tonight, before.ahead], [false, 0, ["棚の計画"], 0]);
  send(child.id, "何センチ?");
  send(week.id, "次はいつ?");
  assert.deepEqual(look(), before);
  // 前の日の3つの、済みの数
  const next = new Date(Date.now() + 86_400_000).toLocaleDateString("sv-SE");
  decideDay(today, [{ taskId: child.id, title: "測る" }]);
  assert.deepEqual([threeOverview(next, false).yesterday?.picked, threeOverview(next, false).yesterday?.done], [1, 1]);
  assert.deepEqual(themeCounts([{ ...getTask(child.id)!, todayTheme: "家" }]), { 家: { total: 1, done: 1 } });
  assert.equal(refState(getTask(child.id)!, today).label, "AIの番");
});

test("集計: 話の間も、閉じた後も、完了の数・報告を選んだ数は変わらない", () => {
  const t = reported();
  getDb().run(sql`UPDATE tasks SET completed_at = ${new Date(Date.now() - 86_400_000).toISOString()} WHERE id = ${t.id}`);
  const at = getTask(t.id)!.completedAt;
  const read = () => {
    const s = computeStats({ includePrivate: true });
    const k = s.kpis;
    return JSON.stringify([s.daily, k.completedThisWeek, k.completedPrevWeek, k.aiShare30d, k.reviewApproved30d, k.reviewRejected30d, k.reviewAvgHours30d, s.replies.now.reports]);
  };
  const before = read();
  send(t.id, "色は?");
  assert.equal(read(), before, "送った後");
  reply(t.id, "白です");
  assert.equal(read(), before, "答えの後");
  reviewTask(t.id, "reject", "寸法は?", "human");
  reply(t.id, "90センチ");
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(read(), before, "閉じた後");
  reviewTask(t.id, "undo", undefined, "human");
  assert.equal(read(), before, "取り消した後");
  reviewTask(t.id, "approve", undefined, "human");
  assert.equal(getTask(t.id)!.completedAt, at);
});

test("前提と計画: 話の間も、済んだタスクとして数える", () => {
  const parent = mk({ title: "棚の計画" });
  const first = mk({ title: "測る", parentId: parent.id });
  const second = mk({ title: "切る", parentId: parent.id });
  setPrerequisites(second.id, [first.id], "human");
  updateTask(first.id, { status: "done" }, "human");
  old(first.id);
  const look = () => {
    const p = runningPlans().find((x) => x.key === parent.id)!;
    return [p.total, p.done, p.next?.title, openPrerequisiteMap().has(second.id), waitingItems([second.id]).size];
  };
  assert.deepEqual(look(), [2, 1, "切る", false, 0]);
  send(first.id, "何センチ?");
  assert.deepEqual(look(), [2, 1, "切る", false, 0]);
  reply(first.id, "90センチ");
  assert.deepEqual(look(), [2, 1, "切る", false, 0]);
});

test("済んだ物のまま扱う: 下調べ・再開の一言・もの・こと・人・おすすめ・相談の文・親の止まり", () => {
  const long = new Date(Date.now() - 20 * 86_400_000).toISOString();
  // 下調べ: 済んだ下調べに話しかけても、新しい下調べを頼める
  const trip = mk({ title: "旅の支度", project: "tabi", dueDate: "2026-01-04" });
  const { child } = requestPrep(trip.id, undefined, "human", BIZ)!;
  updateTask(child.id, { status: "done" }, "human");
  send(child.id, "色は?");
  assert.equal(todayPrepOf({ id: trip.id, todayAt: "2099-01-01T00:00:00.000Z" }), null, "前に済んだ下調べを、今日の準備に出さない");
  // 子が話の途中でも、親は「子を待っている」に数えない
  getDb().run(sql`UPDATE activity_log SET created_at = ${long} WHERE task_id = ${trip.id}`);
  getDb().run(sql`UPDATE tasks SET created_at = ${long}, updated_at = ${long} WHERE id = ${trip.id}`);
  assert.deepEqual(stalledTasks().map((s) => [s.task.title, s.turn]), [["旅の支度", "human"]], "済んだ下調べを待っている事にしない");
  assert.match(consultText({ task: trip as never, children: [getTask(child.id)!] as never }), /1\/1[\s\S]*\[x\]/);
  assert.equal(requestPrep(trip.id, undefined, "human", BIZ)!.created, true);
  // 再開の一言
  const shelf = done({ title: "棚を塗る", project: "tana" });
  getDb().run(sql`UPDATE activity_log SET created_at = ${long}`);
  const item = addItem({ name: "棚" }, "human");
  linkTask(shelf.id, item.id, "human");
  send(shelf.id, "色は?");
  getDb().run(sql`UPDATE activity_log SET created_at = ${long}`);
  getDb().run(sql`UPDATE tasks SET created_at = ${long}, updated_at = ${long}`);
  assert.deepEqual(resumeNoteCandidates("tana"), []);
  // もの・こと・人のカード
  assert.deepEqual(itemDetail(item.id, todayStr())!.tasks.map((x) => [x.status, x.completedOn]), [["done", "2026-01-05"]]);
  // おすすめの材料(1年前の今ごろ)
  assert.deepEqual(suggestionContext("2027-01-05", new Date("2027-01-05T03:00:00.000Z")).lastYear.map((x) => x.title), ["棚を塗る"]);
});

test("止まった作業・AI の順番待ち・秘書の「止まっている物」には出さない。長く待っても、担当は外れない", () => {
  const t = reported();
  getDb().run(sql`UPDATE tasks SET assignee_id = NULL WHERE id = ${t.id}`);
  send(t.id, "色は?");
  getDb().run(sql`UPDATE activity_log SET created_at = '2026-01-06T00:00:00.000Z'`);
  getDb().run(sql`UPDATE tasks SET created_at = '2026-01-01T00:00:00.000Z', updated_at = '2026-01-06T00:00:00.000Z' WHERE id = ${t.id}`);
  assert.equal(queueLengthOf(listTasks({ assigneeType: "ai", statuses: ["todo"] })), 0);
  assert.equal(staleTasks().filter((s) => s.task.id === t.id).length, 0);
  assert.equal(stalledTasks().filter((s) => s.task.id === t.id).length, 0);
  getDb().run(sql`UPDATE tasks SET assignee_id = ${BIZ}, due_date = '2026-01-04' WHERE id = ${t.id}`);
  assert.equal(staleTasks().filter((s) => s.task.id === t.id).length, 0, "名指しの担当がいても、締切が過ぎても");
  assert.equal(stalledTasks().filter((s) => s.task.id === t.id).length, 0);
  getDb().run(sql`UPDATE tasks SET assignee_id = NULL, due_date = NULL WHERE id = ${t.id}`);
  assert.equal(sessionView(`ai:${DEV}`).buckets.delegatedTodo.filter((v) => v.id === t.id).length, 0, "ほかの AI の「着手できる委任」に出ない");
});

// ---- 画面に渡す物 ----

test("画面: 送る前は「完了から戻る」、話の途中は「答える」と出す。1行には元の完了日を添える", () => {
  const t = done();
  assert.equal(sendCase(getTask(t.id)!, { to: BIZ }), "done");
  send(t.id, "色は?");
  const row = getTask(t.id)!;
  assert.equal(sendCase(row, { to: BIZ }), "talk");
  assert.equal(sendInfo(row).ai, BIZ);
  assert.deepEqual(sendInfo(row).waiting.map((w) => w.ai), [BIZ]);
  assert.equal(talkLine(row.talk!, (at) => at.slice(5, 10)), "完了した後のやり取りです。終わったら、完了にしてください(完了した日は 01-05 のままです)");
});

test("記録: 話で動いた物には印を付け、完了の履歴と見分けられる", () => {
  const t = reported();
  send(t.id, "色は?");
  reply(t.id, "白です");
  reviewTask(t.id, "approve", undefined, "human");
  const rows = getDb().select().from(activityLog).all().filter((r) => r.taskId === t.id).map((r) => ({ ...r, d: JSON.parse(r.detail ?? "{}") as Record<string, unknown> }));
  assert.deepEqual(rows.filter((r) => r.action === "status_change" && r.d.reason === "talk").map((r) => [r.actor, r.d.from, r.d.to]), [["human", "done", "todo"], [`ai:${BIZ}`, "todo", "doing"]]);
  assert.equal(rows.findLast((r) => r.action === "review")!.d.talk, true);
  const answer = rows.findLast((r) => r.action === "comment" && r.actor === `ai:${BIZ}`)!;
  assert.deepEqual([answer.d.text, answer.d.kind, answer.d.talk], ["白です", "report", true]);
});

test("控えが壊れていても、読めずに止まらない", () => {
  assert.equal(readTalk("{"), null);
  assert.equal(readTalk('{"completedAt":"x"}'), null);
  assert.equal(readTalk(null), null);
});
