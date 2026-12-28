/**
 * 止まったタスクを、秘書が見つけて、担当の AI に訳を聞き、朝7時に多くて3件だけ人間に聞く(#1754)。
 * Claude API は偽のモデル(setCloneModelForTest)で受ける。本物には送らない。題名は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { addComment, claimTask, completeTask, createTask, getTask, updateTask, ValidationError, type Task } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { setPrerequisites } from "../lib/deps";
import { setAside } from "../lib/aside";
import { setAiAlias } from "../lib/aliases";
import { runningPlans } from "../lib/plans";
import { sessionView } from "../lib/aiView";
import { isTodayOn, todayKey } from "../lib/todayMarkRules";
import { buildBriefing } from "../lib/briefing";
import type { ModelCall, ModelReply } from "../lib/chat/turn";
import { claimRun, listRuns } from "../lib/clone/store";
import { hourlyInFlight, kickHourly, runHourlyStall, setCloneModelForTest, stallDue, startButtonRun, STALL_TRIES } from "../lib/clone/run";
import { CLONE_STALL_SYSTEM } from "../lib/clone/prompt";
import { PROPOSE_STALL, STALL_TOOLS } from "../lib/clone/tools";
import { activeBottlenecks, bottleneckOfTask, clearBottleneck, getBottleneck, ownerOf, saidWrong, setBottleneck } from "../lib/chief/bottleneck";
import { pickBottlenecks } from "../lib/chief/pick";
import { progressOf, stalledTasks } from "../lib/chief/stall";
import { answerConsult, askAgain, askConsults, consultsForAi, consultsOf, firstQuestion, linkedAi, openConsultsFor } from "../lib/chief/consult";
import { contactsFamily } from "../lib/chief/family";
import { acceptStall, STALL_FIXES_MAX, stallCandidates, stallContext } from "../lib/chief/stallDraft";
import { answerStall, hasReport, pastItems, resting, savePlainReport, saveReport, stallDigestLine, stallLines, stallQueue, stallReport, type StallPick } from "../lib/chief/stallReport";
import { STALL_PLANS, stallActLabel, stallFactLine, stallPlanLine, stallPressLine, stallRows, stallScore, stallSignals, type StallFacts, type StallItemView } from "../lib/chief/stallRules";
import { runChiefHourly } from "../lib/chief/hourly";
import { chiefCounts } from "../lib/chief/log";
import { plansWithChief } from "../lib/chief/view";
import { bottleneckReasons } from "../lib/three/overview";
import { aiFeedColumn } from "../lib/aiFeed";
import { GET as stallGet, POST as stallPost } from "../app/api/stall/route";
import { POST as bottleneckPost } from "../app/api/chief/bottleneck/route";
import { POST as mcpRoute } from "../app/api/mcp/route";

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const PRIV = "claude-code:private";
const DAY = 86_400_000;
/** 12/20 の正午(東京)。UTC で流しても同じ日になる時刻 */
const NOON = new Date("2026-12-20T12:00:00+09:00");
const TODAY = "2026-12-20";
const jst = (hour: number, day = "2026-12-20") => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00+09:00`);
const ago = (days: number, from = NOON) => new Date(from.getTime() - days * DAY).toISOString();
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const TABLES = ["chief_bottlenecks", "stall_items", "stall_reports", "chief_consults", "clone_runs", "ai_aside", "task_deps", "questions", "activity_log", "tasks"];

beforeEach(() => {
  for (const t of TABLES) getDb().run(sql.raw(`DELETE FROM ${t}`));
  setCloneModelForTest(null);
});

/** 作った日と、記録の時刻を days 日前にする(中身が進んでからの日数を作る) */
function age(id: string, days: number, from = NOON) {
  getDb().run(sql`UPDATE tasks SET created_at = ${ago(days, from)} WHERE id = ${id}`);
  getDb().run(sql`UPDATE activity_log SET created_at = ${ago(days, from)} WHERE task_id = ${id}`);
}
const mk = (title: string, extra: Record<string, unknown> = {}, days = 5): Task => {
  const t = createTask({ title, status: "todo", assigneeType: "human", ...extra }, "human");
  age(t.id, days);
  return t;
};
/** 最後の記録の時刻を直す */
const stamp = (at: string) => getDb().run(sql`UPDATE activity_log SET created_at = ${at} WHERE id = (SELECT MAX(id) FROM activity_log)`);
/** 予定日を動かした記録 */
const move = (id: string, at: string) => getDb().run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${id}, 'human', 'update', '{"scheduledDate":"2026-12-20"}', ${at})`);
const seqs = (list: { task: Task }[]) => list.map((s) => s.task.seq);
const stalled = (now = NOON) => stalledTasks(now);
const late = (title: string, extra: Record<string, unknown> = {}, days = 5) => mk(title, { scheduledDate: "2026-12-18", ...extra }, days);

// ---- 決まり(画面とサーバーの両方が使う) ----

const F: StallFacts = { dueDate: null, scheduledDate: null, behind: 0, idleDays: 0, moves: 0, movedSince: false };

test("拾う線: 日付を過ぎた / 後ろで2つ以上が待ち2日動いていない / 予定日を3回以上動かした。線の手前は拾わない", () => {
  const s = (f: Partial<StallFacts>) => stallSignals({ ...F, ...f }, TODAY);
  assert.deepEqual(s({ scheduledDate: "2026-12-19" }), ["due"]);
  assert.deepEqual(s({ scheduledDate: TODAY }), [], "今日の予定は、まだ止まっていない");
  assert.deepEqual(s({ dueDate: "2026-12-19" }), ["due"]);
  assert.deepEqual(s({ dueDate: TODAY }), []);
  assert.deepEqual(s({ behind: 2, idleDays: 2 }), ["behind"]);
  assert.deepEqual(s({ behind: 1, idleDays: 9 }), []);
  assert.deepEqual(s({ behind: 9, idleDays: 1 }), []);
  assert.deepEqual(s({ moves: 3, movedSince: true }), ["moves"]);
  assert.deepEqual(s({ moves: 2, movedSince: true }), []);
  assert.deepEqual(s({ moves: 5, movedSince: false }), [], "動かした後に中身が進んだ物は、止まっていない");
});

test("聞く順: 締切を過ぎた物 → 後ろで多く待つ物 → 予定日を何度も動かした物 → 予定日を過ぎただけの物", () => {
  const n = (f: Partial<StallFacts>): number => stallScore({ ...F, ...f }, TODAY);
  const order = [
    n({ dueDate: "2026-12-18", idleDays: 5 }),
    n({ behind: 7, idleDays: 5 }),
    n({ dueDate: "2026-12-21", idleDays: 1 }),
    n({ moves: 4 }),
    n({ scheduledDate: "2026-12-18" }),
  ];
  assert.deepEqual(order, [...order].sort((a, b) => b - a));
  assert.equal(new Set(order).size, order.length);
  assert.equal(n({ behind: 7, idleDays: 1 }), 0, "動いている物は、後ろで待つ数を足さない");
  assert.equal(n({ dueDate: "2026-12-22" }), 0, "締切が2日先なら、まだ急がない");
});

test("数えて分かる訳の1行", () => {
  const line = (f: Partial<StallFacts>) => stallFactLine({ ...F, ...f }, TODAY);
  assert.equal(line({ scheduledDate: "2026-12-05", behind: 8, idleDays: 6, moves: 5 }), "予定日 12/5 を過ぎた・後ろで8件が待つ・予定日を5回動かした・6日 進んでいない");
  assert.equal(line({ dueDate: "2026-12-18", scheduledDate: "2026-12-10" }), "締切 12/18 を過ぎた", "締切があれば、予定日は書かない");
  assert.equal(line({ dueDate: TODAY }), "締切が今日");
  assert.equal(line({ moves: 2, idleDays: 1 }), "");
});

type Words = Pick<StallItemView, "plan" | "into" | "aiPart" | "aiName" | "waits" | "step">;
const words = (over: Partial<Words> = {}): Words => ({ plan: "go", into: null, aiPart: null, aiName: null, waits: null, step: "日を1つ返す", ...over });
const INTO = { id: "x", seq: 12, title: "棚を作る" };
const AI_SIDE = { aiPart: "空きを調べる", aiName: "事業AI" };

