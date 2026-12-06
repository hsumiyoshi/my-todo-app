/**
 * #730: 今日の3つ。毎朝、アプリが出す案を押して選ぶ。夜(22時〜翌4時)は「今日をしめる」。
 * 月曜は今週の目標、年に1回は今年の目標。人間は「今日のはじめ・週次レビューが機能していない」と書いた
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  dayOf,
  DUMP_KEEP_DAYS,
  openDumps,
  linksGoal,
  movePatch,
  rankOf,
  suggest,
  weekEndFor,
  weekLabel,
  goalWeekOf,
  weekResult,
  type DayPlan,
  type Goal,
  type ThreeTask,
} from "../lib/todayThree";

const DAY = "2026-11-18"; // 水曜
let n = 0;
const task = (title: string, extra: Partial<ThreeTask> = {}): ThreeTask => ({
  id: `t${++n}`,
  seq: 100 + n,
  title,
  status: "todo",
  assigneeType: "human",
  waitingFor: null,
  dueDate: null,
  scheduledDate: null,
  timeBlockStart: null,
  priority: null,
  createdAt: `2026-11-01T00:00:${String(n % 60).padStart(2, "0")}.000Z`,
  reportedAt: null,
  ...extra,
});
const goal = (category: string, extra: Partial<Goal> = {}): Goal => ({
  kind: "week",
  period: "2026-11-16",
  category,
  text: `${category}の目標`,
  taskId: null,
  plan: null,
  ...extra,
});
const local = (hhmm: string, date = DAY) => new Date(`${date}T${hhmm}:00`);

test("日付と夜: 22時から夜。0時を過ぎても4時までは前の日の夜", () => {
  assert.deepEqual(dayOf(local("07:00")), { date: DAY, evening: false });
  assert.deepEqual(dayOf(local("21:59")), { date: DAY, evening: false });
  assert.deepEqual(dayOf(local("22:00")), { date: DAY, evening: true });
  assert.deepEqual(dayOf(local("01:30", "2026-11-19")), { date: DAY, evening: true });
  assert.deepEqual(dayOf(local("03:59", "2026-11-19")), { date: DAY, evening: true });
  assert.deepEqual(dayOf(local("04:00", "2026-11-19")), { date: "2026-11-19", evening: false });
});

test("今週の目標の週は日曜から土曜(#1164)。「今週中」は今まで通りその週の日曜で、日曜の夜は次の週の日曜", () => {
  assert.equal(goalWeekOf(DAY), "2026-11-15");
  assert.equal(goalWeekOf("2026-11-15"), "2026-11-15", "日曜が週の始め");
  assert.equal(goalWeekOf("2026-11-16"), "2026-11-15");
  assert.equal(goalWeekOf("2026-11-21"), "2026-11-15", "土曜が週の終わり");
  assert.equal(goalWeekOf("2026-11-22"), "2026-11-22");
  assert.equal(goalWeekOf("2027-01-02"), "2026-12-27", "年をまたぐ");
  assert.equal(weekEndFor(DAY), "2026-11-22");
  assert.equal(weekEndFor("2026-11-21"), "2026-11-22");
  assert.equal(weekEndFor("2026-11-22"), "2026-11-29");
  assert.equal(weekLabel(DAY), "今週中");
  assert.equal(weekLabel("2026-11-22"), "来週中");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("案の順: 締切が近い → 今日の予定 → 昨日の残り → 今週の目標 → 作業中 → 優先度 → 1週間以内の締切", () => {
  const g = goal("robot", { plan: "試作" });
  const list = [
    task("優先度", { priority: 1 }),
    task("作業中", { status: "doing" }),
    task("【試作】腕を組む"),
    task("昨日の残り"),
    task("今日の予定", { scheduledDate: DAY }),
    task("締切が近い", { dueDate: addDays(DAY, 2) }),
    task("来週の締切", { dueDate: addDays(DAY, 6) }),
    task("何でもない"),
  ];
  const left = list.find((t) => t.title === "昨日の残り")!.id;
  const r = suggest(list, { date: DAY, leftover: [left], weekGoals: [g], dumps: [], categoryOf: () => null });
  assert.deepEqual(
    [...r.picks, ...r.more].map((p) => p.title),
    ["締切が近い", "今日の予定", "昨日の残り", "【試作】腕を組む", "作業中", "優先度", "来週の締切"]
  );
  assert.deepEqual(
    r.picks.map((p) => p.title),
    ["締切が近い", "今日の予定", "昨日の残り"]
  );
});

test("理由の言葉: 締切超過・締切 今日・締切 M/D・時刻・持ち越しの予定", () => {
  const empty = new Set<string>();
  assert.equal(rankOf(task("a", { dueDate: "2026-11-17" }), DAY, empty, [])?.reason, "締切超過 11/17");
  assert.equal(rankOf(task("a", { dueDate: DAY }), DAY, empty, [])?.reason, "締切 今日");
  assert.equal(rankOf(task("a", { dueDate: "2026-11-21" }), DAY, empty, [])?.reason, "締切 11/21");
  assert.equal(rankOf(task("a", { timeBlockStart: `${DAY}T09:30:00` }), DAY, empty, [])?.reason, "今日 9:30");
  assert.equal(rankOf(task("a", { scheduledDate: "2026-11-15" }), DAY, empty, [])?.reason, "予定 11/15 から");
  assert.equal(rankOf(task("a", { scheduledDate: "2026-11-19" }), DAY, empty, []), null);
  assert.equal(rankOf(task("a", { dueDate: "2026-11-26" }), DAY, empty, []), null);
});

test("案に入れない物: AIの担当・他者待ち・AIの報告待ち・Inbox・Backlog・済み", () => {
  const list = [
    task("AIの担当", { assigneeType: "ai", dueDate: DAY }),
    task("他者待ち", { waitingFor: "山田さん", dueDate: DAY }),
    task("報告待ち", { status: "doing", reportedAt: "2026-11-18T00:00:00Z", dueDate: DAY }),
    task("Inbox", { status: "inbox", dueDate: DAY }),
    task("Backlog", { status: "backlog", dueDate: DAY }),
    task("済み", { status: "done", dueDate: DAY }),
    task("入る", { dueDate: DAY }),
  ];
  const r = suggest(list, { date: DAY, leftover: [], weekGoals: [], dumps: [], categoryOf: () => null });
  assert.deepEqual(
    r.picks.map((p) => p.title),
    ["入る"]
  );
});

test("同じ順位の中は、締切の近い順 → 優先度 → 古い順", () => {
  const list = [
    task("遅い締切", { dueDate: "2026-11-20" }),
    task("P2", { dueDate: "2026-11-19", priority: 2 }),
    task("P0", { dueDate: "2026-11-19", priority: 0 }),
  ];
  const r = suggest(list, { date: DAY, leftover: [], weekGoals: [], dumps: [], categoryOf: () => null });
  assert.deepEqual(
    r.picks.map((p) => p.title),
    ["P0", "P2", "遅い締切"]
  );
});

test("夜に書き出した行は、タスクの後に候補として入る。空の行は入れない", () => {
  const r = suggest([task("締切", { dueDate: DAY })], { date: DAY, leftover: [], weekGoals: [], dumps: ["歯医者を予約", "  ", "実家に電話"], categoryOf: () => null });
  assert.deepEqual(
    r.picks.map((p) => [p.title, p.taskId === null, p.reason]),
    [
      ["締切", false, "締切 今日"],
      ["歯医者を予約", true, "夜に書き出した"],
      ["実家に電話", true, "夜に書き出した"],
    ]
  );
});

test("3つの後は「替える」の候補。タスクは9件まで。書き出した行は、タスクが多くても全部入れる", () => {
  const list = Array.from({ length: 20 }, (_, i) => task(`作業${i}`, { status: "doing" }));
  const r = suggest(list, { date: DAY, leftover: [], weekGoals: [], dumps: [], categoryOf: () => null });
  assert.equal(r.picks.length, 3);
  assert.equal(r.more.length, 9);
  const withDumps = suggest(list, { date: DAY, leftover: [], weekGoals: [], dumps: ["歯医者を予約", "実家に電話"], categoryOf: () => null });
  assert.equal(withDumps.more.length, 11);
  assert.deepEqual(
    withDumps.more.slice(9).map((p) => [p.title, p.taskId]),
    [
      ["歯医者を予約", null],
      ["実家に電話", null],
    ]
  );
});

test("目標につながる物: 元にしたタスクそのものか、同じ計画の段。印とテーマを付ける", () => {
  const src = task("【展示会】申し込む");
  const g1 = goal("robot", { taskId: src.id, plan: null });
  const g2 = goal("home", { plan: "片付け" });
  assert.equal(linksGoal(src, [g1, g2]), g1);
  assert.equal(linksGoal(task("【片付け】捨てる物を決める"), [g1, g2]), g2);
  assert.equal(linksGoal(task("片付けの本を読む"), [g1, g2]), null);
  const r = suggest([task("【片付け】棚を買う", { status: "doing" })], { date: DAY, leftover: [], weekGoals: [g2], dumps: [], categoryOf: () => "home" });
  assert.deepEqual(
    r.picks.map((p) => [p.reason, p.goal, p.category]),
    [["今週の目標", true, "home"]]
  );
  // 締切の方が先でも、目標の印は付く
  const due = suggest([task("【片付け】ごみの日", { dueDate: DAY })], { date: DAY, leftover: [], weekGoals: [g2], dumps: [], categoryOf: () => "home" });
  assert.equal(due.picks[0].goal, true);
  assert.equal(due.picks[0].reason, "締切 今日");
});

test("残った物の行き先: 明日へ・今週中(日曜)・やめる(Backlog に戻し日付を外す。消さない)", () => {
  assert.deepEqual(movePatch("tomorrow", DAY), { scheduledDate: "2026-11-19" });
  assert.deepEqual(movePatch("week", DAY), { scheduledDate: "2026-11-22" });
  assert.deepEqual(movePatch("week", "2026-11-22"), { scheduledDate: "2026-11-29" });
  assert.deepEqual(movePatch("drop", DAY), { status: "backlog", scheduledDate: null });
});

test("先週の結果: 決めた日数・3つのうち終えた数・テーマごと・目標につながる物を入れた日数", () => {
  const plan = (date: string, picks: DayPlan["picks"], decided = true): DayPlan => ({
    date,
    picks,
    decidedAt: decided ? `${date}T07:40:00Z` : null,
    closedAt: null,
    dumps: [],
  });
  const p = (taskId: string | null, category: string | null, goalLinked = false) => ({ taskId, title: taskId ?? "書き出し", reason: "", category, goal: goalLinked });
  const plans = [
    plan("2026-11-16", [p("a", "robot", true), p("b", "home"), p(null, null)]),
    plan("2026-11-17", [p("c", "robot"), p("d", "trade")]),
    plan("2026-11-18", [p("e", "home")], false),
  ];
  assert.deepEqual(weekResult(plans, new Set(["a", "b", "c", "e"])), {
    days: 2,
    picked: 5,
    done: 3,
    goalDays: 1,
    byCategory: { robot: 2, home: 1 },
  });
});

/** 31回目: 夜の書き出しは、選ぶまで朝の案に残す(前は次の朝だけで、選ばないと黙って消えた) */
const plan = (date: string, o: Partial<DayPlan> = {}): DayPlan => ({ date, picks: [], decidedAt: null, closedAt: `${date}T13:00:00.000Z`, dumps: [], ...o });
const dumpPick = (title: string, taskId: string | null = "t1") => ({ taskId, title, reason: "", category: null, goal: false });

