/**
 * #1776: 「今週の目標」を、計画の節目(いつまでに、何ができているか)から自動で出す。
 * - 決まり(lib/milestoneRules.ts): 段の割り振り・速さ・日を直す案・段の新しい日・ホームの並びと文・日程の目盛り
 * - 読み書き(lib/milestones.ts): 担当の AI が案を書く → 人間が よい/違う → 遅れたら日を直す案 → よい で節目と段が動く → 元に戻す
 * - 口: 人間だけの /api/milestones、AI の set_plan_milestones と start_session
 * 計画の名前と節目は、すべて作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, getTask, updateTask, ValidationError } from "../lib/tasks";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { buildBriefing } from "../lib/briefing";
import {
  askTexts,
  asksOf,
  currentMile,
  mileAsk,
  mileStates,
  monthTicks,
  paceLabel,
  paceOf,
  segOf,
  smallLine,
  stepMoves,
  weekLine,
  weekOrder,
  weekSummary,
  type Mile,
  type MileStep,
  type WeekPlan,
} from "../lib/milestoneRules";
import { addNote, answerAsk, answerDraft, milePlans, milesWanted, planMiles, proposeMiles, undoAnswer, weekGoalTexts, weekMileTasks, weekView } from "../lib/milestones";
import { GET, POST } from "../app/api/milestones/route";
import { POST as mcpRoute } from "../app/api/mcp/route";

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
/** 12/29(火)の昼。週は 12/27(日)〜1/2(土) */
const TODAY = "2026-12-29";
const NOW = new Date(2026, 11, 29, 12, 0);
const noon = (d: string) => new Date(`${d}T12:00:00`).toISOString();
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

