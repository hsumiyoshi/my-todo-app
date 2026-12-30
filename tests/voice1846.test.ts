/**
 * #1846: 声ではっきり頼んだ事は、画面で押したのと同じ扱いにする。戻せる物はその場で行い、「戻す」1回で前の形に戻る。
 * 戻せない物(削除・質問への答え・続けて依頼)は、読み上げて「はい」を待つ。題名は作り物
 */
import "./setup";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { setAiAlias } from "../lib/aliases";
import { sessionView } from "../lib/aiView";
import { chatView } from "../lib/chat/store";
import { getDb } from "../lib/db";
import { type LiveInput, liveDo, liveYes, undoAct } from "../lib/live/acts";
import { liveStart, liveTask } from "../lib/live/list";
import { talkKey } from "../lib/live/rules";
import { askQuestion, questionsForTask } from "../lib/questions";
import { replyFrom } from "../lib/reach";
import { addComment, claimTask, completeTask, createTask, getTask, getTaskActivity, isReportPending, listTasks, type Task, updateTask } from "../lib/tasks";
import { setToday, toggleTodayNo } from "../lib/todayMark";
import { isTodayOn, todayKey } from "../lib/todayMarkRules";

const DUET = "ai:VoiceTalk";
const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const AI = `ai:${BIZ}` as const;
const NOW = new Date(2031, 1, 3, 10, 0, 0);
const DAY = todayKey(NOW);
const KEY = talkKey(new Date(2031, 1, 3, 9, 50, 0));
const sec = (n: number) => new Date(NOW.getTime() + n * 1000);

