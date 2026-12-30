/**
 * #1859: AI の質問と、報告の「選ぶ物」に、声で答える。画面で押したのと同じ答えになり、担当の AI に届く。
 * 「戻す」1回で答える前の形に戻り、AI がもう受け取っていたら、取り消しを伝える。題名は作り物
 */
import "./setup";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { setAiAlias } from "../lib/aliases";
import { markRead } from "../lib/aiReads";
import { sessionView } from "../lib/aiView";
import { chatView } from "../lib/chat/store";
import { getDb } from "../lib/db";
import { setPrerequisites } from "../lib/deps";
import { type LiveInput, liveDo, liveYes, undoAct } from "../lib/live/acts";
import { liveTask } from "../lib/live/list";
import { isUnsure } from "../lib/live/reply";
import { talkKey } from "../lib/live/rules";
import { askQuestion, questionsForTask } from "../lib/questions";
import { chosenWords } from "../lib/reportDecisions";
import { addComment, claimTask, completeTask, createTask, getTask, getTaskActivity, isReportPending, type Task, updateTask } from "../lib/tasks";
import { isTodayOn, todayKey } from "../lib/todayMarkRules";
import { setVoiceMark, voiceKind } from "../lib/voiceMark";
import { waitOn } from "../lib/waitOn";

const DUET = "ai:VoiceTalk";
const BIZ = "claude-code:haruki";
const AI = `ai:${BIZ}` as const;
const KEY = () => talkKey(new Date(Date.now() - 60_000));