beforeEach(() => {
  for (const t of ["plan_miles", "plan_mile_answers", "plan_notes", "questions", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});

// ---- 決まり ----

const step = (id: string, o: Partial<MileStep> = {}): MileStep => ({ id, seq: null, title: id, step: Number(id.slice(1)) || 0, status: "todo", dueDate: null, scheduledDate: null, ...o });
const mile = (pos: number, due: string, taskIds: string[], o: Partial<Mile> = {}): Mile => ({ id: `m${pos}`, pos, text: `節目${pos}`, due, firstDue: due, fixed: false, taskIds, fixedIds: [], movedAt: null, ...o });

test("段の割り振り: 決めた節目 → 日の収まる最初の節目 → 最後の節目。段の無い節目は外す", () => {
  const list = mileStates(
    [mile(1, "2027-01-10", []), mile(0, "2026-12-31", ["s1"]), mile(2, "2027-02-01", [])],
    [step("s1", { dueDate: "2027-01-20" }), step("s2", { dueDate: "2027-01-05" }), step("s3"), step("s4", { scheduledDate: "2027-03-01" })]
  );
  assert.deepEqual(list.map((m) => [m.id, m.steps.map((s) => s.id)]), [["m0", ["s1"]], ["m1", ["s2"]], ["m2", ["s3", "s4"]]]);
  const gone = mileStates([mile(0, "2026-12-31", ["x"]), mile(1, "2027-01-10", ["s1"])], [step("s1")]);
  assert.deepEqual(gone.map((m) => m.id), ["m1"], "段が1つも残っていない節目は、済んだとも遅れたとも言えない");
});

test("今の節目は、まだ済んでいない最初の物。全部済めば null", () => {
  const list = mileStates([mile(0, "2026-12-20", ["s1"]), mile(1, "2027-01-10", ["s2", "s3"])], [step("s1", { status: "done" }), step("s2", { status: "done" }), step("s3")]);
  assert.deepEqual(list.map((m) => [m.done, m.total, m.finished]), [[1, 1, true], [1, 2, false]]);
  assert.equal(currentMile(list)!.id, "m1");
  assert.equal(currentMile(mileStates([mile(0, "2026-12-20", ["s1"])], [step("s1", { status: "done" })])), null);
});

test("速さ: 始まりから最後に済んだ日までを、済んだ段の数で割る。1つしか済んでいない計画は決めない", () => {
  assert.equal(paceOf("2026-12-01", ["2026-12-05", "2026-12-13"]), 6);
  assert.equal(paceOf("2026-12-01", ["2026-12-05"]), null);
  assert.equal(paceOf(null, ["2026-12-05", "2026-12-13"]), null);
  assert.equal(paceOf("2026-12-01", ["2026-12-01", "2026-12-01", "2026-12-01", "2026-12-01"]), 0.5, "1日に何段も済んだ計画は、0.5日まで");
  assert.equal(paceOf("2026-01-01", ["2026-06-01", "2026-12-01"]), 30, "長く止まった計画は、30日まで");
  assert.deepEqual([paceLabel(0.5), paceLabel(1), paceLabel(2.6)], ["1日に約2件", "タスク1件に約1日", "タスク1件に約3日"]);
});

const late = () => mileStates([mile(0, "2026-12-31", ["s1", "s2", "s3"]), mile(1, "2027-01-05", ["s4", "s5"]), mile(2, "2027-03-01", ["s6"])], [
  step("s1", { status: "done" }),
  step("s2", { dueDate: "2026-12-26" }),
  step("s3", { dueDate: "2026-12-30" }),
  step("s4", { dueDate: "2027-01-03" }),
  step("s5"),
  step("s6", { dueDate: "2027-03-01" }),
]);

test("遅れの案: 段が締切を過ぎたら、今日から「1段の日数 × 残りの段」。後ろも順に動き、余裕のある節目は動かさない", () => {
  const a = mileAsk(late(), TODAY, 4)!;
  assert.deepEqual([a.kind, a.no, a.lateSteps, a.total, a.days, a.stuck], ["late", 0, 1, 3, 3, false]);
  assert.deepEqual(a.moves.map((m) => [m.id, m.from, m.to]), [["m0", "2026-12-31", "2027-01-06"], ["m1", "2027-01-05", "2027-01-14"]]);
  const t = askTexts(a, TODAY);
  assert.equal(t.late, "タスク3件のうち1件が、締切を3日過ぎています");
  assert.equal(t.question, "①の日を、12/31 から 1/6 に動かしますか");
  assert.equal(t.note, "この計画は、今までタスク1件に約4日かかっています。後ろも動き、②は 1/14 になります。");
});

test("遅れの案: 節目の日に間に合うなら、節目は動かさず、過ぎた段だけ置き直す", () => {
  const a = mileAsk(late(), TODAY, 1)!;
  assert.deepEqual([a.kind, a.moves.length], ["late", 0]);
  assert.equal(askTexts(a, TODAY).question, "①の日には、間に合いそうです。過ぎたタスクの日だけ、置き直しますか");
  assert.deepEqual(stepMoves(late(), a, TODAY), [{ id: "s2", dueDate: "2026-12-31" }]);
});

test("遅れの案: 速さが分からない計画は、残りの日が段の数より少ない時だけ、遅れた日数を後ろへ足す", () => {
  const a = mileAsk(late(), TODAY, null)!;
  assert.deepEqual(a.moves, [], "残り2日で2段なので、間に合うと見る");
  const b = mileAsk(late(), "2026-12-30", null)!;
  assert.deepEqual(b.moves.map((m) => m.to), ["2027-01-04", "2027-01-09", "2027-03-05"]);
  assert.match(askTexts(b, "2026-12-30").note!, /^済んだタスクがまだ少ないので、遅れた日数だけ後ろへ動かします。/);
  const over = mileStates([mile(0, "2026-12-28", ["s1"])], [step("s1")]);
  assert.deepEqual(mileAsk(over, TODAY, null)!.moves.map((m) => m.to), ["2026-12-30"], "1日過ぎた節目でも、新しい日は明日から先");
});

test("外との約束の日: 節目は動かさない。足りない日数だけを書く。もう過ぎた時は、押す物を出さない", () => {
  const fixedLast = late().map((m) => (m.id === "m1" ? { ...m, fixed: true } : m));
  const a = mileAsk(fixedLast, TODAY, 4)!;
  assert.deepEqual(a.moves.map((m) => m.id), ["m0"]);
  assert.deepEqual(a.short, [{ no: 1, due: "2027-01-05", days: 9 }]);
  assert.match(askTexts(a, TODAY).note!, /②の 1\/5 は、外との約束の日なので動かしません。今の速さだと、9日足りません。/);
  const cur = late().map((m) => (m.id === "m0" ? { ...m, fixed: true } : m));
  assert.deepEqual([mileAsk(cur, TODAY, 4)!.moves.length, mileAsk(cur, TODAY, 4)!.short[0].days], [0, 6]);
  const stuck = mileAsk(cur, "2027-01-02", 4)!;
  assert.equal(stuck.stuck, true);
  assert.equal(askTexts(stuck, "2027-01-02").question, null);
});

test("予定が節目の日より後なら、超えた日数だけ節目を後ろへ", () => {
  const list = mileStates([mile(0, "2026-12-31", ["s1", "s2"]), mile(1, "2027-01-02", ["s3"]), mile(2, "2027-02-01", ["s4"])], [step("s1", { dueDate: "2027-01-03" }), step("s2"), step("s3"), step("s4")]);
  const a = mileAsk(list, TODAY, 4)!;
  assert.equal(a.kind, "over");
  assert.deepEqual(a.moves.map((m) => [m.id, m.to]), [["m0", "2027-01-03"], ["m1", "2027-01-05"]]);
  assert.equal(askTexts(a, TODAY).late, "タスク2件のうち1件の予定が、①の日より後です");
  assert.equal(mileAsk(list.map((m) => ({ ...m, fixed: m.id === "m0" })), TODAY, 4), null, "外との約束の日は、段の予定に合わせて動かさない");
  assert.deepEqual(stepMoves(list, a, TODAY), [], "段の予定は、人間か AI が置いた物なので変えない(日の無い段も)");
});

test("前の節目が3日以上早く済んだら、前倒しの案。古い話は出さない", () => {
  const list = mileStates([mile(0, "2027-01-05", ["s1"]), mile(1, "2027-01-20", ["s2", "s3"])], [step("s1", { status: "done" }), step("s2", { dueDate: "2027-01-12" }), step("s3", { dueDate: "2027-01-20" })]);
  const a = mileAsk(list, TODAY, 3, {}, { m0: "2026-12-28" })!;
  assert.deepEqual([a.kind, a.days, a.moves[0].to], ["early", 8, "2027-01-04"]);
  assert.equal(askTexts(a, TODAY).question, "②の日を、1/20 から 1/4 に早めますか");
  assert.deepEqual(stepMoves(list, a, TODAY).map((s) => s.dueDate), ["2026-12-29", "2027-01-04"], "節目と同じ日数だけ早め、今日より前には置かない");
  assert.equal(mileAsk(list, TODAY, 3, {}, { m0: "2026-12-20" }), null);
  assert.equal(mileAsk(list, TODAY, 3, {}, { m0: "2027-01-03" }), null, "2日だけ早い時は聞かない");
});

test("同じ節目の案は、7日に1回まで。遅れが無ければ出さない", () => {
  assert.equal(mileAsk(late(), TODAY, 4, { m0: "2026-12-23" }), null);
  assert.ok(mileAsk(late(), TODAY, 4, { m0: "2026-12-22" }));
  assert.equal(mileAsk(late(), "2026-12-26", 1), null);
});

test("段の新しい日: 過ぎた段は、新しい日までに並べ直す。作業中の段は締切だけ。外との約束の段は動かさない", () => {
  const list = mileStates(
    [mile(0, "2026-12-28", ["s1", "s2", "s3", "s4"], { fixedIds: ["s4"] }), mile(1, "2027-01-02", ["s5"])],
    [
      step("s1", { dueDate: "2026-12-20", scheduledDate: "2026-12-19", status: "doing" }),
      step("s2", { dueDate: "2026-12-25", scheduledDate: "2026-12-23" }),
      step("s3", { scheduledDate: "2026-12-27" }),
      step("s4", { dueDate: "2026-12-27" }),
      step("s5", { dueDate: "2027-01-02" }),
    ]
  );
  const a = mileAsk(list, TODAY, 2)!;
  assert.deepEqual(a.moves.map((m) => m.to), ["2027-01-06", "2027-01-08"]);
  assert.deepEqual(stepMoves(list, a, TODAY), [
    { id: "s1", dueDate: "2027-01-01" },
    { id: "s2", dueDate: "2027-01-03", scheduledDate: "2027-01-01" },
    { id: "s3", scheduledDate: "2027-01-06" },
    { id: "s5", dueDate: "2027-01-08" },
  ]);
});

const wp = (key: string, o: Partial<WeekPlan> = {}): WeekPlan => ({ key, name: key, theme: null, kind: "mile", mile: { id: key, no: 0, text: `${key}ができる`, due: "2026-12-31", total: 3, done: 1 }, after: [], steps: [], end: null, ask: null, draft: false, schedule: true, week: "hit", nextDate: null, yours: false, ...o });
const none = { kind: "steps" as const, mile: null };

test("上に出す計画: 今週の節目 → 仮の段・日の案 → あなたの番 → 動く計画。3つまで。動かない計画は別に分ける", () => {
  const ask = mileAsk(late(), TODAY, 4)!;
  const r = weekOrder([
    wp("動く", { week: "moves" }),
    wp("止", { week: "none" }),
    wp("番", { week: "none", yours: true }),
    wp("仮", { ...none, steps: [{ id: "a", title: "段", date: "2026-12-30" }] }),
    wp("案", { week: "moves", ask, mile: { id: "x", no: 1, text: "x", due: "2027-02-01", total: 1, done: 0 } }),
    wp("節目", {}),
  ]);
  assert.deepEqual([r.top, r.moving, r.still].map((l) => l.map((p) => p.key)), [["節目", "仮", "案"], ["番", "動く"], ["止"]]);
});

test("1行の文: 今週に当たる節目だけを並べる。無ければ段の数か「当たる節目はありません」", () => {
  const steps = wp("仮", { ...none, steps: [{ id: "a", title: "棚を測る", date: "2026-12-30" }, { id: "b", title: "板を買う", date: "2026-12-31" }] });
  const later = wp("後", { week: "moves", mile: { id: "x", no: 2, text: "後の物", due: "2027-02-01", total: 1, done: 0 } });
  assert.equal(weekLine([wp("棚"), steps, later]), "棚ができる(12/31)");
  assert.equal(weekSummary([wp("棚"), steps]), "今週: 棚ができる(12/31)");
  assert.equal(weekSummary([steps, later]), "今週のタスク2件");
  assert.equal(weekSummary([later]), "今週に当たる節目はありません");
  assert.equal(smallLine(later), "③ 後の物(2/1 まで)");
  assert.equal(smallLine(steps), "棚を測る(12/30) ほか1つ");
  assert.equal(smallLine(wp("止", { ...none, week: "none", nextDate: "2027-01-15" })), "次は 1/15");
  assert.equal(smallLine(wp("止", { ...none, week: "none" })), "日付の付いたタスクはありません");
  assert.equal(smallLine(wp("終", { ...none, kind: "end", end: { text: "棚が立っている", due: "2027-01-02", left: 2 } })), "棚が立っている(1/2 まで)");
  assert.equal(smallLine(wp("AI", { ...none, week: "moves" })), "AI が作業中");
  const stuck = { ...mileAsk(late(), TODAY, 4)!, stuck: true };
  assert.deepEqual(asksOf([wp("a", { draft: true }), wp("b"), wp("c", { ask: mileAsk(late(), TODAY, 4) }), wp("d", { ask: stuck })]).map((p) => p.key), ["a", "c"]);
});

test("日程: 目盛りは始まりと月の1日。近すぎる物は出さない。棒は前の節目の日から", () => {
  assert.deepEqual(monthTicks("2026-12-09", "2027-02-10"), ["2026-12-09", "2027-01-01", "2027-02-01"]);
  assert.deepEqual(monthTicks("2026-12-28", "2027-02-10"), ["2026-12-28", "2027-02-01"], "12/28 と 1/1 は近い");
  const ms = [{ due: "2026-12-20", finished: true, doneOn: "2026-12-15" }, { due: "2027-01-10", finished: false, doneOn: null }, { due: "2027-01-08", finished: false, doneOn: null }];
  assert.deepEqual(ms.map((_, i) => segOf(ms, i, "2026-12-01")), [
    { from: "2026-12-01", to: "2026-12-15" },
    { from: "2026-12-15", to: "2027-01-10" },
    { from: "2027-01-08", to: "2027-01-08" },
  ]);
});

// ---- 読み書き ----

let n = 0;
/** 題名の頭の【名前】の計画。作った日は 12/9 にする */
function makePlan(steps: { title: string; ai?: string; due?: string; done?: string }[]) {
  const label = `棚づくり${++n}`;
  const list = steps.map((s) => {
    const t = createTask({ title: `【${label}】${s.title}`, status: "todo", assigneeType: s.ai ? "ai" : "human", ...(s.ai ? { assigneeId: s.ai } : {}), ...(s.due ? { dueDate: s.due } : {}) }, "human");
    if (s.done) {
      updateTask(t.id, { status: "done" }, "human");
      getDb().run(sql`UPDATE tasks SET completed_at = ${noon(s.done)} WHERE id = ${t.id}`);
    }
    getDb().run(sql`UPDATE tasks SET created_at = ${noon("2026-12-09")} WHERE id = ${t.id}`);
    return t;
  });
  return { key: `label:${label}`, label, tasks: list, ref: (i: number) => `#${list[i].seq}` };
}
const shelf = () =>
  makePlan([
    { title: "寸法を測る", ai: DEV, done: "2026-12-13" },
    { title: "板を選ぶ", ai: DEV, done: "2026-12-17" },
    { title: "板を切る", ai: DEV, due: "2026-12-27" },
    { title: "組み立てる", due: "2026-12-31" },
    { title: "色を塗る", due: "2027-01-05" },
    { title: "本を並べる" },
  ]);
const draftOf = (p: ReturnType<typeof shelf>) => [
  { text: "棚の形が決まっている", due: "2026-12-20", steps: [p.ref(0), p.ref(1)] },
  { text: "棚が立っている", due: "2026-12-31", steps: [p.ref(2), p.ref(3)] },
  { text: "本が並び、毎日使えている", due: "2027-01-08", steps: [p.ref(4), p.ref(5)] },
];

test("AI が案を書く: 形の決まりを外れた物は断る", () => {
  const p = shelf();
  const d = draftOf(p);
  const bad = (f: (x: ReturnType<typeof draftOf>) => unknown, re: RegExp) => throwsWith(() => proposeMiles(p.label, f(structuredClone(d)) as never, `ai:${DEV}`, NOW), re);
  bad((x) => x.slice(0, 1), /2つから5つ/);
  bad((x) => [...x, ...x], /2つから5つ/);
  bad((x) => ((x[0].text = " "), x), /1つ目の節目の文が空/);
  bad((x) => ((x[1].text = "あ".repeat(41)), x), /2つ目の節目の文は40字まで/);
  bad((x) => ((x[1].text = "板を切る"), x), /タスクの題名と同じ/);
  bad((x) => ((x[1].due = "12/31"), x), /YYYY-MM-DD/);
  bad((x) => ((x[2].due = "2027-02-30"), x), /YYYY-MM-DD/);
  bad((x) => ((x[2].due = "2026-12-30"), x), /前の節目より早く/);
  bad((x) => ((x[2].steps = []), x), /タスクがありません/);
  bad((x) => ((x[2].steps = [p.ref(2)]), x), /ほかの節目にも/);
  bad((x) => ((x[2].steps = ["#99999"]), x), /この計画のタスクではありません/);
  bad((x) => (((x[2] as { fixed_steps?: string[] }).fixed_steps = [p.ref(0)]), x), /fixed_steps/);
  throwsWith(() => proposeMiles("無い計画", d, `ai:${DEV}`, NOW), /走っている計画の中に/);
  assert.equal(milePlans().length, 0);
});

test("案が決まるまで: 担当の AI に1回だけ頼む。書いた後は頼まない。「違う」なら訳を添えて、もう一度頼む", () => {
  const p = shelf();
  assert.deepEqual(milesWanted(`ai:${DEV}`).map((w) => [w.key, w.why, w.note, w.openSteps]), [[p.key, "new", null, 4]]);
  assert.deepEqual(milesWanted(`ai:${BIZ}`), [], "ほかの AI には頼まない");
  const r = proposeMiles(p.label, draftOf(p).slice(0, 2), `ai:${DEV}`, NOW);
  assert.deepEqual([r.miles, r.unassigned], [2, [p.ref(4), p.ref(5)]]);
  assert.deepEqual(milesWanted(`ai:${DEV}`), []);
  assert.deepEqual(planMiles(p.key, NOW)!.miles, [], "人間が押すまで、決まらない");
  const { answer } = answerDraft(p.key, false, undefined, NOW);
  throwsWith(() => addNote(answer, "  "), /訳が空/);
  addNote(answer, "色を塗るのは、やめた");
  assert.deepEqual(milesWanted(`ai:${DEV}`).map((w) => [w.why, w.note]), [["redo", "色を塗るのは、やめた"]]);
  proposeMiles(p.label, draftOf(p), `ai:${DEV}`, NOW);
  assert.equal(planMiles(p.key, NOW)!.draft.length, 3, "前の案は置き換わる");
  answerDraft(p.key, true, undefined, NOW);
  assert.deepEqual(planMiles(p.key, NOW)!.miles.map((m) => [m.text, m.finished, m.doneOn]), [
    ["棚の形が決まっている", true, "2026-12-17"],
    ["棚が立っている", false, null],
    ["本が並び、毎日使えている", false, null],
  ]);
  assert.deepEqual(milesWanted(`ai:${DEV}`), []);
  throwsWith(() => answerDraft(p.key, true, undefined, NOW), /答えを待つ節目の案はありません/);
});

test("残りが2段以下の計画には、節目を頼まない。計画の終わりを出す", () => {
  const p = makePlan([{ title: "予約する", ai: DEV, done: "2026-12-20" }, { title: "行く", ai: DEV, due: "2026-12-31" }, { title: "片づける", ai: DEV }]);
  assert.deepEqual(milesWanted(`ai:${DEV}`), []);
  const w = weekView(NOW).top.find((x) => x.key === p.key)!;
  assert.deepEqual([w.kind, w.week, w.end!.left, w.end!.due], ["end", "hit", 2, "2026-12-31"]);
});

test("ホーム: 節目が決まるまでは、今週の段を仮に出す。決まったら、今の節目を出す", () => {
  const p = shelf();
  const before = weekView(NOW);
  assert.deepEqual([before.weekStart, before.weekEnd], ["2026-12-27", "2027-01-02"]);
  assert.deepEqual([before.top[0].kind, before.top[0].steps.map((s) => s.title), before.top[0].draft], ["steps", ["板を切る", "組み立てる"], false]);
  proposeMiles(p.label, draftOf(p), `ai:${DEV}`, NOW);
  assert.deepEqual([weekView(NOW).top[0].kind, weekView(NOW).top[0].draft], ["steps", true]);
  assert.deepEqual(weekGoalTexts(NOW), []);
  answerDraft(p.key, true, undefined, NOW);
  const w = weekView(NOW).top[0];
  assert.deepEqual([w.kind, w.mile, w.after, w.week], ["mile", { id: w.mile!.id, no: 1, text: "棚が立っている", due: "2026-12-31", total: 2, done: 0 }, [{ no: 2, due: "2027-01-08" }], "hit"]);
  assert.deepEqual(weekGoalTexts(NOW), [`${p.label}: 棚が立っている(12/31 まで)`]);
  assert.deepEqual([...weekMileTasks(TODAY)].sort(), [p.tasks[2].id, p.tasks[3].id].sort());
  assert.match(buildBriefing(p.tasks[2].id)!.markdown, /計画の節目「棚が立っている\(2026-12-31 まで。タスク2件のうち0件が済み\)」に入るタスクです/);
});

test("日を直す案に「よい」: 節目と段の日が動き、はじめに決めた日は残る。元に戻せる", () => {
  const p = shelf();
  proposeMiles(p.label, draftOf(p), `ai:${DEV}`, NOW);
  answerDraft(p.key, true, undefined, NOW);
  const ask = planMiles(p.key, NOW)!.ask!;
  // 12/9 から 12/17 までに2段なので、1段に4日。残り2段で 12/29 から8日
  assert.deepEqual(ask.moves.map((m) => m.to), ["2027-01-06", "2027-01-14"]);
  throwsWith(() => answerAsk(p.key, ask.mileId, true, "2027-01-07", undefined, NOW), /もう変わっています/);
  const r = answerAsk(p.key, ask.mileId, true, "2027-01-06", undefined, NOW);
  assert.equal(r.moved, 2);
  assert.deepEqual(planMiles(p.key, NOW)!.miles.map((m) => [m.due, m.firstDue]), [["2026-12-20", "2026-12-20"], ["2027-01-06", "2026-12-31"], ["2027-01-14", "2027-01-08"]]);
  const dues = () => p.tasks.map((t) => getTask(t.id)!.dueDate);
  assert.deepEqual(dues(), [null, null, "2027-01-06", "2026-12-31", "2027-01-11", null], "まだ過ぎていない段は、そのまま。後ろの節目の段は、同じ日数だけ動く");
  assert.equal(planMiles(p.key, NOW)!.ask, null, "答えた後の7日は出さない");
  assert.deepEqual([weekView(NOW).top[0].week, weekGoalTexts(NOW)], ["moves", []], "来週へ動いた節目は、今週の目標として出さない");
  updateTask(p.tasks[4].id, { dueDate: "2027-01-12" }, "human");
  assert.deepEqual(undoAnswer(r.answer, NOW), { kept: 1 });
  assert.deepEqual(dues(), [null, null, "2026-12-27", "2026-12-31", "2027-01-12", null], "その後に動かした段は、そのまま残す");
  assert.deepEqual(planMiles(p.key, NOW)!.miles.map((m) => m.due), ["2026-12-20", "2026-12-31", "2027-01-08"]);
  throwsWith(() => undoAnswer(r.answer, NOW), /元に戻せる答えがありません/);
});

test("日を直す案に「違う」: 日はそのまま。訳を書いた時だけ、担当の AI が案を作り直す。作り直しても、はじめの日は残る", () => {
  const p = shelf();
  proposeMiles(p.label, draftOf(p), `ai:${DEV}`, NOW);
  answerDraft(p.key, true, undefined, NOW);
  const later = new Date(NOW.getTime() + 60_000);
  const ask = planMiles(p.key, NOW)!.ask!;
  const { answer } = answerAsk(p.key, ask.mileId, false, null, undefined, later);
  assert.equal(getTask(p.tasks[2].id)!.dueDate, "2026-12-27");
  assert.deepEqual(milesWanted(`ai:${DEV}`), []);
  addNote(answer, "板は年明けに届く");
  assert.deepEqual(milesWanted(`ai:${DEV}`).map((w) => [w.why, w.note]), [["redo", "板は年明けに届く"]]);
  const next = draftOf(p);
  next[1].due = "2027-01-10";
  next[2].due = "2027-01-20";
  proposeMiles(p.label, next, `ai:${DEV}`, later);
  assert.deepEqual(planMiles(p.key, NOW)!.miles.map((m) => m.due), ["2026-12-20", "2026-12-31", "2027-01-08"], "新しい案に答えるまでは、前の節目のまま");
  const r = answerDraft(p.key, true, undefined, new Date(NOW.getTime() + 120_000));
  assert.deepEqual(planMiles(p.key, NOW)!.miles.map((m) => [m.due, m.firstDue]), [["2026-12-20", "2026-12-20"], ["2027-01-10", "2026-12-31"], ["2027-01-20", "2027-01-08"]]);
  assert.deepEqual(milesWanted(`ai:${DEV}`), []);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM plan_miles WHERE state = 'on'`)!.n, 3, "前の節目は、控えに回る");
  throwsWith(() => undoAnswer(answer, NOW), /いちばん新しい答えだけ/);
  undoAnswer(r.answer, NOW);
  assert.deepEqual([planMiles(p.key, NOW)!.miles.map((m) => m.due), planMiles(p.key, NOW)!.draft.length], [["2026-12-20", "2026-12-31", "2027-01-08"], 3]);
});

test("計画に入っていない今週の物: 繰り返しと計画の段は数えない", () => {
  shelf();
  createTask({ title: "電球を買う", status: "todo", dueDate: "2026-12-30" }, "human");
  createTask({ title: "資料を集める", status: "todo", assigneeType: "ai", assigneeId: BIZ, scheduledDate: "2026-12-28" }, "human");
  createTask({ title: "花に水をやる", status: "todo", scheduledDate: "2026-12-29", recur: "day" }, "human");
  createTask({ title: "来週の物", status: "todo", dueDate: "2027-01-03" }, "human");
  assert.deepEqual(weekView(NOW).loose.map((t) => [t.title, t.date, t.ai]), [["資料を集める", "2026-12-28", true], ["電球を買う", "2026-12-30", false]]);
});

// ---- 口 ----

const KEY = "sk-1776";
const PW = "pw-1776";
async function withKeys<T>(fn: () => Promise<T>): Promise<T> {
  process.env.API_TOKEN = KEY;
  process.env.APP_PASSWORD = PW;
  try {
    return await fn();
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
}

test("口: 人間だけが読めて、答えられる。AI は 403、鍵なしは 401", () =>
  withKeys(async () => {
    const p = shelf();
    proposeMiles(p.label, draftOf(p), `ai:${DEV}`, NOW);
    const ai = { authorization: `Bearer ${KEY}`, "x-actor-id": DEV };
    const human = { origin: "http://localhost", cookie: `${SESSION_COOKIE}=${issueSession()}` };
    const get = (q: string, headers: Record<string, string>) => GET(new NextRequest(`http://localhost/api/milestones${q}`, { headers }));
    const post = (body: unknown, headers: Record<string, string>) => POST(new NextRequest("http://localhost/api/milestones", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) }));
    assert.deepEqual([(await get("", {})).status, (await get("", ai)).status, (await get("", human)).status], [401, 403, 200]);
    assert.equal((await post({ draft: { plan: p.key, ok: true } }, ai)).status, 403);
    assert.equal((await post({}, human)).status, 400);
    const first = (await (await get("?plan=", human)).json()) as { plan: { key: string }; list: { key: string; draft: boolean }[] };
    assert.deepEqual([first.plan.key, first.list.map((x) => x.draft)], [p.key, [true]]);
    assert.equal((await get("?plan=label:none", human)).status, 404);
    assert.equal((await post({ draft: { plan: p.key, ok: true } }, human)).status, 200);
    assert.equal(planMiles(p.key)!.miles.length, 3);
  }));