test("案の言葉(#1775): 一語で出さず、誰が何をするかの文と行にする", () => {
  const line = (over: Partial<Words>) => stallPlanLine(words(over));
  assert.deepEqual(
    [line({}), line(AI_SIDE), line({ plan: "split", ...AI_SIDE }), line({ plan: "nudge", ...AI_SIDE }), line({ plan: "merge", into: INTO }), line({ plan: "rest" }), line({ plan: "drop" }), line({ plan: null })],
    ["きょう始める。まず、5分で出来る事だけ", "きょう始める。事業AIにも手伝いを頼む", "事業AIに、先に一部をやってもらう", "事業AIに、返事を頼む", "同じ話のタスクと、1つにまとめる", "今はやらない。「いつか」に移しておく", "もうやらない事にする", null]
  );
  const rows = (over: Partial<Words>) => stallRows(words(over)).map((r) => `${r.label}: ${r.text}`);
  assert.deepEqual(rows(AI_SIDE), ["あなたの分: 日を1つ返す", "事業AIの分: 空きを調べる"]);
  // AI が先に動く案は、AI の分を上に出す
  assert.deepEqual(rows({ plan: "split", ...AI_SIDE }), ["事業AIの分: 空きを調べる", "あなたの分: 日を1つ返す"]);
  assert.deepEqual(rows({ plan: "nudge", ...AI_SIDE }), ["事業AIの分: 空きを調べる", "あなたの分: 日を1つ返す"]);
  assert.deepEqual([rows({ plan: "merge", into: INTO }), rows({ plan: "rest" }), rows({ plan: "drop" }), rows({ step: null })], [["#12 に書き足す事: 日を1つ返す"], ["それでも続けるなら: 日を1つ返す"], ["それでも続けるなら: 日を1つ返す"], []]);
});

test("ボタンの言葉(#1775): 押すと何が起きるかを、ボタンの下に書く", () => {
  const act = (over: Partial<Words>) => [stallActLabel(words(over)), stallPressLine(words(over))];
  assert.deepEqual(act({}), ["きょう始める", "押すと、このタスクがホームの「今日やる」に入ります"]);
  assert.deepEqual(act(AI_SIDE), ["きょう始めて、事業AIにも頼む", "押すと、このタスクがホームの「今日やる」に入ります。事業AIには、手伝いの頼みが届きます"]);
  assert.deepEqual(act({ plan: "split", ...AI_SIDE }), ["事業AIに任せる", "押すと、上の「事業AIの分」だけが新しいタスクになって届きます。あなたの分は、このタスクに残ります"]);
  assert.deepEqual(act({ plan: "nudge", ...AI_SIDE }), ["事業AIに返事を頼む", "押すと、「返事をください」というコメントが事業AIに届きます。担当と予定日は変わりません"]);
  assert.deepEqual(act({ plan: "merge", into: INTO }), ["#12 にまとめる", "押すと、残りを #12 に書き写し、このタスクは完了になります。後で元に戻せます"]);
  assert.deepEqual(act({ plan: "rest" }), ["「いつか」に移す", "押すと、このタスクは「いつか」(Backlog)に移り、予定日が消えます。後で元に戻せます"]);
  assert.deepEqual(act({ plan: "drop" }), ["取り下げる", "押すと、このタスクは取り下げになり、一覧から消えます。後で元に戻せます"]);
  assert.deepEqual(act({ plan: null }), ["「今日やる」に入れる", "押すと、このタスクがホームの「今日やる」に入ります"]);
  // AI の質問・報告を待つ物は、開いて答える事が案になる。ほかの案なら、その案のまま
  assert.match(stallPlanLine(words({ waits: "question" }))!, /あなたが質問に答える/);
  assert.match(stallPlanLine(words({ waits: "report" }))!, /あなたが報告を読んで選ぶ/);
  assert.match(stallPressLine(words({ waits: "question" })), /タスクが開きます。質問は/);
  assert.match(stallPressLine(words({ waits: "report", plan: null })), /タスクが開きます。報告は/);
  assert.equal(stallPlanLine(words({ waits: "report", plan: "rest" })), "今はやらない。「いつか」に移しておく");
  // 人間が読めなかった一語(分ける・進める・合流・寝かせる)を、どの案の文にも残さない
  for (const plan of STALL_PLANS) {
    const w = words({ plan, into: INTO, ...AI_SIDE });
    assert.ok(!/分ける|進める|合流|寝かせ|一歩/.test([stallPlanLine(w), stallActLabel(w), stallPressLine(w), ...stallRows(w).map((r) => r.label)].join()), plan);
  }
});

// ---- 見つける ----

test("見つける: 計画に入っていないタスクも見る。予定日が先・いつか・Inbox・済んだ物・個人の持ち場・趣味・繰り返し・他者待ちは見ない", () => {
  const plain = late("本棚の高さを決める");
  late("先の用事", { scheduledDate: "2026-12-25" });
  late("いつかの用事", { status: "backlog" });
  late("仕分け前の用事", { status: "inbox" });
  late("個人の持ち場の用事", { project: "private" });
  late("模型を塗る", { project: "hobby" });
  updateTask(late("返事を待つ用事").id, { waitingFor: "工務店" }, "human");
  updateTask(late("済んだ用事").id, { status: "done" }, "human");
  updateTask(late("毎週の片付け").id, { recur: "week" }, "human");
  getDb().run(sql`UPDATE tasks SET recur_from = 'x' WHERE id = ${late("今週の片付け").id}`);
  late("締切は過ぎたが、予定日を先に決め直した用事", { dueDate: "2026-12-18", scheduledDate: "2026-12-25" });
  assert.deepEqual(seqs(stalled()), [plain.seq]);
  const s = stalled()[0];
  assert.deepEqual([s.signals, s.turn, s.plan, s.line], [["due"], "human", null, "予定日 12/18 を過ぎた・5日 進んでいない"]);
});

test("見つける: 「あとで」・本人だけの質問・「違う」と言われた物・趣味の段がある計画には手を出さない", () => {
  const aside = late("あとで見る用事");
  setAside(aside.id, "human", NOON.getTime() - 60_000);
  const only = late("口座を決める", { assigneeType: "ai", assigneeId: BIZ });
  askQuestion(only.id, "どちらの口座にしますか", ["A", "B"], `ai:${BIZ}`, { humanOnly: true });
  late("【棚】道具を選ぶ");
  mk("【棚】組む", { project: "hobby" });
  assert.deepEqual(seqs(stalled()), []);
  const wrong = late("もう聞かない用事");
  assert.deepEqual(seqs(stalled()), [wrong.seq]);
  savePlainReport("覚え", NOON);
  answerStall(stallReport(NOON)!.items[0].id, "wrong", undefined, "human", NOON);
  assert.deepEqual([...saidWrong()], [wrong.id]);
  assert.deepEqual(seqs(stalled()), []);
});

test("次に動く人: 前の段・開いている子を待つ物は waiting、AI の担当は ai、AI の質問と報告を待つ物・Backlog の物は human", () => {
  const first = late("寸法を測る");
  const second = late("板を買う");
  setPrerequisites(second.id, [first.id], "human");
  const ai = late("板の値段を調べる", { assigneeType: "ai", assigneeId: BIZ });
  const parent = late("棚を作る");
  createTask({ title: "棚の下調べ", status: "todo", parentId: parent.id }, "human");
  const turn = Object.fromEntries(stalled().map((s) => [s.task.id, s.turn]));
  assert.deepEqual([turn[first.id], turn[second.id], turn[ai.id], turn[parent.id]], ["human", "waiting", "ai", "waiting"]);
  assert.deepEqual(stallQueue(NOON).ask.map((s) => s.task.id), [first.id], "前の段を待つ物は聞かない");
  assert.equal(ownerOf({ status: "waiting", assigneeType: "ai" }), "human");
  assert.equal(ownerOf({ status: "doing", assigneeType: "ai", reportedAt: "x" }), "human");
  assert.equal(ownerOf({ status: "doing", assigneeType: "ai", reportedAt: null }), "ai");
  assert.equal(ownerOf({ status: "backlog", assigneeType: "ai" }), "human");
});

test("動いたか: 予定日を動かした事と、人間の番の間に AI が材料を足した事は数えない。人間のコメント・中身の更新は数える", () => {
  const t = mk("献立を決める", {}, 10);
  const p = () => progressOf([getTask(t.id)!], NOON).get(t.id)!;
  assert.equal(p().at, ago(10));
  for (const d of [6, 4, 2]) move(t.id, ago(d));
  assert.deepEqual([p().at, p().moves, p().movedSince], [ago(10), 3, true], "予定日を動かしても、進んだ事にならない");
  addComment(t.id, "材料を足しました", `ai:${BIZ}`);
  stamp(ago(1.5));
  assert.deepEqual([p().at, p().materials], [ago(10), 1]);
  addComment(t.id, "アプリの覚え書き", "chief");
  stamp(ago(1.4));
  assert.equal(p().at, ago(10), "秘書のコメントも数えない");
  updateTask(t.id, { priority: 1 }, "human");
  stamp(ago(1.3));
  assert.equal(p().at, ago(10), "優先度・タグ・題名の直しは、仕分け");
  addComment(t.id, "火曜は魚にする", "human");
  stamp(ago(1.2));
  assert.deepEqual([p().at, p().movedSince, p().materials], [ago(1.2), false, 0]);
  updateTask(t.id, { description: "火曜は魚" }, "human");
  stamp(ago(1));
  assert.equal(p().at, ago(1));
});

