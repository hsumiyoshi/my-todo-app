/**
 * #1825: Claude アプリの音声モードで話す時の道具。短い一覧・声で決める3つ・新しいタスクの案・終わりのまとめと、
 * 秘書の窓のカード・「戻す」を確かめる。画面の側は scripts/e2e/lv1825.mjs
 */
import "./setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as postUndo } from "../app/api/live/acts/[id]/route";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { chatView, conversationForTurn, taskFromProposal } from "../lib/chat/store";
import { getDb } from "../lib/db";
import { type LiveInput, liveDo, undoAct } from "../lib/live/acts";
import { talkDigest } from "../lib/live/digest";
import { liveStart, liveTask } from "../lib/live/list";
import { registerLiveTools } from "../lib/live/mcp";
import { LIVE_HOURS, LIVE_TODAY, sayText, sayTitle, talkKey, talkStart } from "../lib/live/rules";
import { endTalk } from "../lib/live/talks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { addComment, claimTask, completeTask, createTask, getTask, getTaskActivity, updateTask } from "../lib/tasks";
import { clearTodayNos, setToday, toggleTodayNo } from "../lib/todayMark";
import { isTodayOn, todayKey } from "../lib/todayMarkRules";

const DUET = "ai:VoiceTalk";
const NOW = new Date(2031, 1, 3, 10, 0, 0);
const KEY = talkKey(new Date(2031, 1, 3, 9, 50, 0));
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

function reset() {
  const db = getDb();
  for (const t of ["live_acts", "live_talks", "chat_proposals", "chat_messages", "chat_conversations", "questions", "activity_log", "tasks"]) db.run(sql.raw(`DELETE FROM ${t}`));
}
const say = (over: Partial<LiveInput>) => liveDo({ talk: KEY, what: "today_on", said: "それ、お願い", ...over }, DUET, NOW);
const items = () => chatView().conversation?.items ?? [];
const cards = () => items().flatMap((i) => (i.kind === "talk" ? [i] : []));
const acts = () => cards().flatMap((c) => c.acts);
const memos = (id: string) => getTaskActivity(id).filter((a) => a.action === "memo").length;

// ---- 読む ----

test("題名: 頭の計画名と、お金の額を外し、長い題名は短くする", () => {
  assert.equal(sayTitle("【庭の計画】【春】 棚を直す"), "棚を直す");
  assert.equal(sayTitle("【庭の計画】"), "【庭の計画】");
  assert.equal(sayTitle("部品の代金 12,300円を払う"), "部品の代金 (金額)を払う");
  assert.equal(sayTitle("部品に¥5,000 と 3万円と12ドル"), "部品に(金額) と (金額)と(金額)");
  assert.equal(sayTitle("3日の会議を2件準備する"), "3日の会議を2件準備する");
  const long = sayTitle("あ".repeat(60));
  assert.deepEqual([Array.from(long).length, long.endsWith("…")], [40, true]);
  assert.equal(sayTitle("い".repeat(40)), "い".repeat(40));
});

test("説明: 書式の記号・リンク・コードを外して、1続きの文にする", () => {
  assert.equal(sayText("## 目的\n- **棚**を[直す](https://example.com/a)\n1. `ねじ`を買う\n```\ncode\n```\nhttps://example.com/x 済み"), "目的 棚を直す ねじを買う 済み");
  assert.equal(sayText("|a|b|\n|---|---|\n|c|d|"), "a b c d");
  assert.equal(Array.from(sayText("う".repeat(500))).length, 300);
});

test("印: 始めた時刻が入り、6時間を過ぎた物・先の時刻・形の違う物は使えない", () => {
  assert.equal(talkStart(talkKey(NOW), NOW)?.getTime(), NOW.getTime());
  assert.ok(talkStart(talkKey(NOW), later(LIVE_HOURS * 60)));
  assert.equal(talkStart(talkKey(NOW), later(LIVE_HOURS * 60 + 1)), null);
  assert.equal(talkStart(talkKey(later(1)), NOW), null);
  for (const bad of ["", "t", "abc", `${talkKey(NOW)} `, "t!!!!!!!!"]) assert.equal(talkStart(bad, NOW), null, bad);
});

