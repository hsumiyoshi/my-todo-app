/**
 * #730: 今日の3つの読み書き(lib/three)と口(app/api/three)。
 * 1日の記録(決めた3つ・夜の書き出し)・今週と今年の目標・カードに出す物のまとめ。人間の画面だけが使う
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, getTask, updateTask } from "../lib/tasks";
import { saveFrameSettings } from "../lib/frames";
import { closeDay, decideDay, DUMP_MAX, getDayPlan, listGoals, setGoal, undecideDay } from "../lib/three/store";
import { threeOverview } from "../lib/three/overview";
import { setupThree } from "../lib/three/schema";
import { GET as threeGet, PATCH as threePatch, PUT as threePut } from "../app/api/three/route";
import { POST as closePost } from "../app/api/three/close/route";
import { PUT as goalsPut } from "../app/api/three/goals/route";

const DAY = "2026-11-18"; // 水曜
const SUN = "2026-11-15"; // 今週の目標の週の始め(#1164)
const S = {
  categories: [
    { id: "robot", name: "ロボット" },
    { id: "home", name: "家のこと" },
  ],
  restId: null,
  rules: [
    { kind: "tag" as const, value: "robot", categoryId: "robot" },
    { kind: "plan" as const, value: "片付け", categoryId: "home" },
  ],
  slots: [],
};
const reset = () => {
  const db = getDb();
  db.run(sql`DELETE FROM tasks`);
  db.run(sql`DELETE FROM day_plans`);
  db.run(sql`DELETE FROM goals`);
  saveFrameSettings(S);
};
const pick = (taskId: string | null, title: string, extra: Record<string, unknown> = {}) => ({ taskId, title, reason: "", category: null, goal: false, ...extra });

test("決める: 3つを残す。決め直しても最初に決めた時刻を残す。書き出しの行は、その日の予定のタスクになる", () => {
  reset();
  const a = createTask({ title: "部品を選ぶ", status: "todo" }, "human");
  const first = decideDay(DAY, [pick(a.id, "部品を選ぶ", { reason: "締切 今日", category: "robot", goal: true })], new Date("2026-11-18T00:00:00Z"));
  assert.equal(first.decidedAt, "2026-11-18T00:00:00.000Z");
  assert.deepEqual(first.picks[0], { taskId: a.id, title: "部品を選ぶ", reason: "締切 今日", category: "robot", goal: true });
  const again = decideDay(DAY, [pick(a.id, "部品を選ぶ"), pick(null, "歯医者を予約する")], new Date("2026-11-18T03:00:00Z"));
  assert.equal(again.decidedAt, "2026-11-18T00:00:00.000Z", "最初の時刻のまま");
  const made = getTask(again.picks[1].taskId!)!;
  assert.deepEqual([made.title, made.status, made.scheduledDate, made.createdBy], ["歯医者を予約する", "todo", DAY, "human"]);
});

test("決める: 断る物。0件・4件・同じタスクを2回・題名の無い物・日付の形", () => {
  reset();
  const a = createTask({ title: "a", status: "todo" }, "human");
  assert.throws(() => decideDay(DAY, []), /1〜3件/);
  assert.throws(() => decideDay(DAY, [1, 2, 3, 4].map((i) => pick(null, `x${i}`))), /1〜3件/);
  assert.throws(() => decideDay(DAY, [pick(a.id, "a"), pick(a.id, "a")]), /2回/);
  assert.throws(() => decideDay(DAY, [pick(null, "  ")]), /題名の無い/);
  for (const d of ["2026/11/18", "", undefined, "2026-13-40"]) assert.throws(() => decideDay(d, [pick(null, "x")]), /YYYY-MM-DD/, String(d));
  assert.equal(getDayPlan(DAY), null, "断った時は何も残さない");
});

test("決め直す: 3つは残したまま、決める前に戻す。記録の無い日は null", () => {
  reset();
  decideDay(DAY, [pick(null, "書き出し")]);
  const back = undecideDay(DAY)!;
  assert.equal(back.decidedAt, null);
  assert.equal(back.picks.length, 1);
  assert.equal(undecideDay("2026-11-01"), null);
});

test("しめる: 残った物の行き先(明日へ・今週中・やめる)と、書き出しを残す。行き先はその日の3つだけ", () => {
  reset();
  const t1 = createTask({ title: "明日へ送る", status: "todo", scheduledDate: DAY }, "human");
  const t2 = createTask({ title: "今週中へ送る", status: "todo", scheduledDate: DAY }, "human");
  const t3 = createTask({ title: "やめる", status: "todo", scheduledDate: DAY }, "human");
  const other = createTask({ title: "3つに無い", status: "todo" }, "human");
  decideDay(DAY, [pick(t1.id, "明日へ送る"), pick(t2.id, "今週中へ送る"), pick(t3.id, "やめる")]);
  assert.throws(() => closeDay(DAY, { moves: [{ taskId: other.id, to: "tomorrow" }] }), /その日の3つだけ/);
  assert.throws(() => closeDay(DAY, { moves: [{ taskId: t1.id, to: "later" }] }), /tomorrow・week・drop/);
  const closed = closeDay(
    DAY,
    {
      moves: [
        { taskId: t1.id, to: "tomorrow" },
        { taskId: t2.id, to: "week" },
        { taskId: t3.id, to: "drop" },
      ],
      dumps: [" 歯医者を予約 ", "", "実家に\n電話"],
    },
    new Date("2026-11-18T13:30:00Z")
  );
  assert.equal(closed.closedAt, "2026-11-18T13:30:00.000Z");
  assert.deepEqual(closed.dumps, ["歯医者を予約", "実家に 電話"]);
  assert.equal(getTask(t1.id)!.scheduledDate, "2026-11-19");
  assert.equal(getTask(t2.id)!.scheduledDate, "2026-11-22", "今週中は日曜");
  assert.deepEqual([getTask(t3.id)!.status, getTask(t3.id)!.scheduledDate], ["backlog", null], "やめる物は消さずに Backlog へ");
});

test("しめる: 書き出しの上限。決めていない日でも、書き出しだけでしめられる", () => {
  reset();
  assert.throws(() => closeDay(DAY, { dumps: Array.from({ length: DUMP_MAX + 1 }, (_, i) => `行${i}`) }), /20行まで/);
  assert.throws(() => closeDay(DAY, { dumps: ["あ".repeat(101)] }), /100字まで/);
  assert.throws(() => closeDay(DAY, { dumps: "1行" }), /並びで/);
  const p = closeDay(DAY, { dumps: ["気になる事"] });
  assert.deepEqual([p.decidedAt, p.dumps], [null, ["気になる事"]]);
});

test("目標: テーマごとに1つ。書き直すと置き換わり、空で消える。週は日曜、年は4桁、テーマは設定にある物", () => {
  reset();
  setGoal({ kind: "week", period: SUN, category: "home", text: "床を空ける", plan: "片付け" });
  setGoal({ kind: "week", period: SUN, category: "robot", text: "腕を動かす", taskId: "t1" });
  setGoal({ kind: "week", period: SUN, category: "home", text: "棚を組む" });
  assert.deepEqual(
    listGoals("week", SUN).map((g) => [g.category, g.text, g.plan]),
    [
      ["robot", "腕を動かす", null],
      ["home", "棚を組む", null],
    ],
    "設定の並び(ロボット → 家のこと)"
  );
  assert.equal(setGoal({ kind: "week", period: SUN, category: "home", text: " " }), null);
  assert.deepEqual(listGoals("week", SUN).map((g) => g.category), ["robot"]);
  assert.throws(() => setGoal({ kind: "week", period: DAY, category: "home", text: "x" }), /日曜の日付/);
  assert.throws(() => setGoal({ kind: "year", period: "26", category: "home", text: "x" }), /2026 の形/);
  assert.throws(() => setGoal({ kind: "month", period: SUN, category: "home", text: "x" }), /week か year/);
  assert.throws(() => setGoal({ kind: "week", period: "2026-11-16", category: "home", text: "x" }), /日曜の日付/, "月曜の日付は、もう受けない(#1164)");
  assert.throws(() => setGoal({ kind: "year", period: "2026", category: "nope", text: "x" }), /テーマが見つかりません/);
  assert.throws(() => setGoal({ kind: "year", period: "2026", category: "home", text: "あ".repeat(101) }), /100字まで/);
  assert.equal(setGoal({ kind: "year", period: "2026", category: "home", text: "家を\n片付ける" })!.text, "家を 片付ける");
});

test("まとめ: 決める前は案。前の日の残りと、前の夜の書き出しが案に入る。前の日の結果を1行で返す", () => {
  reset();
  const done = createTask({ title: "済んだ物", status: "todo" }, "human");
  const left = createTask({ title: "残った物", status: "todo" }, "human");
  const due = createTask({ title: "締切が近い", status: "todo", dueDate: DAY, tags: ["robot"] }, "human");
  decideDay("2026-11-17", [pick(done.id, "済んだ物"), pick(left.id, "残った物")]);
  updateTask(done.id, { status: "done" }, "human");
  closeDay("2026-11-17", { dumps: ["歯医者を予約"] });
  const o = threeOverview(DAY, false);
  assert.deepEqual(
    o.suggestion!.picks.map((p) => [p.title, p.reason, p.category]),
    [
      ["締切が近い", "締切 今日", "robot"],
      ["残った物", "昨日の残り", null],
      ["歯医者を予約", "夜に書き出した", null],
    ]
  );
  assert.deepEqual(o.yesterday, { date: "2026-11-17", picked: 2, done: 1, closed: true });
  assert.equal(o.status[done.id], "done");
  assert.equal(o.weekStart, SUN);
  assert.deepEqual(o.themes.map((t) => t.id), ["robot", "home"]);
  decideDay(DAY, [pick(due.id, "締切が近い")]);
  const after = threeOverview(DAY, false);
  assert.equal(after.suggestion, null, "決めた後は案を作らない");
  assert.equal(after.plan?.picks[0].taskId, due.id);
});

test("まとめ: 決めずに終わった日(「これでいく」を押していない)の物は、昨日の残りにしない", () => {
  reset();
  const t = createTask({ title: "選んだだけ", status: "todo" }, "human");
  decideDay("2026-11-17", [pick(t.id, "選んだだけ")]);
  undecideDay("2026-11-17");
  const o = threeOverview(DAY, false);
  assert.equal([...o.suggestion!.picks, ...o.suggestion!.more].some((p) => p.reason === "昨日の残り"), false);
  assert.equal(o.yesterday, null, "決めていない日の結果は出さない");
});

test("まとめ: 今週の目標の候補は、今年の目標・走っている計画の次の段・締切の近い物。夜は日曜(週の始め)だけ出す", () => {
  reset();
  setGoal({ kind: "year", period: "2026", category: "home", text: "家を片付ける", plan: "片付け" });
  createTask({ title: "【片付け】捨てる物を決める", status: "todo" }, "human");
  createTask({ title: "【片付け】棚を買う", status: "todo" }, "human");
  createTask({ title: "部品の発注", status: "todo", tags: ["robot"], dueDate: "2026-11-25" }, "human");
  createTask({ title: "遠い締切", status: "todo", tags: ["robot"], dueDate: "2027-01-30" }, "human");
  // 先週の結果: 月曜に決めて、1つ済み
  const last = createTask({ title: "先週の物", status: "todo", tags: ["robot"] }, "human");
  decideDay("2026-11-10", [pick(last.id, "先週の物", { category: "robot", goal: true })]);
  updateTask(last.id, { status: "done" }, "human");
  const o = threeOverview(DAY, false);
  assert.deepEqual(o.weekPrompt!.lastWeek, { days: 1, picked: 1, done: 1, goalDays: 1, byCategory: { robot: 1 } });
  assert.deepEqual(
    o.weekPrompt!.candidates.home.map((c) => [c.from, c.text, c.plan]),
    [
      ["year", "家を片付ける", "片付け"],
      ["plan", "【片付け】 捨てる物を決める", "片付け"],
    ]
  );
  assert.deepEqual(
    o.weekPrompt!.candidates.robot.map((c) => [c.from, c.text]),
    [["due", "部品の発注"]],
    "遠い締切は入れない"
  );
  assert.deepEqual(o.yearGoals.map((g) => g.text), ["家を片付ける"]);
  assert.equal(threeOverview(DAY, true).weekPrompt, null, "日曜でない夜は出さない");
  const sundayNight = threeOverview("2026-11-22", true);
  assert.equal(sundayNight.weekStart, "2026-11-22");
  assert.ok(sundayNight.weekPrompt, "日曜の夜は、その週の目標を選べる(#1164)");
});

test("口: 人間の画面だけ。日付の形と、おかしい物は400", async () => {
  reset();
  const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ok = await threeGet(req("GET", `/api/three?date=${DAY}&evening=1`));
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as { evening: boolean }).evening, true);
  assert.equal((await threeGet(req("GET", "/api/three?date=11-18"))).status, 400);
  assert.equal((await threePut(req("PUT", "/api/three", { date: DAY, picks: [] }))).status, 400);
  const put = await threePut(req("PUT", "/api/three", { date: DAY, picks: [pick(null, "書き出しから")] }));
  assert.equal(put.status, 200);
  assert.equal((await threePatch(req("PATCH", "/api/three", { date: DAY }))).status, 200);
  assert.equal((await closePost(req("POST", "/api/three/close", { date: DAY, dumps: ["x"] }))).status, 200);
  assert.equal((await goalsPut(req("PUT", "/api/three/goals", { kind: "week", period: SUN, category: "robot", text: "腕" }))).status, 200);
  assert.equal((await goalsPut(req("PUT", "/api/three/goals", { kind: "week", period: DAY, category: "robot", text: "腕" }))).status, 400);
  process.env.API_TOKEN = "three-730";
  try {
    const ai = { authorization: "Bearer three-730", "x-actor-id": "claude-code:app-dev" };
    assert.equal((await threeGet(req("GET", `/api/three?date=${DAY}`, undefined, ai))).status, 403, "AI は読めない");
    assert.equal((await threePut(req("PUT", "/api/three", { date: DAY, picks: [pick(null, "x")] }, ai))).status, 403);
    assert.equal((await closePost(req("POST", "/api/three/close", { date: DAY }, ai))).status, 403);
    assert.equal((await goalsPut(req("PUT", "/api/three/goals", { kind: "year", period: "2026", category: "robot", text: "x" }, ai))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("31回目: 夜の書き出しは、次の朝に選ばなくても、その次の朝の案に残る。選んだら消え、決め直しても二重にならない", () => {
  reset();
  closeDay("2026-11-16", { dumps: ["傘を返す", "歯医者を予約"] });
  // 11/17 は開かなかった(決めていない・しめていない)
  const dumps = (o: ReturnType<typeof threeOverview>) => [...o.suggestion!.picks, ...o.suggestion!.more].filter((p) => !p.taskId).map((p) => [p.title, p.reason]);
  assert.deepEqual(dumps(threeOverview(DAY, false)), [
    ["傘を返す", "11/16 の夜に書き出した"],
    ["歯医者を予約", "11/16 の夜に書き出した"],
  ]);
  // 今日、書き出しを1つ選んで決める → タスクになる。決め直すと、案にはその書き出しが出ない
  const decided = decideDay(DAY, [pick(null, "傘を返す")]);
  undecideDay(DAY);
  assert.deepEqual(dumps(threeOverview(DAY, false)), [["歯医者を予約", "11/16 の夜に書き出した"]]);
  // 選び直しても、同じ題名のタスクは1件のまま
  decideDay(DAY, [pick(decided.picks[0].taskId, "傘を返す")]);
  const umbrellas = getDb().all<{ n: number }>(sql`SELECT COUNT(*) AS n FROM tasks WHERE title = '傘を返す'`)[0].n;
  assert.equal(umbrellas, 1);
  // 次の朝: 選んだ「傘を返す」は消え、選んでいない「歯医者を予約」は残る
  assert.deepEqual(dumps(threeOverview("2026-11-19", false)), [["歯医者を予約", "11/16 の夜に書き出した"]]);
});

test("#1164 前に月曜の日付で残した今週の目標は、その前の日曜の週へ移す。何度動かしても同じ", () => {
  const mem = new Database(":memory:");
  setupThree(mem);
  const put = mem.prepare("INSERT INTO goals (kind, period, category, text, updated_at) VALUES (?, ?, ?, ?, 'x')");
  put.run("week", "2026-12-07", "home", "月曜の週の目標");
  put.run("week", "2026-11-29", "robot", "日曜の週の目標");
  put.run("year", "2026", "home", "今年の目標");
  setupThree(mem);
  setupThree(mem);
  assert.deepEqual(mem.prepare("SELECT kind, period, category, text FROM goals ORDER BY kind, category").all(), [
    { kind: "week", period: "2026-12-06", category: "home", text: "月曜の週の目標" },
    { kind: "week", period: "2026-11-29", category: "robot", text: "日曜の週の目標" },
    { kind: "year", period: "2026", category: "home", text: "今年の目標" },
  ]);
  mem.close();
});