test("動いたか: AI の番の間は、AI のコメントも進みに数える。30日より前の延期と、作った日の予定日は数えない", () => {
  const t = mk("宿を比べる", { assigneeType: "ai", assigneeId: BIZ }, 40);
  addComment(t.id, "3軒に絞りました", `ai:${BIZ}`);
  stamp(ago(3));
  move(t.id, ago(31));
  move(t.id, ago(40));
  move(t.id, ago(29));
  const p = progressOf([getTask(t.id)!], NOON).get(t.id)!;
  assert.deepEqual([p.at, p.moves, p.materials], [ago(3), 1, 0]);
  const born = mk("作った日に予定日を直す", {}, 3);
  move(born.id, ago(3));
  assert.equal(progressOf([getTask(born.id)!], NOON).get(born.id)!.moves, 0);
});

test("見つける: 予定日を3回動かした物・後ろで2件が待つ物も拾い、聞く順に並べる", () => {
  const moved = mk("カーテンの色を決める", { scheduledDate: TODAY });
  for (const d of [4, 3, 1]) move(moved.id, ago(d));
  const neck = mk("間取りを決める");
  for (const n of [1, 2]) setPrerequisites(mk(`家具${n}`).id, [neck.id], "human");
  const just = late("電球を買う");
  assert.deepEqual(
    stalled().map((s) => [s.task.id, s.signals]),
    [
      [moved.id, ["moves"]],
      [neck.id, ["behind"]],
      [just.id, ["due"]],
    ]
  );
});