test("一覧: 今日の物を、締切を過ぎた物から急ぐ順に。答え待ちも、短い形で返す", () => {
  reset();
  const today = todayKey(NOW);
  const a = createTask({ title: "【庭の計画】棚を直す", status: "todo", description: "長い説明".repeat(100) }, "human");
  setToday(a.id, true, "human", NOW);
  updateTask(a.id, { scheduledDate: today, timeBlockStart: `${today}T15:00:00`, timeBlockEnd: `${today}T15:30:00` }, "human");
  const late = createTask({ title: "本を返す", status: "todo", dueDate: "2031-02-01" }, "human");
  const due = createTask({ title: "代金 4,000円を払う", status: "todo", dueDate: today }, "human");
  // 今日やるに入れた物は、締切の中でも先に言う。同じ物は1回だけ
  const both = createTask({ title: "窓を拭く", status: "todo", dueDate: today }, "human");
  setToday(both.id, true, "human", later(1));
  createTask({ title: "先の締切", status: "todo", dueDate: "2031-02-04" }, "human");
  // 予定日を過ぎた物(毎週の物も同じ)と、今日やるの印だけの物
  const weekly = createTask({ title: "床を磨く", status: "todo", scheduledDate: "2031-02-02", recur: "week" }, "human");
  const only = createTask({ title: "花を植える", status: "todo" }, "human");
  setToday(only.id, true, "human", later(2));
  createTask({ title: "AI の締切", status: "todo", dueDate: today, assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  const q = createTask({ title: "色を決める", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  claimTask(q.id, "ai:claude-code:app-dev");
  askQuestion(q.id, "何色にしますか", ["赤", "青"], "ai:claude-code:app-dev");
  const v = liveStart(NOW);
  assert.equal(talkStart(v.talk, NOW)?.getTime(), NOW.getTime());
  assert.match(v.now, /^2031-02-03\(月\) \d\d:00$/);
  assert.deepEqual(v.today, {
    counts: { all: 6, overdue: 1, dueToday: 2, planned: 2, marked: 1, done: 0 },
    overdue: [{ seq: late.seq, say: "本を返す", due: "2月1日(過ぎた)" }],
    dueToday: [
      { seq: both.seq, say: "窓を拭く", due: "今日" },
      { seq: due.seq, say: "代金 (金額)を払う", due: "今日" },
    ],
    planned: [
      { seq: a.seq, say: "棚を直す", time: "15:00" },
      { seq: weekly.seq, say: "床を磨く", planned: "2月2日(過ぎた)" },
    ],
    marked: [{ seq: only.seq, say: "花を植える" }],
  });
  assert.deepEqual(Object.keys(v.today), ["counts", "overdue", "dueToday", "planned", "marked"], "件数と、締切を過ぎた物が先頭");
  assert.deepEqual([v.answers.questions, v.answers.first], [1, [{ seq: q.seq, say: "色を決める" }]]);
  assert.ok(!JSON.stringify(v).includes("長い説明"));
  // 読むだけ。会話の行も、窓の話も作らない
  assert.equal(getDb().get<{ n: number }>(sql`SELECT (SELECT count(*) FROM live_talks) + (SELECT count(*) FROM chat_conversations) AS n`)!.n, 0);
  reset();
});

test("一覧: 多い時は40件まで。急ぐ物から残し、残りの数を言う。20件でも7千字に収まる", () => {
  reset();
  const many = (n: number, extra: object) => {
    for (let i = 0; i < n; i++) createTask({ title: `${i}番目の、題名がとても長いので途中で切れるはずのタスクを片付ける${"る".repeat(40)}`, status: "todo", ...extra }, "human");
  };
  many(20, { scheduledDate: "2031-02-03" });
  assert.ok(JSON.stringify(liveStart(NOW)).length < 7000, String(JSON.stringify(liveStart(NOW)).length));
  many(LIVE_TODAY - 10, { dueDate: "2031-02-02" });
  const { today } = liveStart(NOW);
  assert.deepEqual([today.counts.all, today.more, today.overdue?.length, today.planned?.length, today.marked], [LIVE_TODAY + 10, 10, LIVE_TODAY - 10, 10, undefined]);
  reset();
});

test("1件: 目的・説明の頭・手順・待っている質問・最後の報告を短く返す", () => {
  reset();
  const t = createTask({ title: "棚を直す", status: "todo", description: `**棚**がぐらつく。${"あ".repeat(500)}`, steps: ["ねじを買う", "締める"], dueDate: "2031-02-05", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  claimTask(t.id, "ai:claude-code:app-dev");
  askQuestion(t.id, "**何の話か**: 棚の件です。\n\nどの色にしますか?", ["白", "黒"], "ai:claude-code:app-dev");
  const v = liveTask(t.seq!);
  assert.deepEqual([v.say, v.who, v.due, v.steps], ["棚を直す", "AI の担当", "2月5日", ["ねじを買う", "締める"]]);
  assert.ok(v.about.startsWith("棚がぐらつく。") && Array.from(v.about).length === 300);
  assert.deepEqual(v.question, { ask: "どの色にしますか?", options: ["白", "黒"], about: "何の話か: 棚の件です。 どの色にしますか?" });
  assert.equal(v.report, null);
  const r = createTask({ title: "壁を塗る", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  claimTask(r.id, "ai:claude-code:app-dev");
  completeTask(r.id, "壁を塗り終えた報告です。\n\n## あなたの分\nありません", "ai:claude-code:app-dev");
  addComment(r.id, "乾くまで待ちます", "ai:claude-code:app-dev");
  assert.equal(liveTask(r.seq!).report, "壁を塗り終えた報告です。");
  // 答えた質問は、待っている質問として読まない
  answerQuestion(getDb().get<{ id: number }>(sql`SELECT id FROM questions`)!.id, "白", "human");
  assert.equal(liveTask(t.seq!).question, null);
  assert.throws(() => liveTask(99999), /見つかりません/);
  reset();
});

// ---- 声で決める ----

test("決める: 印の違う会話・無い番号・言葉の無い物・作業のセッションは断り、何も残さない", () => {
  reset();
  const t = createTask({ title: "棚を直す", status: "todo" }, "human");
  assert.throws(() => say({ seq: t.seq!, talk: "t000000" }), /live_start をもう一度/);
  assert.throws(() => say({ seq: 99999 }), /見つかりません/);
  assert.throws(() => say({}), /seq/);
  assert.throws(() => say({ seq: t.seq!, said: "  " }), /said/);
  assert.throws(() => say({ seq: t.seq!, said: "あ".repeat(201) }), /200字/);
  assert.throws(() => liveDo({ talk: KEY, what: "today_on", seq: t.seq!, said: "お願い" }, "ai:claude-code:app-dev", NOW), /声の会話だけ/);
  assert.throws(() => endTalk({ talk: KEY, decided: ["a"] }, "ai:claude-code:app-dev", NOW), /声の会話だけ/);
  assert.equal(isTodayOn(getTask(t.id)!, todayKey(NOW)), false);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM live_talks`)!.n, 0);
  reset();
});

test("決める: 今日やるに入れる・外す。戻すと前の形になり、2回押しても1回だけ", () => {
  reset();
  const t = createTask({ title: "本を返す", status: "todo" }, "human");
  // 題名に同じ番号が入った、別の急ぎのタスク。番号の合う方だけに当てる
  const other = createTask({ title: `#${t.seq} の後でやる ${t.seq}`, status: "todo", priority: 0 }, "human");
  const on = () => isTodayOn(getTask(t.id)!, todayKey(NOW));
  assert.match(say({ seq: t.seq!, said: "本を返すのは今日やる" }), /「本を返す」を今日やるに入れました。秘書の窓の「戻す」/);
  assert.deepEqual([on(), isTodayOn(getTask(other.id)!, todayKey(NOW))], [true, false]);
  const first = acts()[0];
  assert.deepEqual({ ...first, id: 0 }, { id: 0, taskId: t.id, text: "「本を返す」を今日やるに入れました", said: "本を返すのは今日やる", undone: false, canUndo: true, open: true });
  assert.match(say({ seq: t.seq! }), /もうその形/);
  assert.equal(acts().length, 1);
  assert.equal(undoAct(first.id, NOW).undone, true);
  assert.equal(on(), false);
  say({ seq: t.seq! });
  assert.equal(undoAct(first.id, NOW).undone, true);
  assert.equal(on(), true);
  assert.match(say({ seq: t.seq!, what: "today_off" }), /今日やるから外しました/);
  assert.equal(on(), false);
  undoAct(acts()[2].id, NOW);
  assert.equal(on(), true);
  assert.deepEqual(acts().map((a) => a.undone), [true, false, true]);
  // その日だけの物なので、日が替わったら戻さない
  say({ seq: t.seq!, what: "today_off" });
  assert.throws(() => undoAct(acts()[3].id, later(24 * 60)), /日が替わった/);
  for (const bad of [0, "1", undefined, NaN]) assert.throws(() => undoAct(bad), /見つかりません/);
  reset();
});

test("決める: 番号の付いた物を外して戻すと、元の番号と並びに戻る", () => {
  reset();
  const list = ["一", "二", "三"].map((s) => createTask({ title: s, status: "todo" }, "human"));
  for (const t of list) {
    setToday(t.id, true, "human", NOW);
    toggleTodayNo(t.id, "human", NOW);
  }
  const nos = () => list.map((t) => getTask(t.id)!.todayNo);
  const was = getTask(list[1].id)!;
  say({ seq: list[1].seq!, what: "today_off" });
  assert.deepEqual(nos(), [1, null, 2]);
  undoAct(acts()[0].id, later(2));
  assert.deepEqual(nos(), [1, 2, 3]);
  const back = getTask(list[1].id)!;
  assert.deepEqual([back.todayAt, back.todayBy, back.todayPrev], [was.todayAt, was.todayBy, was.todayPrev]);
  // その間に番号が減っていたら、いちばん後ろに付く
  say({ seq: list[2].seq!, what: "today_off" });
  clearTodayNos("human", NOW);
  undoAct(acts()[1].id, later(3));
  assert.deepEqual(nos(), [null, null, 1]);
  // 画面で付け直した後に戻しても、付け直した形のまま
  say({ seq: list[0].seq!, what: "today_off" });
  setToday(list[0].id, true, "human", later(4));
  undoAct(acts()[2].id, later(5));
  assert.deepEqual([nos()[0], getTask(list[0].id)!.todayAt], [null, later(4).toISOString()]);
  reset();
});

test("決める: メモを足す。戻すと、足したメモだけが消える", () => {
  reset();
  const t = createTask({ title: "種を買う", status: "todo" }, "human");
  say({ seq: t.seq!, what: "memo", text: "前からの覚え" });
  assert.match(say({ seq: t.seq!, what: "memo", text: " 赤い花を選ぶ " }), /メモを足しました: 赤い花を選ぶ/);
  assert.equal(memos(t.id), 2);
  undoAct(acts()[1].id);
  assert.equal(memos(t.id), 1);
  assert.ok(JSON.stringify(getTaskActivity(t.id)).includes("前からの覚え"));
  assert.throws(() => say({ seq: t.seq!, what: "memo", text: " " }), /中身/);
  assert.throws(() => say({ seq: t.seq!, what: "memo", text: "長".repeat(1001) }), /1000字/);
  reset();
});

test("決める: やる時刻を付ける。戻すと、前の日・時刻・見積もり・締切に戻る", () => {
  reset();
  const t = createTask({ title: "庭の水やり", status: "todo", dueDate: "2031-02-04" }, "human");
  updateTask(t.id, { scheduledDate: "2031-02-01", estimateMin: 45 }, "human");
  // 締切より後の日にすると、締切も動く(#1021)。動いた事を声でも言い、戻すと締切も戻る
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-05 15:00" }), /15:00.*締切も2月5日に動きました/);
  const at = getTask(t.id)!;
  assert.deepEqual([at.scheduledDate, at.timeBlockStart, at.timeBlockEnd, at.dueDate], ["2031-02-05", "2031-02-05T15:00:00", "2031-02-05T15:45:00", "2031-02-05"]);
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-05 15:00" }), /もうその形/);
  undoAct(acts()[0].id);
  const back = getTask(t.id)!;
  assert.deepEqual([back.scheduledDate, back.timeBlockStart, back.timeBlockEnd, back.estimateMin, back.dueDate], ["2031-02-01", null, null, 45, "2031-02-04"]);
  assert.ok(!say({ seq: t.seq!, what: "time", text: "2031-02-04 15:00-17:00" }).includes("締切も"));
  // 始まりが同じでも、終わりが違えば当てる
  say({ seq: t.seq!, what: "time", text: "2031-02-04 15:00-16:00" });
  assert.equal(getTask(t.id)!.timeBlockEnd, "2031-02-04T16:00:00");
  // 後の変更が残っている間は、前の変更を先に戻せない
  assert.throws(() => undoAct(acts()[1].id), /この後に/);
  undoAct(acts()[2].id);
  assert.equal(getTask(t.id)!.timeBlockEnd, "2031-02-04T17:00:00");
  undoAct(acts()[1].id);
  assert.equal(getTask(t.id)!.estimateMin, 45);
  for (const text of ["15:00", "2031-02-05x", "明日の3時", ""]) assert.throws(() => say({ seq: t.seq!, what: "time", text }), /「/, text);
  // 過ぎた日は断る(年末に「1月4日」と言われた時の、年の取り違え)。今日はよい
  for (const text of ["2030-02-05", "2031-02-02 15:00"]) assert.throws(() => say({ seq: t.seq!, what: "time", text }), /過ぎた日/, text);
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-03 15:00" }), /2\/3 15:00/);
  updateTask(t.id, { status: "archived" }, "human");
  assert.throws(() => say({ seq: t.seq!, what: "time", text: "2031-02-05 15:00" }), /済んだタスク/);
  reset();
});

test("決める: 日だけでもよい。前の時刻は新しい日へ移り、戻すと元の日に戻る", () => {
  reset();
  const t = createTask({ title: "苗を植える", status: "todo" }, "human");
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-06" }), /「苗を植える」の予定日を 2\/6 にしました。秘書/);
  assert.deepEqual([getTask(t.id)!.scheduledDate, getTask(t.id)!.timeBlockStart], ["2031-02-06", null]);
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-06" }), /もうその形/);
  say({ seq: t.seq!, what: "time", text: "2031-02-06 10:00-11:00" });
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-08" }), /2\/8 10:00〜11:00 にやる事に/);
  assert.equal(getTask(t.id)!.timeBlockEnd, "2031-02-08T11:00:00");
  undoAct(acts()[2].id);
  assert.deepEqual([getTask(t.id)!.scheduledDate, getTask(t.id)!.timeBlockStart], ["2031-02-06", "2031-02-06T10:00:00"]);
  undoAct(acts()[1].id);
  undoAct(acts()[0].id);
  assert.deepEqual([getTask(t.id)!.scheduledDate, getTask(t.id)!.timeBlockStart], [null, null]);
  reset();
});

// ---- AI の担当のタスク(#1846) ----

const BOT = "ai:claude-code:app-dev";
const forAi = (title: string) => createTask({ title, status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");

test("AI の担当: 報告が済んで人間を待つ物の日と時刻を変えられ、報告は残る。戻せる", () => {
  reset();
  const t = forAi("返事の文を書く");
  claimTask(t.id, BOT);
  completeTask(t.id, "**何の話か**: 返事の文。あなたの分は、ありません", BOT, { purpose: "返事を早く出すため" });
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-06" }), /予定日を 2\/6 にしました。秘書/);
  const moved = getTask(t.id)!;
  assert.deepEqual([moved.scheduledDate, moved.status, !!moved.reportedAt, moved.assigneeId], ["2031-02-06", "doing", true, "claude-code:app-dev"]);
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-06 15:00-16:00" }), /2\/6 15:00〜16:00 にやる事にしました。秘書/);
  undoAct(acts()[1].id);
  undoAct(acts()[0].id);
  const back = getTask(t.id)!;
  assert.deepEqual([back.scheduledDate, back.timeBlockStart, back.status, !!back.reportedAt], [null, null, "doing", true]);
  reset();
});

test("AI の担当: 始める前の物は、AI が始める日が変わる事も言う。今日にした時と、人間の担当では言わない", () => {
  reset();
  const t = forAi("表を作る");
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-06" }), /2\/6 にしました。AI が始めるのは、その日からです。秘書/);
  assert.equal(getTask(t.id)!.status, "todo");
  assert.ok(!say({ seq: t.seq!, what: "time", text: "2031-02-03" }).includes("AI が"));
  // 答え待ちの物は、答えるまで動かない。始める日の話はしない
  const q = forAi("色を決める");
  askQuestion(q.id, "**何の話か**: 棚の色。どちらにしますか", ["白", "黒"], BOT, { purpose: "棚を仕上げるため" });
  assert.ok(!say({ seq: q.seq!, what: "time", text: "2031-02-06" }).includes("AI が"));
  assert.equal(getTask(q.id)!.status, "waiting");
  const me = createTask({ title: "種を買う", status: "doing" }, "human");
  assert.ok(!say({ seq: me.seq!, what: "time", text: "2031-02-06" }).includes("AI "));
  updateTask(t.id, { status: "archived" }, "human");
  assert.throws(() => say({ seq: t.seq!, what: "time", text: "2031-02-07" }), /済んだタスク/);
  reset();
});

test("AI の担当: 作業中の物を先の日にすると止まる。戻すと、同じ AI の作業中に戻る", () => {
  reset();
  const t = forAi("絵を描く");
  claimTask(t.id, BOT);
  updateTask(t.id, { status: "doing" }, BOT);
  const { claimedAt } = getTask(t.id)!;
  assert.match(say({ seq: t.seq!, what: "time", text: "2031-02-06" }), /AI は作業を止めて、その日から続けます/);
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.claimedBy], ["todo", null]);
  undoAct(acts()[0].id);
  const back = getTask(t.id)!;
  assert.deepEqual([back.status, back.claimedBy, back.claimedAt, back.scheduledDate], ["doing", BOT, claimedAt, null]);
  // 止めた後に、AI がまた着手していたら、日だけを戻す
  say({ seq: t.seq!, what: "time", text: "2031-02-06" });
  claimTask(t.id, BOT);
  undoAct(acts()[1].id);
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.claimedBy, getTask(t.id)!.scheduledDate], ["todo", BOT, null]);
  // 今日にするだけなら、作業は止まらない(作業中が解けるかは、今の時計で決まる)
  updateTask(t.id, { status: "doing" }, BOT);
  const now = new Date();
  const text = `${now.toLocaleDateString("sv-SE")} 15:00`;
  assert.ok(!liveDo({ talk: talkKey(now), what: "time", seq: t.seq!, text, said: "今日の3時" }, DUET, now).includes("AI "));
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.claimedBy], ["doing", BOT]);
  reset();
});

test("人間の担当: 作業中の物を先の日にしてから戻すと、作業中に戻る。先の日に作業中だった物も、作業中のまま", () => {
  reset();
  const t = createTask({ title: "壁を塗る", status: "doing" }, "human");
  say({ seq: t.seq!, what: "time", text: "2031-02-06" });
  assert.equal(getTask(t.id)!.status, "todo");
  undoAct(acts()[0].id);
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.claimedBy, getTask(t.id)!.scheduledDate], ["doing", null, null]);
  // 先の日のまま始めていた物を今日にして、戻す(作業中が解けるかは、今の時計で決まる)
  updateTask(t.id, { scheduledDate: "2031-02-09", status: "doing" }, "human");
  const now = new Date();
  liveDo({ talk: talkKey(now), what: "time", seq: t.seq!, text: now.toLocaleDateString("sv-SE"), said: "今日にして" }, DUET, now);
  assert.equal(getTask(t.id)!.status, "doing");
  undoAct(getDb().get<{ id: number }>(sql`SELECT max(id) AS id FROM live_acts`)!.id, now);
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.scheduledDate], ["doing", "2031-02-09"]);
  reset();
});