beforeEach(() => {
  for (const t of ["live_acts", "live_talks", "chat_proposals", "chat_messages", "chat_conversations", "questions", "ai_reads", "clone_drafts", "task_deps", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  getDb().run(sql`DELETE FROM meta WHERE key LIKE 'live.%'`);
  setAiAlias(BIZ, "事業AI");
});

const wait = () => new Promise((r) => setTimeout(r, 3));
const say = (t: Task, over: Partial<LiveInput>) => liveDo({ talk: KEY(), what: "answer", seq: t.seq!, said: "それで", ...over }, DUET);
const acts = () => (chatView().conversation?.items ?? []).flatMap((i) => (i.kind === "talk" ? i.acts : []));
const undo = () => undoAct(acts().at(-1)!.id);
const now = (t: Task) => getTask(t.id)!;
const theirs = (extra: Record<string, unknown> = {}): Task => createTask({ title: "見積もりを比べる", status: "todo", assigneeType: "ai", assigneeId: BIZ, ...extra }, "human");
const comments = (id: string) => getTaskActivity(id).filter((a) => a.action === "comment").map((a) => JSON.parse(a.detail ?? "{}") as { text: string; kind?: string; pen?: string; picks?: unknown });
const token = (reply: string) => /confirm「(y[0-9a-z]+)」/.exec(reply)![1];
const log = (id: string) => getTaskActivity(id).length;
/** 戻した後に、答える前と同じ形か。更新の時刻は、画面を読み直させるために進む */
const shape = (t: Task) => ({ ...(getDb().get(sql`SELECT * FROM tasks WHERE id = ${t.id}`) as object), updated_at: 0, updated_by: 0 });

const ASK = "**何の話か**: 棚の枚数です。\n\n棚は何枚にしますか\n\n2枚だと本が入りきりません。";
const asked = (options: string[] = ["2枚", "3枚"], over: { text?: string; hint?: object } = {}): Task => {
  const t = theirs();
  claimTask(t.id, AI);
  updateTask(t.id, { status: "doing" }, AI);
  askQuestion(t.id, over.text ?? ASK, options, AI, { purpose: "本を片付けるため", recommended: options[1], recommendedReason: "本が入るため", ...over.hint });
  return now(t);
};
const DECISIONS = [
  { ask: "棚の色", options: ["白", "黒"], recommended: "黒", recommended_reason: "汚れが目立たない", background: "2色から選べます", if_undecided: "組み立てが始まりません" },
  { ask: "棚の幅", options: ["60センチ", "90センチ"], background: "部屋の幅は2メートルです", if_undecided: "寸法が決まりません" },
];
const reported = async (decisions: unknown = DECISIONS): Promise<Task> => {
  const t = theirs({ title: "棚を選ぶ" });
  claimTask(t.id, AI);
  updateTask(t.id, { status: "doing" }, AI);
  const { parseDecisions } = await import("../lib/reportDecisions");
  const d = parseDecisions(decisions);
  completeTask(t.id, "**何の話か**: 棚の件です。\n\n**あなたの分**: 色と幅を選ぶ", AI, { decisions: "decisions" in d ? d.decisions : [], purpose: "本を片付けるため" });
  return now(t);
};

// ---- 質問 ----

test("質問: 読むと、聞かれている事・選択肢・背景・勧めが短く返る。選ぶと、画面で押したのと同じ答えになって AI に届く", () => {
  const t = asked();
  assert.deepEqual(liveTask(t.seq!).question, { ask: "棚は何枚にしますか", options: ["2枚", "3枚"], about: "何の話か: 棚の枚数です。 棚は何枚にしますか 2枚だと本が入りきりません。", pick: "3枚", why: "本が入るため" });
  const r = say(t, { text: "3枚", said: "3枚にしよう" });
  assert.equal(r, "「見積もりを比べる」の質問「棚は何枚にしますか」に、声で答えました: 「3枚」。秘書の窓の「戻す」で、元に戻せます");
  const q = questionsForTask(t.id)[0];
  assert.deepEqual([q.answer, q.answeredBy, q.aiPickHit, now(t).status], ["3枚", "human", true, "todo"]);
  assert.deepEqual(comments(t.id).filter((c) => c.kind === "answer").map((c) => c.pen), ["voice"], "声で答えた事が、記録で分かる");
  assert.deepEqual(sessionView(AI).buckets.answered.map((v) => v.id), [t.id]);
  assert.deepEqual(acts().map((a) => [a.said, a.canUndo, a.open]), [["3枚にしよう", true, true]]);
  assert.throws(() => say(t, { text: "2枚" }), /答えを待つ質問はありません/, "もう一度届いても、二度は答えない");
});

test("質問: 戻すと、答える前とまったく同じ形になる。もう一度答えられる", async () => {
  const t = asked();
  // 答えの前に AI が読んだ分は、受け取った事に数えない
  markRead([t.id], AI);
  await wait();
  const before = [shape(t), log(t.id)];
  liveTask(t.seq!);
  say(t, { text: "3枚" });
  assert.notDeepEqual([shape(t), log(t.id)], before);
  const back = undo();
  assert.deepEqual([back.undone, back.told], [true, undefined]);
  assert.deepEqual([shape(t), log(t.id)], before);
  const q = questionsForTask(t.id)[0];
  assert.deepEqual([q.answer, q.answeredBy, q.answeredAt, now(t).status], [null, null, null, "waiting"]);
  assert.equal(sessionView(AI).buckets.answered.length, 0);
  assert.equal(undoAct(acts()[0].id).undone, true, "2回押しても、1回だけ");
  say(t, { text: "2枚" });
  assert.equal(questionsForTask(t.id)[0].answer, "2枚");
});

test("質問: 選択肢に条件を添えられる。選択肢に無い答えは、言葉のまま送る。番号だけの答えは断る", () => {
  const t = asked();
  liveTask(t.seq!);
  assert.throws(() => say(t, { text: "2" }), /番号でなく、選択肢の文で.*「2枚」「3枚」/);
  assert.throws(() => say(t, { text: "" }), /質問の答えを書いて/);
  assert.match(say(t, { text: "「3枚」。\n1枚は細い物にして" }), /「3枚」\(添えた言葉: 1枚は細い物にして\)。秘書/);
  assert.equal(questionsForTask(t.id)[0].answer, "3枚\n1枚は細い物にして", "言い方の小さな違いは、選択肢の文にそろえる");
  undo();
  assert.match(say(t, { text: "まず店で見てから決める" }), /「まず店で見てから決める」。選択肢に無い答えなので、言葉のまま送りました。秘書/);
  assert.equal(questionsForTask(t.id)[0].answer, "まず店で見てから決める");
  // 選択肢の無い質問では、添えない
  const free = asked([], { text: "棚に何を置きますか", hint: { recommended: undefined, recommendedReason: undefined } });
  liveTask(free.seq!);
  assert.doesNotMatch(say(free, { text: "本" }), /選択肢に無い/);
});

test("迷っている言葉は、答えにしない。はっきりした言葉は通す", () => {
  const t = asked();
  liveTask(t.seq!);
  for (const said of ["3枚かな", "うーん、どうしようかな。", "3枚かもね", "迷うなあ、迷ってる", "ちょっとわからないな"]) {
    assert.equal(isUnsure(said), true, said);
    assert.throws(() => say(t, { text: "3枚", said }), /まだ迷っています/, said);
  }
  assert.equal(questionsForTask(t.id)[0].answeredAt, null);
  for (const said of ["3枚で", "うん、3枚", "3枚かな。いや、3枚で決まり", "分からないって言ったけど、3枚にする"]) assert.equal(isUnsure(said), false, said);
});

test("読んでいない質問には答えない。1回目は中身を返し、2回目で答える。間に別の質問に替わった時も同じ", async () => {
  const t = asked();
  const r = say(t, { text: "3枚" });
  assert.match(r, /^まだ答えていません。.*"ask":"棚は何枚にしますか","options":\["2枚","3枚"\]/);
  assert.deepEqual([questionsForTask(t.id)[0].answeredAt, acts().length], [null, 0]);
  assert.match(say(t, { text: "3枚" }), /声で答えました/);
  await wait();
  askQuestion(t.id, "色は何色にしますか", ["白", "黒"], AI);
  assert.match(say(t, { text: "3枚" }), /^まだ答えていません。.*色は何色にしますか/, "前の質問を読んだだけでは、次の質問に答えない");
  // いくつかある時は、古い方から読む
  await wait();
  askQuestion(t.id, "いつ届けますか", ["今週", "来週"], AI);
  const q = liveTask(t.seq!).question!;
  assert.deepEqual([q.ask, q.more], ["色は何色にしますか", 1]);
  // 新しい方の選択肢で答えたら、その質問の中身を返し、もう一度で答える。古い方は残る
  assert.match(say(t, { text: "「来週」。" }), /^まだ答えていません。.*いつ届けますか/);
  assert.match(say(t, { text: "「来週」。" }), /「いつ届けますか」に、声で答えました: 「来週」/);
  assert.deepEqual(questionsForTask(t.id).map((x) => x.answer), ["来週", null, "3枚"]);
});

test("戻せない事につながる答えは、読み上げて「はい」の後。本人だけの質問も同じ。その後でも、AI が受け取る前なら戻せる", () => {
  const cases: [Task, string][] = [
    [asked(["注文する", "やめる"], { text: "板を注文しますか" }), "注文する"],
    [asked(["A", "B"], { text: "どちらにしますか。B なら、先方にメールを送ります" }), "B"],
    [asked(["する", "しない"], { text: "この店と契約しますか" }), "する"],
    [asked(["A", "B"], { hint: { humanOnly: true } }), "A"],
  ];
  for (const [t, text] of cases) {
    liveTask(t.seq!);
    const before = shape(t);
    const r = say(t, { text });
    assert.match(r, /^まだ何も変えていません/, text);
    assert.equal(questionsForTask(t.id)[0].answeredAt, null);
    const done = liveYes({ talk: KEY2, said: "はい", confirm: token(say2(t, text)) }, DUET, new Date(Date.now() + 5000));
    assert.match(done, /声で答えました.*戻せます$/);
    assert.equal(questionsForTask(t.id)[0].answer, text);
    undo();
    assert.deepEqual(shape(t), before);
  }
});
const KEY2 = talkKey(new Date(Date.now() - 120_000));
const say2 = (t: Task, text: string) => liveDo({ talk: KEY2, what: "answer", seq: t.seq!, text, said: "それで" }, DUET);

test("「Archive する」は、読み上げてから。次の回や前提も動くので、戻すは出ない。「自分でやる」は戻せる", () => {
  const t = asked(["Archive する", "残す"], { text: "もう要らないタスクですか", hint: { recommended: undefined, recommendedReason: undefined } });
  liveTask(t.seq!);
  const done = liveYes({ talk: KEY2, said: "はい", confirm: token(say2(t, "Archive する")) }, DUET, new Date(Date.now() + 5000));
  assert.doesNotMatch(done, /戻せます/);
  assert.deepEqual([now(t).status, acts()[0].canUndo], ["archived", false]);
  assert.throws(undo, /この返事は、戻せません/);
  const u = asked(["自分でやる", "続けて"], { text: "だれがやりますか", hint: { recommended: undefined, recommendedReason: undefined } });
  liveTask(u.seq!);
  const before = shape(u);
  liveYes({ talk: KEY2, said: "はい", confirm: token(say2(u, "自分でやる")) }, DUET, new Date(Date.now() + 5000));
  assert.deepEqual([now(u).assigneeType, now(u).status], ["human", "todo"]);
  undo();
  assert.deepEqual(shape(u), before);
});

// ---- 報告 ----

test("報告: 決める事ごとに選んだ物が、画面で押したのと同じ返事になって AI に届く。戻すと、報告待ちに戻る", async () => {
  const t = await reported();
  assert.deepEqual(liveTask(t.seq!).decide, [
    { ask: "棚の色", options: ["白", "黒"], background: "2色から選べます", undecided: "組み立てが始まりません", pick: "黒", why: "汚れが目立たない" },
    { ask: "棚の幅", options: ["60センチ", "90センチ"], background: "部屋の幅は2メートルです", undecided: "寸法が決まりません" },
  ]);
  const before = [shape(t), log(t.id)];
  assert.equal(
    say(t, { picks: ["黒", "90センチ"], text: "幅は、測ってから決め直すかも", said: "黒で、90で" }),
    "「棚を選ぶ」の報告の「棚の色」「棚の幅」に、声で答えました: 1. 黒 2. 90センチ(添えた言葉: 幅は、測ってから決め直すかも)。秘書の窓の「戻す」で、元に戻せます"
  );
  const c = comments(t.id).find((x) => x.kind === "reject")!;
  assert.deepEqual([c.pen, c.picks, chosenWords(c.text)], ["voice", [{ opt: 1 }, { opt: 1 }], ["黒", "90センチ"]]);
  assert.match(c.text, /^🔙 差し戻し: 1イ 2イ\n幅は、測ってから決め直すかも\n/);
  assert.deepEqual([sessionView(AI).buckets.rejected.map((v) => v.id), isReportPending(now(t))], [[t.id], false]);
  undo();
  assert.deepEqual([shape(t), log(t.id)], before);
  assert.equal(isReportPending(now(t)), true);
});

test("報告: まだ決めない物は「あとで」。数の合わない物・選択肢に無い物・全部「あとで」は断る。1つだけなら text で選べる", async () => {
  const t = await reported();
  liveTask(t.seq!);
  assert.throws(() => say(t, { picks: ["黒"] }), /決める事が2つあります。.*「棚の色」「棚の幅」の順/);
  assert.throws(() => say(t, { text: "黒" }), /決める事が2つ/);
  assert.throws(() => say(t, { picks: ["緑", "あとで"] }), /「棚の色」の選択肢は、「白」「黒」です。.*redo/);
  assert.throws(() => say(t, { picks: ["あとで", "あとで"] }), /まだ1つも決まっていません/);
  assert.equal(isReportPending(now(t)), true);
  assert.match(say(t, { picks: ["白", "あとで"] }), /1\. 白 2\. あとで決める/);
  const one = await reported([DECISIONS[0]]);
  liveTask(one.seq!);
  assert.match(say(one, { text: "白\n角は丸い物" }), /「棚の色」に、声で答えました: 「白」\(添えた言葉: 角は丸い物\)/);
  const c = comments(one.id).find((x) => x.kind === "reject")!;
  assert.match(c.text, /^🔙 差し戻し: 1ア\n角は丸い物\n/);
  // 選ぶ物の無い報告は、別の道を伝える
  const none = await reported([]);
  assert.throws(() => say(none, { text: "白" }), /選ぶ物がありません。続けて頼む時は redo/);
});

test("報告: 報告し直されていたら、読み直すまで答えない。お金の話は、読み上げてから", async () => {
  const t = await reported();
  liveTask(t.seq!);
  say(t, { what: "redo", text: "もう少し調べて" });
  claimTask(t.id, AI);
  const { parseDecisions } = await import("../lib/reportDecisions");
  const d = parseDecisions([{ ask: "店", options: ["近所の店で買う", "見送る"], background: "店が2つ見つかりました", if_undecided: "届きません" }]);
  completeTask(t.id, "**何の話か**: 店の件です。\n\n**あなたの分**: 店を選ぶ", AI, { decisions: "decisions" in d ? d.decisions : [] });
  assert.match(say(t, { picks: ["見送る"] }), /^まだ答えていません。.*近所の店で買う/);
  assert.match(say(t, { picks: ["近所の店で買う"] }), /^まだ何も変えていません。.*「棚を選ぶ」の報告の「店」に、「近所の店で買う」 と答えます。いいですか/);
  assert.match(say(t, { picks: ["見送る"] }), /声で答えました/);
});

test("続けて依頼: その場で AI に届き、戻すと報告待ちに戻る。外へ送る話は、読み上げてから", async () => {
  const t = await reported();
  assert.throws(() => say(theirs(), { what: "redo", text: "送料も" }), /返事を待つ報告がありません/);
  assert.throws(() => say(t, { what: "redo" }), /続けて頼む事/);
  const before = [shape(t), log(t.id)];
  assert.equal(say(t, { what: "redo", text: "灰色も入れて比べて" }), "「棚を選ぶ」の報告に、続けて頼みました: 灰色も入れて比べて。秘書の窓の「戻す」で、元に戻せます");
  assert.deepEqual(comments(t.id).filter((c) => c.kind === "reject").map((c) => [c.text, c.pen]), [["🔙 差し戻し: 灰色も入れて比べて", "voice"]]);
  assert.deepEqual(sessionView(AI).buckets.rejected.map((v) => v.id), [t.id]);
  undo();
  assert.deepEqual([shape(t), log(t.id)], before);
  assert.match(say(t, { what: "redo", text: "この文で、お店に送って" }), /^まだ何も変えていません/);
  assert.equal(isReportPending(now(t)), true);
});

test("続けて依頼: 完了した後の話の続きでは、話の続きとして届き、戻すと答えを待つ形に戻る", async () => {
  const t = await reported([]);
  say(t, { what: "done" });
  say(t, { what: "ask", text: "黒も見たい" });
  addComment(t.id, "黒は在庫がありません", AI);
  const before = [shape(t), log(t.id)];
  say(t, { what: "redo", text: "では灰色は?" });
  assert.deepEqual([comments(t.id)[0].text, comments(t.id)[0].pen], ["では灰色は?", "voice"]);
  assert.match(String(sessionView(AI).buckets.needsResponse.find((v) => v.id === t.id)?.detail?.comment), /では灰色は/);
  undo();
  assert.deepEqual([shape(t), log(t.id)], before);
});

// ---- 戻す: ほかの所も一緒に戻る ----

test("戻す: 一緒に閉じた秘書の下書き・外れた前提・「声で話す」の印も戻る", async () => {
  const t = await reported();
  waitOn(t.id, { title: "寸法を測る" }, "human");
  setVoiceMark(t.id, true, "human");
  getDb().run(sql`INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, created_at) VALUES ('report', ${t.reportedAt}, ${t.id}, ${BIZ}, '{"action":"reject","rejectText":"1ア"}', '見本', 'pending', ${new Date().toISOString()})`);
  const side = () => [getDb().all(sql`SELECT * FROM clone_drafts`), getDb().all(sql`SELECT * FROM task_deps`), voiceKind(now(t))];
  const before = side();
  assert.equal((before[1] as unknown[]).length, 1);
  await wait();
  liveTask(t.seq!);
  say(t, { picks: ["白", "あとで"] });
  const [drafts, deps, mark] = side() as [{ status: string }[], unknown[], unknown];
  assert.deepEqual([drafts[0].status, deps.length, mark], ["other", 0, null]);
  undo();
  assert.deepEqual(side(), before);
});

test("戻す: 次の日にやる物を選んだ答えなら、今日やるに入れた旗も外れる", (ctx) => {
  // 0時〜4時は、まだ前の日なので旗が立たない。昼に止めて確かめる
  ctx.mock.timers.enable({ apis: ["Date"], now: new Date(2031, 1, 3, 10, 0, 0) });
  const pick = createTask({ title: "板を測る", status: "todo" }, "human");
  const t = asked([`板を測る(#${pick.seq})`, "休む"], { text: "あすは何をしますか", hint: { nextDay: true } });
  getDb().run(sql`UPDATE questions SET created_at = ${new Date(Date.now() - 86_400_000).toISOString()} WHERE task_id = ${t.id}`);
  liveTask(t.seq!);
  say(t, { text: `板を測る(#${pick.seq})` });
  const on = () => isTodayOn(now(pick), todayKey(new Date()));
  assert.equal(on(), true);
  undo();
  assert.deepEqual([on(), now(pick).todayAuto], [false, null]);
});

test("戻す: 返事が次の回のタスクへ引き継がれた時は、「戻す」を出さない", async () => {
  const t = await reported([]);
  const next = theirs({ title: "次の回" });
  getDb().run(sql`UPDATE tasks SET recur = 'week' WHERE id = ${t.id}`);
  getDb().run(sql`UPDATE tasks SET recur_from = ${t.id} WHERE id = ${next.id}`);
  assert.doesNotMatch(say(t, { what: "redo", text: "灰色も入れて比べて" }), /戻せます/);
  assert.ok(comments(next.id).some((c) => c.text.includes("灰色も入れて比べて")));
  assert.equal(acts()[0].canUndo, false);
  assert.throws(undo, /この返事は、戻せません/);
});

test("戻す: 人間が画面で動かした後と、済んだ後は、上書きしない", async () => {
  const t = asked();
  liveTask(t.seq!);
  say(t, { text: "3枚" });
  updateTask(t.id, { status: "backlog" }, "human");
  assert.throws(undo, /この後に、タスクが変わっています/);
  assert.equal(questionsForTask(t.id)[0].answer, "3枚");
  updateTask(t.id, { status: "done" }, "human");
  assert.throws(undo, /もう済んでいます/);
});

// ---- 戻す: AI がもう受け取っていた時 ----

test("戻す: AI が答えを読んだ・着手した後は、答えを残して「取り消す」と伝える。画面にも、そう出る", async () => {
  const claimed = asked();
  liveTask(claimed.seq!);
  say(claimed, { text: "3枚", said: "3枚で" });
  await wait();
  claimTask(claimed.id, AI);
  updateTask(claimed.id, { status: "doing" }, AI);
  const back = undo();
  assert.deepEqual([back.undone, back.told, back.canUndo], [true, true, true]);
  assert.equal(questionsForTask(claimed.id)[0].answer, "3枚", "AI が読んだ答えは消さない");
  const [c] = comments(claimed.id);
  assert.match(c.text, /^↩️ さっき声で返した 「3枚」 を、取り消します。.*もう一度聞いてください。$/);
  assert.equal(c.pen, "voice");
  const v = sessionView(AI).buckets.inProgress.find((x) => x.id === claimed.id);
  assert.match(JSON.stringify(v?.detail), /取り消します/, "作業中の AI に、人間の言葉として届く");
  assert.deepEqual([acts()[0].told, undoAct(acts()[0].id).told, comments(claimed.id).filter((x) => x.text.startsWith("↩️")).length], [true, true, 1]);

  const read = asked();
  liveTask(read.seq!);
  say(read, { text: "3枚" });
  await wait();
  // 話し相手の AI と、答えの前に読んだ分は数えない
  markRead([read.id], "ai:ClaudeTalk");
  addComment(read.id, "要約を残します", "ai:ClaudeTalk");
  assert.equal(undo().told, undefined);
  say(read, { text: "2枚" });
  await wait();
  markRead([read.id], AI);
  assert.equal(undo().told, true);
});

test("戻す: AI がもう次を聞いている・報告した後でも、取り消しが届く", async () => {
  const t = asked();
  liveTask(t.seq!);
  say(t, { text: "3枚" });
  await wait();
  claimTask(t.id, AI);
  askQuestion(t.id, "色は何色にしますか", ["白", "黒"], AI);
  await wait();
  assert.equal(undo().told, true);
  assert.match(JSON.stringify(sessionView(AI).buckets), /取り消します/);
  assert.equal(questionsForTask(t.id)[0].answeredAt, null, "次の質問は、答えを待ったまま");

  const r = await reported();
  liveTask(r.seq!);
  say(r, { picks: ["白", "60センチ"] });
  await wait();
  claimTask(r.id, AI);
  completeTask(r.id, "**何の話か**: 棚の件です。\n\n**あなたの分**: ありません", AI, { decided: "白にする" });
  await wait();
  assert.equal(undo().told, true);
  assert.match(comments(r.id)[0].text, /1\. 白 2\. 60センチ を、取り消します/);
  assert.match(JSON.stringify(sessionView(AI).buckets), /60センチ を、取り消します/);
});

test("前提のある物の答え: 前から付いていた前提は、戻した後もそのまま", () => {
  const first = createTask({ title: "板を測る", status: "todo" }, "human");
  const t = asked();
  setPrerequisites(t.id, [first.id], "human");
  liveTask(t.seq!);
  say(t, { text: "3枚" });
  undo();
  assert.equal(getDb().all(sql`SELECT * FROM task_deps WHERE task_id = ${t.id}`).length, 1);
});