test("動いたか: いつかへ下げた事は、進みに数えない。Todo へ戻した事は数える", () => {
  const t = late("宿を決める");
  const at = () => progressOf([getTask(t.id)!], NOON).get(t.id)!.at;
  const change = (to: string, when: string) => getDb().run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${t.id}, 'human', 'status_change', ${JSON.stringify({ to })}, ${when})`);
  change("backlog", ago(3));
  assert.equal(at(), ago(5));
  change("todo", ago(2));
  assert.equal(at(), ago(2));
});

// ---- 今の詰まりを選ぶ ----

/** 段 a を2件が待つ計画 */
function neckPlan(label: string, days = 5) {
  const a = mk(`【${label}】決める`, {}, days);
  const b = mk(`【${label}】作る`, {}, days);
  const c = mk(`【${label}】配る`, {}, days);
  for (const x of [b, c]) setPrerequisites(x.id, [a.id], "human");
  return { key: `label:${label}`, a, b, c };
}
const pick = (now = NOON) => pickBottlenecks(now);

test("詰まりを選ぶ: 後ろでいちばん多く待たせている段に、訳を付ける。前の段を待つ物は選ばない。続いている間は選び直さず、訳だけ直す", () => {
  const p = neckPlan("棚");
  assert.deepEqual(pick(), { set: 1, moved: 0 });
  const b = bottleneckOfTask(p.a.id)!;
  assert.deepEqual([b.planKey, b.setBy, b.why], [p.key, "chief", "後ろで2件が待つ・5日 進んでいない"]);
  assert.deepEqual(pick(new Date(NOON.getTime() + DAY)), { set: 0, moved: 0 });
  assert.deepEqual([bottleneckOfTask(p.a.id)!.id, bottleneckOfTask(p.a.id)!.why], [b.id, "後ろで2件が待つ・6日 進んでいない"]);
  assert.ok(buildBriefing(p.a.id)!.markdown.includes("の今の詰まりです(秘書が選んだ。後ろで2件が待つ・6日 進んでいない)"));
});

test("詰まりを選ぶ: 動き出したら外す(moved)。止まっている段の無い計画には付けない。済めば resolved", () => {
  const p = neckPlan("棚");
  mk("【机】色を見る", {}, 1);
  mk("【机】届くのを待つ", {}, 1);
  pick();
  assert.equal(activeBottlenecks().length, 1, "動いている計画には付けない");
  const id = bottleneckOfTask(p.a.id)!.id;
  addComment(p.a.id, "白にする", "human");
  stamp(ago(0.5));
  assert.deepEqual(pick(), { set: 0, moved: 1 });
  assert.equal(getBottleneck(id)!.status, "moved");
  assert.deepEqual(pick(new Date(NOON.getTime() + 3 * DAY)), { set: 1, moved: 0 }, "また止まれば、また選ぶ");
  updateTask(p.a.id, { status: "done" }, "human");
  pick();
  assert.equal(activeBottlenecks().some((b) => b.taskId === p.a.id), false);
});

test("詰まりを選ぶ: 人間が決めた段は替えない。「違う」と言われた段はもう選ばず、すぐ次を選ぶ。人間が後から決めた物は言葉の新しいほうを取る", async () => {
  const p = neckPlan("棚");
  const other = late("【棚】棚の置き場を決める");
  setBottleneck(p.key, other.id, NOON);
  assert.deepEqual(pick(), { set: 0, moved: 0 });
  assert.deepEqual(activeBottlenecks().map((b) => [b.taskId, b.setBy]), [[other.id, "human"]]);
  clearBottleneck(p.key, NOON);
  assert.deepEqual(pick(), { set: 1, moved: 0 });
  assert.equal(activeBottlenecks()[0].taskId, p.a.id, "違うと言われた段の次");
  const post = (body: unknown) => bottleneckPost(new NextRequest("http://localhost/api/chief/bottleneck", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  assert.equal((await post({ action: "wrong", plan: p.key })).status, 200);
  assert.deepEqual([saidWrong().has(p.a.id), saidWrong().has(other.id)], [true, true]);
  setBottleneck(p.key, p.a.id, new Date(Date.now() + 1000));
  assert.equal(saidWrong().has(p.a.id), false);
});

test("詰まりを選ぶ: 急ぐ物より、後ろで多く待たせている物を先に。前の段を待つ物は、いちばん多く待たせていても選ばない", () => {
  const p = neckPlan("棚");
  const due = mk("【棚】金具を返す", { dueDate: "2026-12-10" });
  const blocked = mk("【棚】配る人を決める");
  for (const n of [1, 2, 3, 4]) setPrerequisites(mk(`【棚】配る先${n}`).id, [blocked.id], "human");
  setPrerequisites(blocked.id, [mk("鍵を借りる", {}, 0).id], "human");
  assert.equal(stalled()[0].task.id, due.id, "聞く順は、締切を過ぎた物が先");
  assert.equal(stalled().find((s) => s.task.id === blocked.id)!.facts.behind, 4);
  pick();
  assert.deepEqual(activeBottlenecks().map((b) => b.taskId), [p.a.id]);
});

test("詰まりを選ぶ: 人間が決めた段は、止まっていなくても外さない。画面には、誰が選んだかと訳を渡す", () => {
  const p = neckPlan("棚");
  const fresh = mk("【棚】色を見る", {}, 0);
  pick();
  const chief = () => plansWithChief(runningPlans(), NOON).find((x) => x.key === p.key)!.chief.bottleneck!;
  assert.deepEqual([chief().setBy, chief().why], ["chief", "後ろで2件が待つ・5日 進んでいない"]);
  assert.deepEqual(bottleneckReasons(NOON), { [p.a.id]: "今の詰まり・後ろで2件が待つ・5日 進んでいない" });
  setBottleneck(p.key, fresh.id, NOON);
  assert.deepEqual(pick(), { set: 0, moved: 0 });
  assert.deepEqual([chief().taskId, chief().setBy, chief().why], [fresh.id, "human", null]);
  assert.deepEqual(bottleneckReasons(NOON), { [fresh.id]: "今の詰まり" });
});

test("詰まりを選ぶ: 計画が無くなったら、秘書が付けた印を外す", () => {
  const p = neckPlan("棚");
  pick();
  pickBottlenecks(NOON, runningPlans().filter((x) => x.key !== p.key));
  assert.equal(activeBottlenecks().length, 0);
});

// ---- 担当の AI に聞く ----

test("聞く相手: 担当 → 占有した AI → いちばん新しく書いた AI → 起票した AI。名前の分からない AI には聞かない", () => {
  const named = late("調べる", { assigneeType: "ai", assigneeId: `${BIZ}-work` });
  assert.equal(linkedAi(getTask(named.id)!), BIZ, "作業用の子は、受付の親に聞く");
  const wrote = late("人間の用事");
  assert.equal(linkedAi(getTask(wrote.id)!), null);
  addComment(wrote.id, "材料です", `ai:${BIZ}`);
  addComment(wrote.id, "材料です", `ai:${DEV}`);
  addComment(wrote.id, "名前の無い AI", "ai:claude-code:nobody1754");
  assert.equal(linkedAi(getTask(wrote.id)!), DEV);
  const made = createTask({ title: "AI が作った用事", status: "todo", assigneeType: "human" }, `ai:${PRIV}`);
  assert.equal(linkedAi(getTask(made.id)!), PRIV);
  setAiAlias("claude-code:mail", "メールの取り込み");
  const mail = createTask({ title: "メールから作った用事", status: "todo", assigneeType: "human" }, "ai:claude-code:mail");
  assert.equal(linkedAi(getTask(mail.id)!), null, "タスクを読まない AI には聞かない");
  setAiAlias("claude-code:mail", "");
});

test("夕方に聞く: 17時から、1日に3件まで。同じタスクは3日あける。前の段を待つ物・人間の答えを待つ物には聞かない", () => {
  const list = [1, 2, 3, 4].map((n) => late(`比べる${n}`, { assigneeType: "ai", assigneeId: BIZ }));
  const q = late("色を決める", { assigneeType: "ai", assigneeId: BIZ, dueDate: "2026-12-10" });
  askQuestion(q.id, "白と黒のどちらですか", ["白", "黒"], `ai:${BIZ}`);
  const wait = late("その次", { assigneeType: "ai", assigneeId: BIZ, dueDate: "2026-12-10" });
  setPrerequisites(wait.id, [list[0].id], "human");
  assert.equal(askConsults(stalled(), jst(16)).length, 0, "17時より前は聞かない");
  const asked = askConsults(stalled(), jst(17));
  assert.deepEqual(asked.map((c) => c.taskId), list.slice(0, 3).map((t) => t.id));
  assert.equal(asked[0].question, firstQuestion(stalled().find((s) => s.task.id === list[0].id)!));
  assert.equal(asked[1].question, "止まっています(予定日 12/18 を過ぎた・5日 進んでいない)。1) 何で止まっていますか。2) 何が有れば進みますか。");
  assert.equal(askConsults(stalled(), jst(18)).length, 0, "今日の分は終わり");
  assert.deepEqual(askConsults(stalled(), jst(17, "2026-12-21")).map((c) => c.taskId), [list[3].id], "次の日は、まだ聞いていない物だけ");
  assert.equal(askConsults(stalled(), jst(16, "2026-12-23")).length, 0);
  assert.equal(askConsults(stalled(), jst(18, "2026-12-23")).length, 3, "3日たてば、聞き直せる");
});

test("夕方に聞く順: 答えが朝の報告に載る、人間の番の物を先に。空きがあれば、AI だけで進む物にも聞く", () => {
  const ai = [1, 2, 3].map((n) => late(`調べる${n}`, { assigneeType: "ai", assigneeId: BIZ, dueDate: "2026-12-10" }));
  const mine = late("机の色を決める");
  addComment(mine.id, "材料です", `ai:${BIZ}`);
  assert.equal(stalled()[0].task.id, ai[0].id, "聞く順の点は、締切を過ぎた AI の物が上");
  assert.deepEqual(askConsults(stalled(), jst(17)).map((c) => c.taskId), [mine.id, ai[0].id, ai[1].id]);
});

test("答える: 聞かれた AI(と作業用の子)だけが、1回だけ答える。長すぎる答えと秘密は断る。タスクのコメントにはしない", () => {
  const t = late("宿を比べる", { assigneeType: "ai", assigneeId: BIZ });
  const [c] = askConsults(stalled(), jst(17));
  assert.deepEqual(consultsForAi(`ai:${BIZ}`, jst(18)).map((v) => [v.id, v.seq, v.round]), [[c.id, t.seq, 1]]);
  assert.deepEqual(consultsForAi(`ai:${DEV}`, jst(18)), []);
  assert.deepEqual(consultsForAi("human", jst(18)), []);
  throwsWith(() => answerConsult(c.id, "答え", `ai:${DEV}`), /あなたあて/);
  throwsWith(() => answerConsult(999_999, "答え", `ai:${BIZ}`), /あなたあて/);
  throwsWith(() => answerConsult(c.id, "  ", `ai:${BIZ}`), /書いてください/);
  throwsWith(() => answerConsult(c.id, "あ".repeat(401), `ai:${BIZ}`), /400字まで\S*今 401字/);
  throwsWith(() => answerConsult(c.id, "パスワード: hunter2abc", `ai:${BIZ}`), /パスワード/);
  const before = getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM activity_log`)!.n;
  const done = answerConsult(c.id, "日付が決まっていません。日付が有れば、3軒に絞れます", `ai:${BIZ}-work`, jst(19));
  assert.deepEqual([done.answeredBy, done.answeredAt], [`ai:${BIZ}-work`, jst(19).toISOString()]);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM activity_log`)!.n, before);
  throwsWith(() => answerConsult(c.id, "もう1回", `ai:${BIZ}`), /もう答えています/);
  assert.deepEqual(openConsultsFor(`ai:${BIZ}`, jst(20)), []);
});

test("問いが見える間: 36時間まで。済んだタスクの問いは出さない", () => {
  const t = late("宿を比べる", { assigneeType: "ai", assigneeId: BIZ });
  askConsults(stalled(), jst(17));
  assert.equal(openConsultsFor(`ai:${BIZ}`, new Date(jst(17).getTime() + 36 * 3_600_000)).length, 1);
  assert.equal(openConsultsFor(`ai:${BIZ}`, new Date(jst(17).getTime() + 36 * 3_600_000 + 1)).length, 0);
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(openConsultsFor(`ai:${BIZ}`, jst(18)).length, 0);
});

test("2回目の問い: 1回目に答えがある物だけ。往復は2回まで。お金の額は書かせない", () => {
  const t = late("宿を比べる", { assigneeType: "ai", assigneeId: BIZ });
  const err = (r: ReturnType<typeof askAgain>) => ("error" in r ? r.error : "");
  assert.match(err(askAgain(t.id, "どの日ですか", jst(5))), /1回目の答えがまだ/);
  const [c] = askConsults(stalled(), jst(17));
  assert.match(err(askAgain(t.id, "どの日ですか", jst(18))), /1回目の答えがまだ/);
  answerConsult(c.id, "日付がまだです", `ai:${BIZ}`, jst(18));
  assert.match(err(askAgain(t.id, "", jst(19))), /書いてください/);
  assert.match(err(askAgain(t.id, "あ".repeat(121), jst(19))), /120字まで/);
  assert.match(err(askAgain(t.id, "10万円で足りますか", jst(19))), /お金の額/);
  const r = askAgain(t.id, "候補の日は、いつですか", jst(19));
  assert.ok("consult" in r && r.consult.round === 2 && r.consult.aiId === BIZ);
  answerConsult(consultsOf(t.id).at(-1)!.id, "1月の2週目です", `ai:${BIZ}`, jst(20));
  assert.match(err(askAgain(t.id, "もう1つ", jst(21))), /2回まで/);
});

// ---- 朝の回が渡す文と、返ってきた案の確かめ ----

const item = (seq: number | null, over: Record<string, unknown> = {}) => ({ seq, why: "日付が決まっていない", plan: "go", step: "候補の日を1つ返す", ai_part: "", ai_to: "none", merge_into: 0, ...over });
const accept = (items: unknown[], fixes = 0, ask_more: unknown[] = []) => acceptStall({ items, ask_more }, stallQueue(NOON), 1, fixes, NOON);

test("渡す文: 数えて分かる訳・後ろで待つ物・担当の AI の答え・コメント・家族の印・前の答えを入れる", () => {
  const t = late("家族で行く宿を決める", { description: "1月に行く", acceptance: "予約した" });
  setPrerequisites(mk("荷物を詰める").id, [t.id], "human");
  addComment(t.id, "3軒に絞りました", `ai:${PRIV}`);
  const [c] = askConsults(stalled(), jst(17, "2026-12-19"));
  answerConsult(c.id, "日付が決まっていません", `ai:${PRIV}`, jst(18, "2026-12-19"));
  saveReport({ aiOnly: 0, waiting: 0 }, [{ s: stalled()[0], plan: "go", why: "x", step: "y" }], { runId: null, note: null }, jst(5, "2026-12-16"));
  answerStall(getDb().get<{ id: number }>(sql`SELECT id FROM stall_items`)!.id, "reply", "来週決める", "human", jst(9, "2026-12-16"));
  const text = stallContext(NOON, stalled());
  for (const s of [
    `### #${t.seq} 家族で行く宿を決める`,
    "- 止まっている印(アプリが数えた): 予定日 12/18 を過ぎた・後ろで1件が待つ",
    "- 家族と決める事。家族への連絡は、人間がする",
    "(ai_to は private)",
    "荷物を詰める",
    "説明: 1月に行く",
    "終わりの条件: 予約した",
    "3軒に絞りました",
    "→ 「日付が決まっていません」",
    "2026-12-16 の報告 / 案: 進める / 人間が返事を書いた「来週決める」",
    "## 窓で人間が決めた事",
  ])
    assert.ok(text.includes(s), `${s}\n${text}`);
  assert.equal(stallCandidates({ ask: Array.from({ length: 12 }, () => stalled()[0]), aiOnly: 0, waiting: 0 }).length, 8);
});