test("AI の担当: 今日やるの印とメモも、人間の担当と同じに使える", () => {
  reset();
  const t = forAi("表を作る");
  assert.match(say({ seq: t.seq!, what: "today_on" }), /今日やるに入れました/);
  assert.match(say({ seq: t.seq!, what: "memo", text: "色は後で" }), /メモを足しました/);
  undoAct(acts()[1].id, NOW);
  undoAct(acts()[0].id, NOW);
  assert.deepEqual([memos(t.id), isTodayOn(getTask(t.id)!, todayKey(NOW))], [0, false]);
  reset();
});

test("新しいタスクは案だけ。押すとタスクになり、同じ題名は二度出さない", () => {
  reset();
  assert.match(say({ what: "card", text: "水やりの道具を買う", said: "そうだ、道具も買わなきゃ" }), /案として出しました/);
  assert.match(say({ what: "card", text: "水やりの道具を買う" }), /もう秘書の窓に/);
  assert.throws(() => say({ what: "card", text: "" }), /題名/);
  assert.throws(() => say({ what: "card", text: "あ".repeat(101) }), /100字/);
  // 案だけの会話は、カードを出さない(同じ物が2つ並ばない)
  assert.deepEqual(items().map((i) => i.kind), ["proposal"]);
  const p = items()[0];
  assert.ok(p.kind === "proposal" && p.description!.includes("そうだ、道具も買わなきゃ") && p.task === null);
  const task = taskFromProposal(p.id);
  assert.deepEqual([task.title, task.assigneeType], ["水やりの道具を買う", "human"]);
  reset();
});