beforeEach(() => {
  for (const t of ["live_acts", "live_talks", "chat_proposals", "chat_messages", "chat_conversations", "questions", "ai_reads", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  getDb().run(sql`DELETE FROM meta WHERE key = 'live.ask'`);
});

const say = (over: Partial<LiveInput>) => liveDo({ talk: KEY, what: "done", said: "それ、お願い", ...over }, DUET, NOW);
const yes = (confirm: string, over: { said?: string; talk?: string } = {}, at = sec(5)) => liveYes({ talk: KEY, said: "はい", ...over, confirm }, DUET, at);
const acts = () => (chatView().conversation?.items ?? []).flatMap((i) => (i.kind === "talk" ? i.acts : []));
const undo = () => undoAct(acts().at(-1)!.id, NOW);
const mine = (extra: Record<string, unknown> = {}): Task => createTask({ title: "棚を直す", status: "todo", ...extra }, "human");
const theirs = (extra: Record<string, unknown> = {}): Task => mine({ title: "見積もりを比べる", assigneeType: "ai", assigneeId: BIZ, ...extra });
const now = (t: Task) => getTask(t.id)!;
const seq = (t: Task) => t.seq!;
const REPORT = "**何の話か**: 見積もりの件です。\n\n**あなたの分**: 色を選ぶ";
const report = (t: Task, extra = {}) => completeTask(t.id, REPORT, AI, extra);
/** AI が着手して、作業中にする */
const work = (t: Task) => {
  claimTask(t.id, AI);
  updateTask(t.id, { status: "doing" }, AI);
};
const comments = (id: string) => getTaskActivity(id).filter((a) => a.action === "comment").map((a) => JSON.parse(a.detail ?? "{}") as { text: string; kind?: string; pen?: string });
const token = (reply: string) => /confirm「(y[0-9a-z]+)」/.exec(reply)![1];

// ---- 完了・片付け ----

test("完了: その場で完了になり、題名を読み返す。戻すと、前の置き場に戻る", () => {
  const t = mine();
  assert.equal(say({ seq: seq(t) }), "「棚を直す」を完了にしました。秘書の窓の「戻す」で、元に戻せます");
  assert.deepEqual([now(t).status, now(t).completedBy], ["done", "human"]);
  assert.deepEqual(acts().map((a) => [a.text, a.said, a.canUndo, a.open]), [["「棚を直す」を完了にしました", "それ、お願い", true, true]]);
  assert.equal(say({ seq: seq(t) }), "もうその形です。何も変えていません");
  assert.throws(() => say({ what: "archive", seq: seq(t) }), /もう完了しています/);
  undo();
  assert.deepEqual([now(t).status, now(t).completedAt, acts()[0].undone], ["todo", null, true]);
  assert.throws(() => say({}), /seq に/);
});

test("完了: AI の報告が返事を待つ物は、報告を「完了にする」。決める事が残っていれば伝え、戻すと報告待ちに戻る", () => {
  const t = theirs();
  claimTask(t.id, AI);
  report(t, { decisions: [{ ask: "棚の色", options: ["白", "黒"], pick: null, why: null }] });
  assert.deepEqual(liveTask(seq(t)).decide, [{ ask: "棚の色", options: ["白", "黒"] }]);
  assert.match(say({ seq: seq(t) }), /完了にしました。AI の報告に、決める事が1つありました: 棚の色。秘書の窓/);
  assert.deepEqual([now(t).status, now(t).completedBy], ["done", AI]);
  assert.doesNotMatch(acts()[0].text, /決める事/, "窓に残すのは、変えた事だけ");
  undo();
  assert.deepEqual([now(t).status, isReportPending(now(t)), now(t).reportedBy], ["doing", true, AI]);
  // 片付けは、報告の「取り下げる」と同じ
  assert.match(say({ what: "archive", seq: seq(t) }), /「見積もりを比べる」を片付けました。秘書/);
  assert.equal(now(t).status, "archived");
  assert.throws(() => say({ seq: seq(t) }), /もう片付けたタスクです/);
  undo();
  assert.equal(isReportPending(now(t)), true);
});

test("完了: AI の質問は取り下げになると伝え、戻すと、答え待ちに戻る", () => {
  const t = theirs();
  claimTask(t.id, AI);
  const q = askQuestion(t.id, "棚は何枚にしますか", ["2枚", "3枚"], AI, { purpose: "棚を注文するため" });
  const who = now(t).waitingFor;
  assert.match(say({ seq: seq(t) }), /完了にしました。AI の質問は、答えずに取り下げました。秘書/);
  assert.ok(questionsForTask(t.id)[0].answeredAt);
  undo();
  const back = questionsForTask(t.id)[0];
  assert.deepEqual([now(t).status, now(t).waitingFor, back.id, back.answer, back.answeredAt], ["waiting", who, q.id, null, null]);
  assert.equal(comments(t.id).some((c) => c.kind === "withdraw"), false, "取り下げの記録も消える");
});

test("完了: AI が作業中の物を戻すと、同じ AI の作業中に戻る。繰り返しの物は、次の回も片付く", () => {
  const t = theirs();
  work(t);
  const { claimedAt } = now(t);
  say({ seq: seq(t) });
  assert.equal(now(t).claimedBy, null);
  undo();
  assert.deepEqual([now(t).status, now(t).claimedBy, now(t).claimedAt], ["doing", AI, claimedAt]);

  // 着手だけして、まだ作業中にしていない物も同じ
  const todo = theirs({ title: "棚の色" });
  claimTask(todo.id, AI);
  say({ what: "archive", seq: seq(todo) });
  undo();
  assert.deepEqual([now(todo).status, now(todo).claimedBy], ["todo", AI]);

  const daily = mine({ title: "水やり", recur: "day", scheduledDate: DAY });
  say({ seq: seq(daily) });
  assert.equal(listTasks({ q: "水やり" }).length, 2);
  undo();
  assert.deepEqual(listTasks({ q: "水やり" }).map((x) => [x.id, x.status]), [[daily.id, "todo"]]);
});

test("完了: 戻す前に人間が動かしていたら、上書きしない", () => {
  const t = mine();
  say({ seq: seq(t) });
  updateTask(t.id, { status: "archived" }, "human");
  assert.throws(undo, /状態が変わっています/);
  assert.equal(now(t).status, "archived");
});

// ---- 新しいタスク ----

test("新しいタスク: その場で作る。2行目からは説明、言った言葉も残す。戻すと消える", () => {
  const r = say({ what: "add", text: "ペンキを買う\n白を2缶", said: "ペンキ買うのも入れといて" });
  const t = listTasks({ q: "ペンキを買う" })[0];
  assert.equal(r, `新しいタスク「ペンキを買う」を作りました(#${t.seq}・あなたの担当)。秘書の窓の「戻す」で、元に戻せます`);
  assert.deepEqual([t.status, t.assigneeType, t.createdBy, t.description], ["todo", "human", "human", "白を2缶\n\n声の会話で頼んだ。言った言葉: 「ペンキ買うのも入れといて」"]);
  // 返事が途切れて、もう一度届いても、2つ作らない
  assert.equal(say({ what: "add", text: "ペンキを買う" }), `「ペンキを買う」は、もう #${t.seq} として作ってあります`);
  assert.equal(acts().length, 1);
  undo();
  assert.deepEqual([getTask(t.id), acts()[0].undone, acts()[0].open], [null, true, false]);
  // 会話の前からある同じ題名の物・戻した物とは、別の物
  mine({ title: "ペンキを買う" });
  assert.match(say({ what: "add", text: "ペンキを買う" }), /作りました/);
  const next = talkKey(new Date(2031, 1, 3, 9, 55, 0));
  assert.match(say({ talk: next, what: "add", text: "ペンキを買う" }), /作りました/);
  assert.match(say({ talk: next, what: "add", text: "ペンキを買う" }), /もう #\d+ として/);
});

test("新しいタスク: AI の担当でも作れる。人間かAIの手が入った後は、戻しても消さない", () => {
  assert.match(say({ what: "add", text: "見積もりを比べる", to: "事業 ai" }), /事業AIの担当/);
  const t = listTasks({ q: "見積もりを比べる" })[0];
  assert.deepEqual([t.assigneeType, t.assigneeId, t.status], ["ai", BIZ, "todo"]);
  assert.ok(sessionView(AI).buckets.delegatedTodo.some((v) => v.id === t.id), "その AI の一覧に出る");
  addComment(t.id, "2社で比べて", "human");
  assert.throws(undo, /もう書き込みがあります/);
  assert.ok(getTask(t.id));
  assert.throws(() => say({ what: "add", text: "窓を拭く", to: "そうじAI" }), /そうじAI.*見つかりませんでした。頼めるのは、.*事業AI/);
  // タスクを読まない AI に頼むと、だれも気付かない
  setAiAlias("claude-code:voice", "聞き取りAI");
  try {
    for (const over of [{ what: "add", text: "窓を拭く" }, { what: "ask", seq: seq(t), text: "窓も" }] as const) assert.throws(() => say({ ...over, to: "聞き取りAI" }), /聞き取りAIは、タスクを読みません/);
    assert.throws(() => say({ what: "add", text: "窓を拭く", to: "そうじAI" }), (e: Error) => !e.message.includes("聞き取りAI"));
  } finally {
    setAiAlias("claude-code:voice", "");
  }
  assert.throws(() => say({ what: "add", text: " " }), /1行目/);
  assert.throws(() => say({ what: "add", text: "あ".repeat(101) }), /100字まで/);
});

// ---- 締切・担当 ----

test("締切: いつからいつへを読み返す。予定日は動かさず、報告が返事を待つ物も、AI が作業中の物も変えられる", () => {
  const t = theirs({ dueDate: "2031-01-25", scheduledDate: DAY });
  work(t);
  assert.match(say({ what: "due", seq: seq(t), text: "2031-02-10" }), /締切を、1月25日から2月10日に変えました。秘書/);
  assert.deepEqual([now(t).dueDate, now(t).scheduledDate, now(t).status, now(t).claimedBy], ["2031-02-10", DAY, "doing", AI]);
  assert.match(say({ what: "due", seq: seq(t), text: "2031-02-10" }), /もうその形/);
  report(t);
  assert.match(say({ what: "due", seq: seq(t), text: "なし" }), /締切\(2月10日\)を外しました/);
  assert.deepEqual([now(t).dueDate, isReportPending(now(t))], [null, true]);
  undo();
  assert.deepEqual([now(t).dueDate, isReportPending(now(t))], ["2031-02-10", true]);
});

test("締切: 初めて付ける時・予定日より前になる時の言い方。過ぎた日・形の違う日・済んだ物は断る", () => {
  const t = mine({ scheduledDate: "2031-02-20" });
  assert.match(say({ what: "due", seq: seq(t), text: "2031-02-15" }), /締切を、2月15日にしました。予定日は2月20日のままで、締切より後です。秘書/);
  assert.equal(now(t).scheduledDate, "2031-02-20");
  assert.equal(now(t).dueDate, "2031-02-15");
  undo();
  assert.equal(now(t).dueDate, null);
  assert.match(say({ what: "due", seq: seq(t), text: "2031-02-20" }), /2月20日にしました。秘書/);
  assert.throws(() => say({ what: "due", seq: seq(t), text: "2031-02-02" }), /もう過ぎた日/);
  assert.match(say({ what: "due", seq: seq(t), text: DAY }), /2月3日に変えました/);
  assert.throws(() => say({ what: "due", seq: seq(t), text: "来週" }), /2027-01-05/);
  updateTask(t.id, { status: "done" }, "human");
  assert.throws(() => say({ what: "due", seq: seq(t), text: "2031-03-01" }), /済んだタスクの締切/);
});

test("担当: AI に渡すと Todo に出て、戻すと元の置き場の自分の担当に戻る", () => {
  const t = mine({ status: "inbox" });
  assert.match(say({ what: "assign", seq: seq(t), to: "開発AI" }), /「棚を直す」の担当を、開発AIに変えました/);
  assert.deepEqual([now(t).assigneeType, now(t).assigneeId, now(t).status], ["ai", DEV, "todo"]);
  assert.match(say({ what: "assign", seq: seq(t), to: DEV }), /もうその形/);
  undo();
  assert.deepEqual([now(t).assigneeType, now(t).assigneeId, now(t).status], ["human", null, "inbox"]);
  assert.match(say({ what: "assign", seq: seq(t), to: "自分" }), /もうその形/);
  assert.throws(() => say({ what: "assign", seq: seq(t) }), /to に/);
});

test("担当: AI が作業中の物を引き取ると、AI の手が止まる。戻すと、同じ AI の作業中に戻る", () => {
  const t = theirs();
  work(t);
  const { claimedAt } = now(t);
  assert.match(say({ what: "assign", seq: seq(t), to: "human" }), /担当を、あなたに変えました/);
  assert.deepEqual([now(t).assigneeType, now(t).status, now(t).claimedBy], ["human", "todo", null]);
  undo();
  assert.deepEqual([now(t).assigneeType, now(t).assigneeId, now(t).status, now(t).claimedBy, now(t).claimedAt], ["ai", BIZ, "doing", AI, claimedAt]);
  report(t);
  assert.throws(() => say({ what: "assign", seq: seq(t), to: "human" }), /報告が、返事を待っています/);
  const asked = theirs({ title: "棚の色" });
  claimTask(asked.id, AI);
  askQuestion(asked.id, "色は?", ["白", "黒"], AI, { purpose: "棚を選ぶため" });
  assert.throws(() => say({ what: "assign", seq: seq(asked), to: "human" }), /質問が、答えを待っています/);
  updateTask(asked.id, { status: "archived" }, "human");
  assert.throws(() => say({ what: "assign", seq: seq(asked), to: "human" }), /済んだタスクの担当/);
});

// ---- AI への頼み ----

test("AI への頼み: 担当の AI の返信待ちに出る。戻すと消え、AI が返した後は戻せない", () => {
  const t = theirs();
  assert.match(say({ what: "ask", seq: seq(t), text: "運ぶ費用も比べて" }), /「見積もりを比べる」の事を、事業AIに頼みました: 運ぶ費用も比べて。秘書/);
  const row = sessionView(AI).buckets.needsResponse.find((v) => v.id === t.id)!;
  assert.match(String(row.detail!.comment), /^【人間が声で言い、話し相手の AI が文にした】運ぶ費用も比べて$/);
  assert.deepEqual(comments(t.id), [{ text: "運ぶ費用も比べて", pen: "voice" }]);
  assert.deepEqual(replyFrom(now(t)).map((w) => w.ai), [BIZ], "人間の画面にも、返事待ちと出る");
  undo();
  assert.deepEqual([comments(t.id).length, sessionView(AI).buckets.needsResponse.length], [0, 0]);
  say({ what: "ask", seq: seq(t), text: "運ぶ費用も比べて" });
  addComment(t.id, "比べました", AI);
  assert.throws(undo, /もう受け取っています/);
  assert.equal(comments(t.id).length, 2);
  assert.throws(() => say({ what: "ask", seq: seq(t) }), /頼む事/);
});

test("AI への頼み: 自分の担当の物は、名指しした AI だけに届く。完了した物は話の途中になり、戻すと完了に戻る", () => {
  const t = mine();
  assert.match(say({ what: "ask", seq: seq(t), text: "板の値段を調べて", to: "開発AI" }), /開発AIに頼みました/);
  assert.deepEqual([sessionView(`ai:${DEV}`).buckets.needsResponse.length, sessionView(AI).buckets.needsResponse.length], [1, 0]);
  assert.equal(now(t).assigneeType, "human");
  const done = theirs({ title: "棚の色" });
  claimTask(done.id, AI);
  report(done);
  say({ seq: seq(done) });
  const { completedAt } = now(done);
  assert.match(say({ what: "ask", seq: seq(done), text: "黒も見たい" }), /事業AIに頼みました/);
  assert.equal(now(done).status, "todo");
  undo();
  assert.deepEqual([now(done).status, now(done).completedAt], ["done", completedAt]);
  say({ what: "archive", seq: seq(t) });
  assert.throws(() => say({ what: "ask", seq: seq(t), text: "まだ?" }), /片付けたタスクの事は、頼めません/);
});

test("AI への頼み: 質問の答えを待つ物でも、質問した AI に届く。質問は残る", () => {
  const t = theirs();
  claimTask(t.id, AI);
  askQuestion(t.id, "棚は何枚にしますか", ["2枚", "3枚"], AI, { purpose: "棚を注文するため" });
  say({ what: "ask", seq: seq(t), text: "先に、置く場所の広さを教えて" });
  const row = sessionView(AI).buckets.needsResponse.find((v) => v.id === t.id)!;
  assert.deepEqual([row.detail?.openQuestion, row.detail?.canStart], [true, false]);
  assert.deepEqual([now(t).status, replyFrom(now(t)).map((w) => w.ai)], ["waiting", [BIZ]]);
  addComment(t.id, "幅は90cmです", AI);
  assert.equal(sessionView(AI).buckets.needsResponse.length, 0);
  assert.equal(questionsForTask(t.id)[0].answeredAt, null);
});

// ---- 今日やるの順番 ----

const flags = (...ts: Task[]) => ts.map((t) => [isTodayOn(now(t), DAY), now(t).todayNo]);

test("順番: 言った順に1番から付き、今日やるに無い物も入る。前から番号のある残りは後ろに続く。戻すと元の番号に戻る", () => {
  const [a, b, c, d, e] = ["あ", "い", "う", "え", "お"].map((title) => mine({ title }));
  for (const t of [a, b, c, e]) setToday(t.id, true, "human", NOW);
  for (const t of [a, b, c]) toggleTodayNo(t.id, "human", NOW);
  assert.equal(say({ what: "order", seqs: [seq(d), seq(c), seq(d)] }), "今日やるの順番を決めました。1番「え」、2番「う」、3番「あ」、4番「い」。秘書の窓の「戻す」で、元に戻せます");
  assert.deepEqual(flags(a, b, c, d, e), [[true, 3], [true, 4], [true, 2], [true, 1], [true, null]]);
  assert.deepEqual(liveStart(NOW).today.rows.map((r) => [r.say, r.no]), [["え", 1], ["う", 2], ["あ", 3], ["い", 4], ["お", undefined]]);
  assert.match(say({ what: "order", seqs: [seq(d), seq(c)] }), /もうその形/);
  undo();
  assert.deepEqual(flags(a, b, c, d, e), [[true, 1], [true, 2], [true, 3], [false, null], [true, null]]);
});

test("順番: 済んだ物は後ろへ回し、読み上げない。名指しされたら断る。毎日の物は、戻すと元の印に戻る", () => {
  const [a, b, daily] = ["あ", "い", "水やり"].map((title) => mine({ title }));
  for (const t of [a, b]) {
    setToday(t.id, true, "human", NOW);
    toggleTodayNo(t.id, "human", NOW);
  }
  getDb().run(sql`UPDATE tasks SET today_on = ${DAY}, today_at = ${NOW.toISOString()}, today_by = 'auto', today_auto = ${DAY} WHERE id = ${daily.id}`);
  updateTask(a.id, { status: "done" }, "human");
  assert.match(say({ what: "order", seqs: [seq(daily)] }), /決めました。1番「水やり」、2番「い」。秘書/);
  assert.deepEqual([flags(a, b, daily), now(daily).todayBy], [[[true, 3], [true, 2], [true, 1]], "human"]);
  undo();
  assert.deepEqual([flags(a, b, daily), now(daily).todayBy], [[[true, 1], [true, 2], [true, null]], "auto"]);
  assert.throws(() => say({ what: "order", seqs: [seq(b), seq(a)] }), /「あ」は、もう済んでいます/);
  assert.throws(() => say({ what: "order", seqs: [] }), /seqs に/);
  assert.throws(() => say({ what: "order", seqs: Array.from({ length: 21 }, (_, i) => i + 1) }), /20件まで/);
  assert.throws(() => say({ what: "order", seqs: [999_999] }), /見つかりませんでした/);
});

test("順番: 後から番号が変わった時・日が替わった時は、戻さない", () => {
  const [a, b] = ["あ", "い"].map((title) => mine({ title }));
  say({ what: "order", seqs: [seq(a), seq(b)] });
  const id = acts()[0].id;
  assert.throws(() => undoAct(id, sec(86_400)), /日が替わったので/);
  toggleTodayNo(a.id, "human", NOW);
  assert.throws(() => undoAct(id, NOW), /順番が変わっています/);
  assert.deepEqual(flags(a, b), [[true, null], [true, 1]]);
});

// ---- 戻せない物 ----

test("削除: 読み上げる文を返すだけで、まだ消さない。「はい」の後に消え、戻すは出ない", () => {
  const t = mine();
  const r = say({ what: "delete", seq: seq(t), said: "棚のやつ消して" });
  assert.match(r, /^まだ何も変えていません。.*「「棚を直す」を削除します。コメントと写真も消えて、元に戻せません。いいですか\?」/);
  assert.deepEqual([!!getTask(t.id), acts().length], [true, 0]);
  const c = token(r);
  assert.throws(() => yes(c, {}, sec(1)), /まだ読み上げていません/);
  assert.throws(() => yes(c, { said: "いや、やめて" }), /「はい」と言っていません/);
  assert.throws(() => yes("y0"), /見つかりません/);
  assert.throws(() => yes(c, { talk: talkKey(new Date(2031, 1, 3, 9, 40, 0)) }), /見つかりません/);
  assert.throws(() => yes(c, {}, sec(601)), /見つかりません/);
  assert.ok(getTask(t.id));
  assert.equal(yes(c), "「棚を直す」を削除しました");
  assert.equal(getTask(t.id), null);
  assert.deepEqual(acts().map((a) => [a.text, a.said, a.canUndo, a.open]), [["「棚を直す」を削除しました", "棚のやつ消して", false, false]]);
  assert.throws(() => yes(c), /見つかりません/, "同じ「はい」は、1回だけ");
  assert.throws(undo, /消したタスクは、戻せません/);
});

test("質問への答え: 質問と答えを読み上げ、「はい」の後に答えになる。間に質問が変わっていたら、やり直す", () => {
  const t = theirs();
  claimTask(t.id, AI);
  askQuestion(t.id, "棚は何枚にしますか", ["2枚", "3枚"], AI, { purpose: "棚を注文するため" });
  const first = token(say({ what: "answer", seq: seq(t), text: "3枚", said: "3枚で" }));
  const r = say({ what: "answer", seq: seq(t), text: "2枚", said: "やっぱり2枚" });
  assert.match(r, /「見積もりを比べる」の質問「棚は何枚にしますか」に、「2枚」と答えます。いいですか/);
  assert.equal(questionsForTask(t.id)[0].answeredAt, null);
  if (first !== token(r)) assert.throws(() => yes(first), /見つかりません/, "読み上げ直したら、前の印は使えない");
  assert.equal(yes(token(r)), "「見積もりを比べる」の質問に答えました: 2枚");
  assert.deepEqual([questionsForTask(t.id)[0].answer, questionsForTask(t.id)[0].answeredBy, now(t).status], ["2枚", "human", "todo"]);
  assert.deepEqual(comments(t.id).filter((c) => c.kind === "answer").map((c) => c.pen), ["voice"], "声で答えた事が、記録で分かる");
  assert.ok(sessionView(AI).buckets.answered.some((v) => v.id === t.id));
  assert.deepEqual([acts()[0].canUndo, acts()[0].open], [false, true]);
  assert.throws(undo, /送った返事は、戻せません/);
  assert.throws(() => say({ what: "answer", seq: seq(t), text: "2枚" }), /答えを待つ質問はありません/);

  const u = theirs({ title: "棚の色" });
  claimTask(u.id, AI);
  askQuestion(u.id, "色は?", ["白", "黒"], AI, { purpose: "棚を選ぶため" });
  assert.throws(() => say({ what: "answer", seq: seq(u) }), /質問の答え/);
  const c = token(say({ what: "answer", seq: seq(u), text: "白" }));
  updateTask(u.id, { title: "窓の色" }, "human");
  assert.throws(() => yes(c), /タスクが変わりました/);
  assert.equal(questionsForTask(u.id)[0].answeredAt, null);
});

test("質問への答え: 本番に出してよいかの質問も、声で答えられる。読み上げるまでは答えにならず、答えは人間の物として残る", () => {
  const t = theirs();
  claimTask(t.id, AI);
  askQuestion(t.id, "新しい版を出してよいですか", ["本番に出す", "まだ出さない"], AI, { purpose: "使えるようにするため" });
  const answer = () => questionsForTask(t.id)[0];
  const r = say({ what: "answer", seq: seq(t), text: "本番に出す", said: "それ、出しちゃって" });
  assert.match(r, /^まだ何も変えていません。.*質問「新しい版を出してよいですか」に、「本番に出す」と答えます。いいですか/);
  assert.throws(() => yes(token(r), {}, sec(1)), /まだ読み上げていません/);
  assert.throws(() => yes(token(r), { said: "いや、まだ待って" }), /「はい」と言っていません/);
  assert.equal(answer().answeredAt, null);
  yes(token(r));
  assert.deepEqual([answer().answer, answer().answeredBy], ["本番に出す", "human"]);
  assert.deepEqual(comments(t.id).filter((c) => c.kind === "answer").map((c) => c.pen), ["voice"], "声で許可した事が、記録で分かる");
});

test("続けて依頼: 報告が返事を待つ物だけ。「はい」の後に、差し戻しとして AI に届く", () => {
  const t = theirs();
  assert.throws(() => say({ what: "redo", seq: seq(t), text: "送料も" }), /返事を待つ報告がありません/);
  claimTask(t.id, AI);
  report(t);
  assert.throws(() => say({ what: "redo", seq: seq(t) }), /続けて頼む事/);
  const r = say({ what: "redo", seq: seq(t), text: "送料も入れて比べて", said: "送料も入れてって言って" });
  assert.match(r, /の報告に、続けて頼みます: 送料も入れて比べて。いいですか/);
  assert.equal(isReportPending(now(t)), true);
  yes(token(r));
  assert.deepEqual(sessionView(AI).buckets.rejected.map((v) => v.id), [t.id]);
  assert.deepEqual(comments(t.id).filter((c) => c.kind === "reject").map((c) => [c.text, c.pen]), [["🔙 差し戻し: 送料も入れて比べて", "voice"]]);
  assert.deepEqual([acts()[0].said, acts()[0].canUndo], ["送料も入れてって言って", false]);

  // 完了した後の話の続き(#1816)では、差し戻しでなく、話の続きとして届く
  const u = theirs({ title: "棚の色" });
  claimTask(u.id, AI);
  report(u);
  say({ seq: seq(u) });
  say({ what: "ask", seq: seq(u), text: "黒も見たい" });
  addComment(u.id, "黒は在庫がありません", AI);
  yes(token(say({ what: "redo", seq: seq(u), text: "では灰色は?" })));
  assert.deepEqual([comments(u.id)[0].text, comments(u.id)[0].pen], ["では灰色は?", "voice"]);
  assert.match(String(sessionView(AI).buckets.needsResponse.find((v) => v.id === u.id)?.detail?.comment), /では灰色は/);
});