test("受け取る: 形の合う案を、書いた順に報告へ残す。担当の AI に聞いて作ったかも残す", () => {
  const a = late("宿を決める", { assigneeType: "human" });
  const b = late("棚を捨てる");
  addComment(a.id, "材料です", `ai:${PRIV}`);
  const [c] = askConsults(stalled(), jst(17, "2026-12-19"));
  answerConsult(c.id, "日付がまだです", `ai:${PRIV}`, jst(18, "2026-12-19"));
  assert.equal(askConsults(stalled(), jst(17, "2026-12-19")).length, 0);
  const r = accept([item(b.seq, { plan: "drop", ai_part: "業者を調べる" }), item(a.seq, { ai_part: "3軒の空きを調べる" })], 0, [{ seq: a.seq, question: "候補の日はいつですか" }, { seq: b.seq, question: "聞いていない物" }]);
  assert.deepEqual([r.isError, r.done, r.shown, r.asked], [false, true, [b.seq, a.seq], 1]);
  const v = stallReport(NOON)!;
  assert.deepEqual(
    v.items.map((i) => [i.seq, i.plan, i.why, i.step, i.aiPart, i.aiName, i.asked]),
    [
      [b.seq, "drop", "日付が決まっていない", "候補の日を1つ返す", null, null, false],
      [a.seq, "go", "日付が決まっていない", "候補の日を1つ返す", "3軒の空きを調べる", "プライベートAI", true],
    ]
  );
  assert.equal(v.note, null);
  assert.equal(accept([item(a.seq)]).shown!.length, 0, "今日の報告は1つだけ");
});

test("断る: 一覧に無い番号・同じ番号・4件・長すぎる文・お金の額・送る/払う/公開/家族への連絡・合流先の無い合流・AI の分の無い分ける", () => {
  const a = late("宿を決める");
  const b = late("棚を捨てる");
  const closed = mk("済んだ物");
  updateTask(closed.id, { status: "done" }, "human");
  const bad = (items: unknown[], re: RegExp) => {
    const r = accept(items);
    assert.ok(r.isError && !r.done, r.content);
    assert.match(r.content, re);
  };
  bad([], /1件は選んで/);
  bad([item(9999)], /一覧に無い番号/);
  bad([item(closed.seq)], /一覧に無い番号/);
  bad([item(a.seq), item(a.seq)], /2回選んで/);
  bad([item(a.seq), item(b.seq), item(a.seq), item(b.seq)], /3件まで/);
  bad([item(a.seq, { why: "あ".repeat(81) })], /80字/);
  bad([item(a.seq, { step: "あ".repeat(61) })], /60字/);
  bad([item(a.seq, { why: "予算の10万円が決まっていない" })], /額/);
  bad([item(a.seq, { plan: "later" })], /6つから/);
  bad([item(a.seq, { plan: "split" })], /ai_part/);
  bad([item(a.seq, { ai_part: "空きを調べる" })], /ai_to/);
  for (const part of ["申込みの文を送る", "宿を予約する", "代金を支払う", "記事を公開する", "古い記録を削除する"]) bad([item(a.seq, { ai_part: part, ai_to: "private" })], /人間がします/);
  bad([item(a.seq, { ai_part: "妻に聞く", ai_to: "private" })], /家族への連絡/);
  for (const into of [0, a.seq, closed.seq, 99999]) bad([item(a.seq, { plan: "merge", merge_into: into })], /merge_into/);
  assert.equal(hasReport(TODAY), false, "断った回は、何も残さない");
  // 下書き・調べ物は受け取る
  assert.equal(accept([item(a.seq, { ai_part: "申込みの文の下書きを作る", ai_to: "private" })]).done, true);
});

test("直させるのは2回まで。その後は、形の合う物だけを受け取る(1つも合わなければ、まだ断る)", () => {
  const a = late("宿を決める");
  assert.equal(accept([item(a.seq), item(9999)], STALL_FIXES_MAX - 1).done, false);
  assert.equal(accept([item(9999)], STALL_FIXES_MAX).done, false);
  const r = accept([item(a.seq), item(9999)], STALL_FIXES_MAX);
  assert.deepEqual([r.done, r.shown], [true, [a.seq]]);
});

test("家族への連絡の言い方: 「妻に聞く」は当たり、「家族への聞き方の下書き」は当たらない", () => {
  for (const s of ["妻に聞く", "家族へ伝える", "両親と相談する"]) assert.equal(contactsFamily(s), true, s);
  for (const s of ["家族への聞き方の下書きを作る", "姉妹店に聞く", "家族の予定を調べる"]) assert.equal(contactsFamily(s), false, s);
});

test("回の道具と決まり文: 読む道具と propose_stall だけ。書く道具は渡さない。人間を責めない・家族への連絡は人間", () => {
  const names = STALL_TOOLS.map((t) => t.name);
  assert.deepEqual(names, [...names].sort());
  assert.ok(names.includes("propose_stall") && names.includes("search_tasks"));
  assert.ok(!names.some((n) => ["propose_task", "propose_route", "propose_order", "propose_judgment", "propose_edit"].includes(n)), names.join());
  assert.deepEqual(PROPOSE_STALL.input_schema.required, ["items", "ask_more"]);
  for (const s of ["押すまで、何も変わらない", "人間を責めない", "数を埋めない", "propose_stall"]) assert.ok(CLONE_STALL_SYSTEM.includes(s), s);
  assert.ok(!/haruki|ハルキ/i.test(CLONE_STALL_SYSTEM + JSON.stringify(PROPOSE_STALL)));
});

test("受け取る: 聞いたが答えの無い物は、聞いて作った事にしない", () => {
  const t = late("宿を決める");
  addComment(t.id, "材料です", `ai:${PRIV}`);
  assert.equal(askConsults(stalled(), jst(17, "2026-12-19")).length, 1);
  accept([item(t.seq)]);
  assert.equal(only().asked, false);
});

// ---- 朝の報告 ----

const at7 = jst(7);
const report = (picks: StallPick[] = stallQueue(NOON).ask.map((s) => ({ s })), now = jst(5)) => saveReport({ aiOnly: 4, waiting: 6 }, picks, { runId: 1, note: null }, now);
const only = (now = NOON) => stallReport(now)!.items[0];

test("朝の報告: 7時から見える。多くて3件。1日に1つ。AI だけで進む物と前の段を待つ物は数だけ", () => {
  for (let n = 1; n <= 5; n++) late(`決める${n}`);
  late("AI が調べる", { assigneeType: "ai", assigneeId: BIZ });
  const q = stallQueue(NOON);
  assert.deepEqual([q.ask.length, q.aiOnly, q.waiting], [5, 1, 0]);
  assert.equal(report(), true);
  assert.equal(report(), false, "2つ目は残さない");
  assert.equal(stallReport(new Date(at7.getTime() - 1)), null, "7時より前は出さない");
  const v = stallReport(at7)!;
  assert.deepEqual([v.day, v.items.length, v.aiOnly, v.waiting], [TODAY, 3, 4, 6]);
  assert.equal(stallReport(jst(8, "2026-12-21")), null, "次の日は、次の報告");
});

test("朝の報告の1件: 後ろで待つ物(開いている物だけ3件)・合流する先・AI の質問か報告を待つ物の印", () => {
  const t = late("間取りを決める");
  const after = [1, 2, 3, 4, 5].map((n) => mk(`家具${n}`));
  for (const x of after) setPrerequisites(x.id, [t.id], "human");
  updateTask(after[0].id, { status: "archived" }, "human");
  const into = mk("家の計画");
  report([{ s: stalled()[0], plan: "merge", intoId: into.id, why: "x", step: "y" }]);
  assert.deepEqual(only().behind.map((b) => b.title), ["家具2", "家具3", "家具4"]);
  assert.deepEqual([only().into!.seq, only().waits], [into.seq, null]);
  getDb().run(sql`UPDATE tasks SET status = 'waiting' WHERE id = ${t.id}`);
  assert.equal(only().waits, "question");
  getDb().run(sql`UPDATE tasks SET status = 'doing', reported_at = ${ago(1)} WHERE id = ${t.id}`);
  assert.equal(only().waits, "report");
});

test("答える前に動いた物は「済みました」などと出し、聞く数から外す。報告より前の動きでは変えない", () => {
  const t = late("宿を決める");
  report();
  assert.equal(only().outcome, null);
  const say = () => [only().outcome, only().done];
  addComment(t.id, "2軒目にする", "human");
  stamp(jst(9).toISOString());
  assert.deepEqual(say(), ["closed", "この報告の後に、動きがありました"]);
  assert.equal(stallDigestLine(NOON), null);
  for (const [status, line] of [["backlog", "「いつか」に移しました"], ["archived", "取り下げました"], ["done", "済みました"]]) {
    getDb().run(sql`UPDATE tasks SET status = ${status} WHERE id = ${t.id}`);
    assert.deepEqual(say(), ["closed", line]);
  }
});