// ---- まとめ ----

test("まとめ: 秘書の窓に1枚出る。呼び直すと後ろに足し、空なら書かない", () => {
  reset();
  assert.match(endTalk({ talk: KEY }, DUET, NOW), /書きませんでした/);
  assert.match(endTalk({ talk: KEY, decided: [" "] }, DUET, NOW), /書きませんでした/);
  assert.throws(() => endTalk({ talk: "x" }, DUET, NOW), /talk/);
  assert.equal(cards().length, 0);
  endTalk({ talk: KEY, decided: ["棚は白にする"], next: ["ねじの大きさを測る"] }, DUET, NOW);
  endTalk({ talk: KEY, decided: ["棚は\n黒にする"], ideas: ["花台も作る"] }, DUET, later(5));
  const [c, ...rest] = cards();
  assert.equal(rest.length, 0);
  assert.deepEqual(c.summary, { decided: ["棚は白にする", "棚は 黒にする"], ideas: ["花台も作る"], next: ["ねじの大きさを測る"] });
  assert.equal(new Date(c.startedAt).getTime(), talkStart(KEY, NOW)!.getTime());
  assert.throws(() => endTalk({ talk: KEY, decided: Array(6).fill("a") }, DUET, NOW), /5つまで/);
  assert.throws(() => endTalk({ talk: KEY, ideas: ["あ".repeat(101)] }, DUET, NOW), /100字まで/);
  reset();
});