test("AI の道具: start_session に頼む計画が出る。set_plan_milestones で案を書く。決まりを外れたら、訳を返す", () =>
  withKeys(async () => {
    const p = shelf();
    const rpc = async (name: string, args: Record<string, unknown>) => {
      const res = await mcpRoute(
        new NextRequest("http://localhost/api/mcp", {
          method: "POST",
          headers: { authorization: `Bearer ${KEY}`, "x-actor-id": DEV, "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        })
      );
      const body = await res.text();
      const data = JSON.parse(body.includes("data:") ? body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean).pop()! : body) as { result: { isError?: boolean; content: { text: string }[] } };
      return { isError: !!data.result.isError, text: data.result.content[0].text };
    };
    const s = JSON.parse((await rpc("start_session", {})).text) as { milestones?: { key: string }[] };
    assert.deepEqual(s.milestones?.map((m) => m.key), [p.key]);
    assert.equal((JSON.parse((await rpc("start_session", { peek: true })).text) as { milestones?: unknown }).milestones, undefined, "のぞきでは省く");
    const bad = await rpc("set_plan_milestones", { plan: p.key, milestones: draftOf(p).slice(0, 1) });
    assert.ok(bad.isError);
    const good = await rpc("set_plan_milestones", { plan: p.key, milestones: draftOf(p) });
    assert.equal(good.isError, false);
    assert.match(good.text, /人間が押すまで、決まりません/);
    assert.equal(planMiles(p.key)!.draft.length, 3);
  }));