test("朝のまとめの1行と、窓の秘書が読む文: 答えていない物だけを通知に入れる。通知は増やさない", () => {
  const a = late("宿を決める", { dueDate: "2026-12-18" });
  const b = late("棚を捨てる");
  assert.equal(stallDigestLine(at7), null, "報告が無い日は、出さない");
  report([{ s: stalled()[0], why: "日付がまだ", plan: "go", step: "日を1つ返す", aiPart: "空きを調べる", aiId: PRIV }, { s: stalled()[1] }]);
  assert.equal(stallDigestLine(jst(6)), null);
  assert.equal(stallDigestLine(at7), `🧭 秘書から、きょう聞く事 2件: #${a.seq} 宿を決める / #${b.seq} 棚を捨てる`);
  answerStall(only().id, "wrong", undefined, "human", at7);
  assert.equal(stallDigestLine(at7), `🧭 秘書から、きょう聞く事 1件: #${b.seq} 棚を捨てる`);
  const lines = stallLines(at7);
  assert.equal(lines[0], "秘書の朝の報告(きょう人間に聞いた事):");
  assert.ok(lines[1].includes("訳: 日付がまだ / 案: きょう始める。プライベートAIにも手伝いを頼む / あなたの分: 日を1つ返す / プライベートAIの分: 空きを調べる / 今: この物は、もう聞きません"), lines[1]);
  assert.ok(lines[2].endsWith("まだ答えていない"));
  assert.deepEqual(stallLines(jst(6)), []);
});

// ---- 人間の答え ----

const one = (extra: Partial<StallPick> = {}) => {
  report([{ s: stalled()[0], why: "日付がまだ", plan: "go", step: "日を1つ返す", ...extra }]);
  return only().id;
};
const act = (id: number, a: string, text?: string) => {
  answerStall(id, a, text, "human", NOON);
  return only();
};
const lastComment = (id: string) => {
  const r = getDb().get<{ actor: string; detail: string }>(sql`SELECT actor, detail FROM activity_log WHERE task_id = ${id} AND action = 'comment' ORDER BY id DESC LIMIT 1`);
  return r ? { actor: r.actor, ...(JSON.parse(r.detail) as { text: string; to?: string }) } : null;
};

test("進める: 今日やるに上げ、AI がする事を担当の AI に頼む(人間のコメント)。AI の番になるまで、状態と担当は変えない", () => {
  const t = late("宿を決める");
  const it = act(one({ aiPart: "空きを調べる", aiId: PRIV }), "use");
  assert.deepEqual([it.outcome, it.done, it.canUndo], ["used", "「今日やる」に入れました。プライベートAIに頼みました", false]);
  const now = getTask(t.id)!;
  assert.deepEqual([isTodayOn(now, todayKey(NOON)), now.status, now.assigneeType], [true, "todo", "human"]);
  const c = lastComment(t.id)!;
  assert.deepEqual([c.actor, c.to, c.text], ["human", PRIV, "秘書の案で進めます。\n最初の一歩: 日を1つ返す\nAI がする事: 空きを調べる"]);
  // 頼まれた AI の「返信待ち」の欄に出る。ほかの AI には出ない。占有はさせない
  const row = sessionView(`ai:${PRIV}`).buckets.needsResponse.find((v) => v.id === t.id)!;
  assert.deepEqual([row.detail?.sentByHuman, row.detail?.canStart], [true, false]);
  assert.ok(!sessionView(`ai:${BIZ}`).buckets.needsResponse.some((v) => v.id === t.id));
  const phase = () => aiFeedColumn(PRIV, "プライベートAI").threads.find((x) => x.task.id === t.id)?.phase;
  assert.equal(phase(), "ai", "AI の画面では、AI の番に置く");
  addComment(t.id, "空きは2軒です", `ai:${PRIV}`);
  assert.notEqual(phase(), "ai");
  assert.ok(!sessionView(`ai:${PRIV}`).buckets.needsResponse.some((v) => v.id === t.id), "返したら消える");
});

test("進める: AI がする事が無ければ、今日やるに上げるだけ。AI の質問を待つ物には、コメントを書かない", () => {
  const t = late("宿を決める");
  assert.equal(act(one(), "use").done, "「今日やる」に入れました");
  assert.equal(lastComment(t.id), null);
  getDb().run(sql`DELETE FROM stall_reports`);
  getDb().run(sql`DELETE FROM stall_items`);
  getDb().run(sql`UPDATE tasks SET status = 'waiting', today_on = NULL WHERE id = ${t.id}`);
  assert.equal(act(one({ aiPart: "空きを調べる", aiId: PRIV }), "use").done, "「今日やる」に入れました");
  assert.equal(lastComment(t.id), null);
});

test("分ける: AI の分を子のタスクにして渡す", () => {
  const t = late("棚を作る");
  const it = act(one({ plan: "split", aiPart: "板の値段を比べる", aiId: BIZ }), "use");
  const child = getDb().get<{ seq: number; assignee_id: string; status: string }>(sql`SELECT seq, assignee_id, status FROM tasks WHERE parent_id = ${t.id}`)!;
  assert.deepEqual([child.assignee_id, child.status], [BIZ, "todo"]);
  assert.equal(it.done, `事業AIに任せました(#${child.seq} の新しいタスク)。あなたの分は、このタスクに残っています`);
  assert.equal(it.canUndo, false);
});

/** 人間が「始める」と書いたのに、担当の AI が返していないタスク(#1775 のきっかけの形) */
function unanswered() {
  const t = late("練習を始める", { steps: ["このタスクのコメントに `始める` と書く(AI が案内を返す)", "案内の通りに動かす"] });
  addComment(t.id, "案内を作れます", `ai:${PRIV}`);
  stamp(ago(4));
  addComment(t.id, "始める", "human");
  stamp(ago(3));
  return t;
}

test("返事を頼む(#1775): AI あてのコメントだけを書く。担当・状態・予定日は変えず、今日やるにも入れない", () => {
  const t = unanswered();
  const it = act(one({ plan: "nudge", aiPart: "始める手順を書く", aiId: PRIV }), "use");
  assert.deepEqual([it.done, it.canUndo], ["プライベートAIに、返事を頼みました", false]);
  const c = lastComment(t.id)!;
  assert.deepEqual([c.actor, c.to], ["human", PRIV]);
  assert.match(c.text, /^返事をください。[\s\S]*頼みたい事: 始める手順を書く$/);
  const now = getTask(t.id)!;
  assert.deepEqual([now.status, now.assigneeType, now.scheduledDate, isTodayOn(now, todayKey(NOON))], ["todo", "human", "2026-12-18", false]);
  assert.ok(sessionView(`ai:${PRIV}`).buckets.needsResponse.some((v) => v.id === t.id));
  assert.ok(!getDb().get(sql`SELECT id FROM tasks WHERE parent_id = ${t.id}`), "新しいタスクは作らない");
});

test("返事を頼む(#1775): AI の質問が届いた後と、頼む AI がいない時は断る", () => {
  const t = unanswered();
  const id = one({ plan: "nudge", aiPart: "始める手順を書く", aiId: PRIV });
  getDb().run(sql`UPDATE tasks SET status = 'waiting' WHERE id = ${t.id}`);
  throwsWith(() => act(id, "use"), /質問に答えて/);
  getDb().run(sql`UPDATE tasks SET status = 'todo' WHERE id = ${t.id}`);
  getDb().run(sql`UPDATE stall_items SET ai_id = NULL WHERE id = ${id}`);
  throwsWith(() => act(id, "use"), /AI が見つかりません/);
});

test("訳と案をつなぐ(#1775): AI の返事を待つ物に、進める・AI の分の切り出しは受け取らない", () => {
  const t = unanswered();
  assert.match(stallContext(NOON, stalled()), /人間が .+ に書いた「始める」に、AI がまだ返していない\(案は nudge\)/);
  for (const plan of ["go", "split"]) {
    const r = accept([item(t.seq, { plan, ai_part: "手順を書く" })]);
    assert.ok(r.isError && /nudge/.test(r.content), r.content);
  }
  assert.match(accept([item(t.seq, { plan: "nudge" })]).content, /何を返してほしいか/);
  const ok = accept([item(t.seq, { plan: "nudge", ai_part: "始める手順を書く" })]);
  assert.ok(ok.done && !ok.isError, ok.content);
  const v = stallReport(NOON)!.items[0];
  assert.deepEqual([v.plan, v.aiPart, v.aiName], ["nudge", "始める手順を書く", "プライベートAI"]);
});

test("訳と案をつなぐ(#1775): 訳に「AI の返事が無い」と書いた時も同じ。ほかの訳は、今までどおり受け取る", () => {
  const t = late("宿を決める");
  addComment(t.id, "材料です", `ai:${PRIV}`);
  stamp(ago(3));
  assert.doesNotMatch(stallContext(NOON, stalled()), /AI がまだ返していない/);
  for (const why of ["AI の案内が見当たらない", "担当からの返事を待っている", "AI の回答がまだ来ていない"]) assert.match(accept([item(t.seq, { why, plan: "split", ai_part: "空きを調べる" })]).content, /nudge/, why);
  assert.ok(accept([item(t.seq, { why: "AI の案内を読んだが、日付が決まっていない", plan: "split", ai_part: "空きを調べる" })]).done);
});