test("窓の話が新しくなったら、カードも新しい話へ移る", () => {
  reset();
  const t = createTask({ title: "棚を直す", status: "todo" }, "human");
  const past = later(-600).toISOString();
  const old = getDb().get<{ id: number }>(sql`INSERT INTO chat_conversations (started_at, last_at) VALUES (${past}, ${past}) RETURNING id`)!.id;
  getDb().run(sql`INSERT INTO chat_messages (conversation_id, role, content, text, created_at) VALUES (${old}, 'user', '[]', '前の話', ${past})`);
  say({ seq: t.seq! });
  assert.equal(items().length, 2);
  // 声の会話の後、窓で次に話しかけた時に、話が新しくなる
  const next = conversationForTurn(later(1));
  assert.notEqual(next.id, old);
  assert.equal(cards().length, 1);
  // 窓で話した後に閉じた話でも、続きを声で決めたら、今の話に出る
  getDb().run(sql`UPDATE live_talks SET conversation_id = ${old}`);
  assert.equal(cards().length, 0);
  liveDo({ talk: KEY, what: "memo", seq: t.seq!, text: "白がいい", said: "白がいいな" }, DUET, later(3));
  assert.deepEqual(acts().map((a) => a.said), ["それ、お願い", "白がいいな"]);
  reset();
});