test("31回目: 選んでいない夜の書き出しは、次の朝を過ぎても案に残る。新しい順で、同じ文は1つにする", () => {
  const plans = [
    plan("2026-11-14", { dumps: ["傘を返す", "実家に 電話"] }),
    plan("2026-11-16", { dumps: ["歯医者を予約", "実家に  電話"] }),
    plan("2026-11-17", { dumps: [] }),
  ];
  assert.deepEqual(openDumps(plans, DAY), [
    { title: "歯医者を予約", from: "2026-11-16" },
    { title: "実家に  電話", from: "2026-11-16" },
    { title: "傘を返す", from: "2026-11-14" },
  ]);
});

test("31回目: 後の日に3つへ選んだ書き出しは外す。決め直した今日の3つ(タスクにした物)も外す", () => {
  const plans = [
    plan("2026-11-15", { dumps: ["傘を返す", "歯医者を予約"] }),
    plan("2026-11-16", { decidedAt: "x", picks: [dumpPick("傘を返す")] }),
    // 決め直した今日: 3つは残り、決めた時刻だけが消える
    plan(DAY, { closedAt: null, picks: [dumpPick("歯医者を予約")] }),
  ];
  assert.deepEqual(openDumps(plans, DAY), []);
  // 選んだ日より後に、同じ文をもう一度書き出したら、それは残す(書いた日の朝に選んだ物は、夜の書き出しを消さない)
  const again = [...plans, plan("2026-11-17", { decidedAt: "x", picks: [dumpPick("傘を返す")], dumps: ["傘を返す"] })];
  assert.deepEqual(openDumps(again, DAY), [{ title: "傘を返す", from: "2026-11-17" }]);
});

test("31回目: しめていない日・今日・残す日数より前の書き出しは入れない", () => {
  const old = addDays(DAY, -DUMP_KEEP_DAYS - 1);
  const plans = [
    plan(old, { dumps: ["古い"] }),
    plan(addDays(DAY, -DUMP_KEEP_DAYS), { dumps: ["ぎりぎり"] }),
    plan("2026-11-16", { closedAt: null, dumps: ["しめていない"] }),
    plan(DAY, { dumps: ["今日"] }),
  ];
  assert.deepEqual(openDumps(plans, DAY).map((d) => d.title), ["ぎりぎり"]);
});

test("31回目: 前の夜より前の書き出しは、書いた日を理由に出す", () => {
  const r = suggest([], {
    date: DAY,
    leftover: [],
    weekGoals: [],
    dumps: [
      { title: "歯医者を予約", from: "2026-11-17" },
      { title: "傘を返す", from: "2026-11-09" },
    ],
    categoryOf: () => null,
  });
  assert.deepEqual(
    r.picks.map((p) => [p.title, p.reason]),
    [
      ["歯医者を予約", "夜に書き出した"],
      ["傘を返す", "11/9 の夜に書き出した"],
    ]
  );
});