test("返事を頼む(#1775): 人間が質問に答える番の物には、選べない", () => {
  const t = late("宿を比べる", { assigneeType: "ai", assigneeId: BIZ, dueDate: "2026-12-18" });
  askQuestion(t.id, "どちらにしますか", ["A", "B"], `ai:${BIZ}`);
  assert.match(accept([item(t.seq, { plan: "nudge", ai_part: "比べた表を書く" })]).content, /人間が答える番/);
});

test("合流する: 合流先に残りを書いて片付け、元に戻せる。合流先が済んでいたら断る", () => {
  const t = late("棚の色を決める");
  const into = mk("棚を作る");
  const id = one({ plan: "merge", intoId: into.id, step: "色は白にする" });
  assert.deepEqual([act(id, "use").done, only().canUndo], [`#${into.seq} にまとめました`, true]);
  assert.equal(getTask(t.id)!.status, "done");
  const said = getDb().all<{ detail: string }>(sql`SELECT detail FROM activity_log WHERE task_id = ${into.id} AND action = 'comment'`).map((r) => r.detail).join();
  assert.ok(said.includes(`#${t.seq}「棚の色を決める」を、ここにまとめました。残り: 色は白にする`), said);
  assert.equal(act(id, "undo").outcome, null);
  assert.equal(getTask(t.id)!.status, "todo");
  updateTask(into.id, { status: "done" }, "human");
  throwsWith(() => act(id, "use"), /もう済んでいます/);
});

test("寝かせる: いつか(Backlog)へ下げ、予定日を外す。元に戻すと、状態と予定日が戻る。その後に動いた物は戻さない", () => {
  const t = late("棚を捨てる");
  const id = one({ plan: "rest" });
  assert.equal(act(id, "use").done, "「いつか」に移しました");
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.scheduledDate], ["backlog", null]);
  assert.equal(act(id, "undo").outcome, null, "戻した記録を「動きがありました」と数えない");
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.scheduledDate], ["todo", "2026-12-18"]);
  act(id, "use");
  updateTask(t.id, { status: "doing" }, "human");
  throwsWith(() => act(id, "undo"), /その後にタスクが動いた/);
});

test("やめる: 取り下げ、元に戻せる", () => {
  const t = late("棚を捨てる");
  const id = one({ plan: "drop" });
  assert.equal(act(id, "use").done, "取り下げました");
  assert.equal(getTask(t.id)!.status, "archived");
  assert.equal(act(id, "undo").outcome, null);
  assert.equal(getTask(t.id)!.status, "todo");
  throwsWith(() => act(id, "undo"), /戻せる物がありません/);
  getDb().run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${t.id}, 'human', 'comment', '{"text":"残す"}', ${new Date(Date.now() + 60_000).toISOString()})`);
  assert.equal(only().outcome, "closed", "戻した後に動けば、済んだ物と見る");
});

test("返事を書く: タスクのコメントになり、担当の AI に届く。空と長すぎる文は断る。2回は答えられない", () => {
  const mine = late("宿を決める", { dueDate: "2026-12-18" });
  addComment(mine.id, "材料です", `ai:${PRIV}`);
  stamp(ago(5));
  const id = one();
  throwsWith(() => act(id, "reply", "  "), /書いてください/);
  throwsWith(() => act(id, "reply", "あ".repeat(1001)), /1000字まで/);
  assert.equal(act(id, "reply", " 来週に回す ").done, "タスクに書き、プライベートAIに届けました");
  assert.deepEqual([lastComment(mine.id)!.text, lastComment(mine.id)!.to], ["来週に回す", PRIV]);
  throwsWith(() => act(id, "use"), /もう答えています/);
  assert.equal(pastItems(mine.id)[0].reply, "来週に回す");
});

test("返事を書く: AI の担当のタスクは、ふつうのコメント(あて先の印なし)。頼む AI がいない物は、タスクに書くだけ", () => {
  const ai = late("宿を比べる", { assigneeType: "ai", assigneeId: BIZ, dueDate: "2026-12-18" });
  askQuestion(ai.id, "どちらにしますか", ["A", "B"], `ai:${BIZ}`);
  assert.equal(act(one(), "reply", "Aで").done, "タスクに書き、事業AIに届けました");
  assert.equal(lastComment(ai.id)!.to, undefined);
  for (const t of ["stall_items", "stall_reports", "questions", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  const lone = late("棚を捨てる");
  assert.equal(act(one(), "reply", "来月").done, "タスクに書きました");
  assert.equal(lastComment(lone.id)!.to, undefined);
});

test("もう聞かない: 押した物は、もう聞かない。元に戻せば、また聞ける。答えるのは人間だけ", () => {
  const t = late("棚を捨てる");
  const id = one();
  assert.throws(() => answerStall(id, "wrong", undefined, `ai:${BIZ}`, NOON), /人間だけ/);
  assert.equal(act(id, "wrong").done, "この物は、もう聞きません");
  assert.equal(saidWrong().has(t.id), true);
  act(id, "undo");
  assert.equal(saidWrong().has(t.id), false);
  throwsWith(() => act(id, "nope"), /act は/);
  throwsWith(() => act(999, "use"), /見つかりません/);
  updateTask(t.id, { status: "done" }, "human");
  throwsWith(() => act(id, "use"), /もう済んでいます/);
});

test("同じ物を聞き続けない: 答えた物は2日あける。答えの無いまま3回載せたら3日休み、その後また聞く。動けば数え直す", () => {
  const t = late("宿を決める");
  const s = () => stalledTasks(NOON).find((x) => x.task.id === t.id)!;
  const id = one();
  act(id, "reply", "あとで決める");
  const day = (n: number) => new Date(NOON.getTime() + n * DAY);
  assert.equal(resting(s(), day(1.9)), true);
  assert.equal(resting(s(), day(2)), false);
  // 答えの無い報告を3日続けて載せる
  getDb().run(sql`DELETE FROM stall_items`);
  getDb().run(sql`DELETE FROM stall_reports`);
  getDb().run(sql`DELETE FROM activity_log WHERE action = 'comment'`);
  for (const d of ["2026-12-18", "2026-12-19"]) report([{ s: s() }], jst(5, d));
  assert.equal(resting(s(), NOON), false, "2回までは、また聞く");
  report([{ s: s() }], jst(5, TODAY));
  assert.equal(resting(s(), jst(12, "2026-12-21")), true);
  assert.equal(resting(s(), jst(12, "2026-12-23")), true);
  assert.equal(resting(s(), jst(12, "2026-12-24")), false, "3日休んだら、また聞く");
  assert.equal(resting({ ...s(), progress: { ...s().progress, at: jst(6, "2026-12-19").toISOString() } }, jst(12, "2026-12-21")), false, "間に動いていれば、数え直す");
  assert.equal(stallQueue(jst(12, "2026-12-21")).ask.length, 0);
});

// ---- 口(API) ----

const req = (body?: unknown, ai = false) =>
  new NextRequest("http://localhost/api/stall", {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(ai ? { authorization: "Bearer sk-1754", "x-actor-id": "claude-code:c1754" } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

test("口: 人間の画面だけ。鍵なし(鍵のある環境)は 401、AI の鍵は 403。答えると、答えた後の報告を返す", async () => {
  const t = createTask({ title: "棚を捨てる", status: "todo", assigneeType: "human", scheduledDate: "2020-01-01" }, "human");
  process.env.API_TOKEN = "sk-1754";
  process.env.APP_PASSWORD = "pw-1754";
  try {
    assert.equal((await stallGet(req())).status, 401);
    assert.equal((await stallPost(req({ id: 1, act: "use" }))).status, 401);
    assert.equal((await stallGet(req(undefined, true))).status, 403);
    assert.equal((await stallPost(req({ id: 1, act: "use" }, true))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
  assert.equal((await stallGet(req())).status, 200);
  assert.equal((await stallPost(req({ id: 999, act: "use" }))).status, 400);
  // 今の時刻が7時より前でも確かめられるよう、行だけを見る
  savePlainReport("覚え", new Date());
  const id = getDb().get<{ id: number }>(sql`SELECT id FROM stall_items`)!.id;
  assert.equal((await stallPost(req({ id, act: "wrong" }))).status, 200);
  assert.equal(pastItems(t.id)[0].outcome, "wrong");
});

// ---- 毎時の仕事と、朝の回 ----

const USAGE = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const reply = (input: unknown): ModelReply => ({ content: [{ type: "tool_use", id: "t1", name: "propose_stall", input }], stop_reason: "tool_use", model: "claude-opus-5-6", usage: USAGE }) as unknown as ModelReply;

test("毎時の仕事: 詰まりを選び、夕方に聞く。朝に聞く物が無い日は、空の報告を残す(昼から聞き始めない)", () => {
  neckPlan("棚");
  assert.deepEqual(runChiefHourly(jst(4)), { set: 1, moved: 0, asked: 0 });
  assert.equal(hasReport(TODAY), false, "5時より前は、まだ決めない");
  runChiefHourly(jst(5));
  assert.equal(hasReport(TODAY), false, "聞く物がある朝は、秘書の回が作る");
  for (const t of TABLES) getDb().run(sql.raw(`DELETE FROM ${t}`));
  runChiefHourly(jst(4));
  assert.equal(hasReport(TODAY), false, "聞く物が無くても、5時より前は決めない");
  runChiefHourly(jst(5));
  assert.equal(hasReport(TODAY), true);
  assert.deepEqual(stallReport(at7), { day: TODAY, items: [], aiOnly: 0, waiting: 0, note: null });
  late("昼に止まった用事");
  assert.equal(stallDue(jst(14)), false);
  assert.equal(stallDue(jst(5, "2026-12-21")), true, "次の朝に聞く");
  late("調べる", { assigneeType: "ai", assigneeId: BIZ });
  assert.equal(runChiefHourly(jst(17)).asked, 1);
});

test("朝の回: 5時から、毎時の回のいちばん先に動く。秘書の案を、報告に残す", async () => {
  const t = late("宿を決める");
  assert.equal(stallDue(jst(4)), false);
  assert.equal(stallDue(jst(5)), true);
  const sent: string[] = [];
  const call: ModelCall = async (params) => {
    const p = JSON.parse(JSON.stringify(params)) as { tools: { name: string }[]; messages: { content: { text?: string }[] }[] };
    sent.push(p.tools.map((x) => x.name).join());
    return p.tools.some((x) => x.name === "propose_stall") ? reply({ items: [item(t.seq)], ask_more: [] }) : ({ content: [{ type: "text", text: "おわり", citations: null }], stop_reason: "end_turn", model: "claude-opus-5-6", usage: USAGE } as unknown as ModelReply);
  };
  setCloneModelForTest(call);
  assert.equal(kickHourly(jst(5), { evenInTests: true }), true);
  await hourlyInFlight();
  assert.ok(sent[0].includes("propose_stall"), "朝の報告を先に");
  const run = listRuns(20).find((r) => r.kind === "stall")!;
  assert.deepEqual([run.status, run.summary], ["ok", `止まっている1件から、きょう聞く事を1件選びました(#${t.seq})。読む道具を0回使いました。`]);
  assert.equal(only().why, "日付が決まっていない");
  assert.deepEqual(chiefCounts().stall, 1);
  assert.equal(stallDue(jst(6)), false);
});