test("秘書にも伝わる: まとめと変えた物。戻した物は入れない", () => {
  reset();
  assert.deepEqual(talkDigest("2031-01-01"), []);
  const t = createTask({ title: "棚を直す", status: "todo" }, "human");
  say({ seq: t.seq! });
  say({ seq: t.seq!, what: "memo", text: "白がいい" });
  undoAct(acts()[0].id, NOW);
  endTalk({ talk: KEY, decided: ["棚は白にする"] }, DUET, later(5));
  const [line, ...rest] = talkDigest("2031-01-01");
  assert.equal(rest.length, 0);
  assert.match(line, /Claude アプリの AI と話した.*決まった事: 棚は白にする。変えた物: 「棚を直す」にメモを足しました: 白がいい$/);
  assert.deepEqual(talkDigest("2031-03-01"), []);
  reset();
});

// ---- 口 ----

test("戻す口: 人間だけ。AI は 403、鍵なしは 401、無い番号は 400", async () => {
  reset();
  const t = createTask({ title: "棚を直す", status: "todo" }, "human");
  liveDo({ talk: talkKey(new Date()), what: "today_on", seq: t.seq!, said: "今日やる" }, DUET);
  const id = acts()[0].id;
  const call = (n: unknown, headers: Record<string, string>) => postUndo(new NextRequest("http://x/api/live/acts/1", { method: "POST", headers }), { params: Promise.resolve({ id: String(n) }) });
  process.env.APP_PASSWORD = "pw-live1825";
  process.env.API_TOKEN = "tok-live1825";
  try {
    assert.equal((await call(id, {})).status, 401);
    assert.equal((await call(id, { authorization: "Bearer tok-live1825", "x-actor-id": "VoiceTalk" })).status, 403);
    const me = { cookie: `${SESSION_COOKIE}=${issueSession()}` };
    assert.equal((await call(0, me)).status, 400);
    const ok = await call(id, me);
    assert.deepEqual([ok.status, ((await ok.json()) as { act: { undone: boolean } }).act.undone], [200, true]);
  } finally {
    delete process.env.APP_PASSWORD;
    delete process.env.API_TOKEN;
  }
  assert.equal(isTodayOn(getTask(t.id)!, todayKey(new Date())), false);
  reset();
});

test("道具: 5つを登録し、読むだけの2つと、戻せない事をする1つに印を付ける。断る時は訳を返す", async () => {
  reset();
  const tools = new Map<string, (i: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  const read: string[] = [];
  const risky: string[] = [];
  const server = {
    registerTool: (name: string, meta: { annotations: { readOnlyHint: boolean; destructiveHint?: boolean } }, fn: never) => {
      tools.set(name, fn);
      if (meta.annotations.readOnlyHint) read.push(name);
      if (meta.annotations.destructiveHint) risky.push(name);
    },
  };
  registerLiveTools(server as never, { actor: () => DUET, writer: () => DUET });
  assert.deepEqual([...tools.keys()], ["live_start", "live_task", "live_do", "live_yes", "live_end"]);
  assert.deepEqual([read, risky], [["live_start", "live_task"], ["live_yes"]]);
  const t = createTask({ title: "棚を直す", status: "todo" }, "human");
  const start = JSON.parse((await tools.get("live_start")!({})).content[0].text) as { talk: string; rules: string[] };
  assert.ok(start.rules.length >= 8);
  // 始めた事だけを残す(時刻と名前)。まとめが出ない時に、道具が使われたかを見分けるため
  const note = JSON.parse(getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = 'live.last_start'`)!.value) as Record<string, string>;
  assert.deepEqual([Object.keys(note), note.actor, Date.now() - Date.parse(note.at) < 60_000], [["at", "actor"], DUET, true]);
  const done = await tools.get("live_do")!({ talk: start.talk, what: "today_on", seq: t.seq, said: "今日やる" });
  assert.deepEqual([done.isError, /今日やるに入れました/.test(done.content[0].text)], [undefined, true]);
  const bad = await tools.get("live_do")!({ talk: "x", what: "today_on", seq: t.seq, said: "今日やる" });
  assert.deepEqual([bad.isError, /^Error: talk/.test(bad.content[0].text)], [true, true]);
  assert.equal(JSON.parse((await tools.get("live_task")!({ seq: t.seq })).content[0].text).say, "棚を直す");
  const early = await tools.get("live_yes")!({ talk: start.talk, confirm: "y0", said: "はい" });
  assert.deepEqual([early.isError, /読み上げた物が見つかりません/.test(early.content[0].text)], [true, true]);
  assert.match((await tools.get("live_end")!({ talk: start.talk, decided: ["白にする"] })).content[0].text, /秘書に渡しました/);
  reset();
});