test("朝の回: 失敗したら、もう1回試す。2回失敗した時と、7時を過ぎた時は、数えて分かる事だけの報告を出す", async () => {
  late("宿を決める");
  setCloneModelForTest(async () => {
    throw new Error("boom");
  });
  assert.equal(STALL_TRIES, 2);
  await runHourlyStall(jst(5));
  assert.equal(hasReport(TODAY), false, "1回目の失敗では、まだ出さない");
  await runHourlyStall(jst(6));
  assert.equal(stallReport(at7)!.note, "秘書の見立てを作れませんでした。数えて分かる事だけを出します");
  assert.deepEqual([only().why, only().plan, only().facts], [null, null, "予定日 12/18 を過ぎた・4日 進んでいない"]);
  getDb().run(sql`DELETE FROM stall_reports`);
  getDb().run(sql`DELETE FROM clone_runs`);
  await runHourlyStall(jst(8));
  assert.equal(hasReport(TODAY), true, "7時を過ぎていれば、1回で出す");
});

test("朝の回: 鍵が無い・費用の上限の朝も、数えて分かる事だけの報告を出す", async () => {
  late("宿を決める");
  const [run] = await runHourlyStall(jst(5));
  assert.equal(run.status, "skipped");
  assert.equal(stallReport(at7)!.note, "秘書の見立てを作れませんでした(費用の上限か、鍵の設定)。数えて分かる事だけを出します");
  assert.deepEqual([only().why, only().facts], [null, "予定日 12/18 を過ぎた・4日 進んでいない"]);
  assert.equal(stallDue(jst(6)), false, "もう1つは作らない");
});

test("朝の回: 聞く物が無い時と、今日の報告がある時は、Claude API を呼ばない", async () => {
  let calls = 0;
  setCloneModelForTest(async () => {
    calls++;
    throw new Error("呼んではいけない");
  });
  const none = await startButtonRun(NOON, "stall").done;
  assert.deepEqual([none.status, calls], ["ok", 0]);
  late("宿を決める");
  report();
  const again = await startButtonRun(NOON, "stall").done;
  assert.deepEqual([again.status, again.summary, calls], ["ok", "今日の朝の報告は、もうあります。", 0]);
  assert.ok(claimRun("stall", "hourly", NOON));
});

test("検収・質問に答えた後: 人間の答えは進みに数え、報告から外れる", () => {
  const t = createTask({ title: "宿を比べる", status: "todo", assigneeType: "ai", assigneeId: BIZ, scheduledDate: "2026-12-10" }, "human");
  claimTask(t.id, `ai:${BIZ}`);
  const q = askQuestion(t.id, "どちらにしますか", ["A", "B"], `ai:${BIZ}`);
  getDb().run(sql`UPDATE questions SET created_at = ${ago(3)}`);
  age(t.id, 3);
  assert.equal(stalled()[0].turn, "human");
  answerQuestion(q!.id, "A", "human");
  const s = stalledTasks(new Date()).find((x) => x.task.id === t.id);
  assert.equal(s?.turn ?? "ai", "ai", "答えた後は、AI の番");
  completeTask(t.id, "## 何の話か\n宿の件です。\n\n## あなたの分\nあなたの分は、ありません", `ai:${BIZ}`);
  assert.equal(ownerOf(getTask(t.id)!), "human", "報告は、人間が読む番");
});

// ---- AI の口(MCP) ----

/** MCP の道具を、HTTP の口から1回呼ぶ */
async function mcp(ai: string, name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; text: string }> {
  process.env.API_TOKEN = "sk-1754";
  try {
    const res = await mcpRoute(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: { authorization: "Bearer sk-1754", "x-actor-id": ai, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      })
    );
    const body = await res.text();
    const data = JSON.parse(body.includes("data:") ? body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean).pop()! : body);
    return { isError: data.result?.isError, text: data.result?.content?.[0]?.text ?? JSON.stringify(data.error) };
  } finally {
    delete process.env.API_TOKEN;
  }
}

test("MCP: start_session(のぞきも)と next_ai_tasks に秘書の問いが出て、answer_secretary で答えると消える", async () => {
  // 今の時刻で動く口なので、問いは直に置く
  const t = createTask({ title: "宿を比べる", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  const id = getDb().get<{ id: number }>(sql`INSERT INTO chief_consults (task_id, ai_id, round, question, asked_at) VALUES (${t.id}, ${BIZ}, 1, '何で止まっていますか', ${new Date().toISOString()}) RETURNING id`)!.id;
  const consults = async (tool: string, args: Record<string, unknown> = {}) => (JSON.parse((await mcp(BIZ, tool, args)).text) as { consults?: { id: number; seq: number; question: string }[] }).consults;
  for (const [tool, args] of [["start_session", {}], ["start_session", { peek: true }], ["next_ai_tasks", {}]] as const) {
    const got = await consults(tool, args);
    assert.deepEqual(got?.map((c) => [c.id, c.seq, c.question]), [[id, t.seq, "何で止まっていますか"]], `${tool} ${JSON.stringify(args)}`);
  }
  assert.equal((await mcp(DEV, "answer_secretary", { consult_id: id, answer: "x" })).isError, true, "ほかの AI は答えられない");
  const ok = await mcp(BIZ, "answer_secretary", { consult_id: id, answer: "日付がまだ決まっていません" });
  assert.ok(!ok.isError, ok.text);
  assert.equal(consultsOf(t.id)[0].answer, "日付がまだ決まっていません");
  assert.equal(await consults("start_session"), undefined);
});

test("MCP: 人間が秘書の報告から頼んだ事は、返信待ちの欄に、状態を変えない案内つきで出る", async () => {
  const t = late("宿を決める");
  act(one({ aiPart: "空きを調べる", aiId: PRIV }), "use");
  const v = JSON.parse((await mcp(PRIV, "start_session", {})).text) as { needsResponse?: { task: { seq: number }; sentByHuman?: boolean; canStart?: boolean; hint?: string }[] };
  const row = v.needsResponse?.find((x) => x.task.seq === t.seq);
  assert.ok(row, JSON.stringify(v).slice(0, 800));
  assert.deepEqual([row.sentByHuman, row.canStart], [true, false]);
  assert.match(row.hint ?? "", /人間が、あなたあてに送りました.*mark_read/);
});
