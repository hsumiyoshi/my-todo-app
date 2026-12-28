/**
 * #752: テーマと計画の紐づけを、人間がテーマのページで手で直す。
 * 人間は「テーマ・計画・タスクの紐づけはAIが自動でやるのはいいけど、修正が効くようにしてほしい」と書き、
 * 「作る(この形で)」を選んだ。直した物はルールより先に効き、AIは上書きしない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, getTask, updateTask, ValidationError } from "../lib/tasks";
import { frameTasks, getFrameSettings, saveFrameSettings } from "../lib/frames";
import { threeOverview } from "../lib/three/overview";
import { categoryOf, type FrameSettings } from "../lib/frameRules";
import { readThemeFixes } from "../lib/themeFixes";
import { joinPlan, leavePlan, listFixes, setPlanTheme, setTaskTheme, undoFix } from "../lib/themeFixActions";
import { themeOverview } from "../lib/themes";
import { setPrerequisites } from "../lib/deps";
import { GET as fixGet, POST as fixPost } from "../app/api/themes/fix/route";
import { GET as themesGet } from "../app/api/themes/route";

const S: FrameSettings = {
  categories: [
    { id: "robot", name: "ロボット" },
    { id: "home", name: "家のこと" },
    { id: "other", name: "その他" },
  ],
  restId: "other",
  rules: [
    { kind: "tag", value: "robot", categoryId: "robot" },
    { kind: "plan", value: "展示会", categoryId: "robot" },
    { kind: "plan", value: "片付け", categoryId: "home" },
  ],
  slots: [],
};

const reset = () => {
  getDb().run(sql`DELETE FROM tasks`);
  getDb().run(sql`DELETE FROM meta WHERE key = 'themes.fixes'`);
  saveFrameSettings(S);
};
const themeOf = (id: string) => themeOverview().find((t) => t.singles.some((s) => s.id === id) || t.plans.some((p) => p.steps.some((s) => s.id === id)))?.id ?? null;
const planThemeOf = (key: string) => themeOverview().find((t) => t.plans.some((p) => p.key === key))?.id ?? null;
const tick = () => {
  const end = Date.now() + 3;
  while (Date.now() < end);
};

test("決まり: 手で直したテーマは、ルールより先に効く。順は タスク → 親 → 計画名。消したテーマへの直しは効かない", () => {
  const s: FrameSettings = { ...S, fixes: { tasks: { t1: "home", p1: "home", gone: "zzz" }, labels: { 展示会: "home" } } };
  assert.equal(categoryOf({ id: "t1", title: "x", tags: ["robot"], project: null }, s), "home", "タスクの直しがタグのルールに勝つ");
  assert.equal(categoryOf({ id: "c1", parentId: "p1", title: "x", tags: ["robot"], project: null }, s), "home", "親の直しを子が受け継ぐ");
  const own: FrameSettings = { ...s, fixes: { tasks: { ...s.fixes!.tasks, c2: "other" }, labels: {} } };
  assert.equal(categoryOf({ id: "c2", parentId: "p1", title: "x", tags: [], project: null }, own), "other", "子の直しは親の直しに勝つ");
  assert.equal(categoryOf({ id: "z", title: "【展示会】申し込む", tags: [], project: null }, s), "home", "計画名の直しが計画名のルールに勝つ");
  assert.equal(categoryOf({ id: "gone", title: "x", tags: ["robot"], project: null }, s), "robot", "消したテーマを指す直しは無い物として扱う");
  assert.equal(categoryOf({ title: "x", tags: ["robot"], project: null }, s), "robot", "ID が無ければルールだけで決める");
});

test("保存: 直しは設定とは別に持ち、設定の画面の保存で消えない。読む時に設定へ添える", () => {
  reset();
  const t = createTask({ title: "棚を測る", status: "todo", tags: ["robot"] }, "human");
  setTaskTheme(t.id, "home");
  // 設定の画面は、読んだ設定(直しを添えた形)をそのまま保存し直す
  const saved = saveFrameSettings({ ...getFrameSettings(), fixes: { tasks: { [t.id]: "other" }, labels: {} } });
  assert.deepEqual(saved.fixes?.tasks, { [t.id]: "home" }, "届いた fixes は保存せず、台帳の直しを返す");
  const stored = getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = 'frames.settings'`)!.value;
  assert.equal(JSON.parse(stored).fixes, undefined, "設定の記録には直しを入れない");
  assert.equal(themeOf(t.id), "home");
});

test("タスクのテーマ: 1件だけ動く。空で直しを消す。無いテーマ・無いタスクは断る", () => {
  reset();
  const a = createTask({ title: "部品を数える", status: "todo", tags: ["robot"] }, "human");
  const b = createTask({ title: "工具を買う", status: "todo", tags: ["robot"] }, "human");
  setTaskTheme(a.id, "home");
  assert.equal(themeOf(a.id), "home");
  assert.equal(themeOf(b.id), "robot", "同じタグの別のタスクは動かない");
  assert.equal(frameTasks().find((t) => t.id === a.id)?.categoryId, "home", "ホームの「いまの枠」の列でも直したテーマ");
  setTaskTheme(a.id, "");
  assert.equal(themeOf(a.id), "robot", "直しを消すとルールに戻る");
  assert.throws(() => setTaskTheme(a.id, "zzz"), ValidationError);
  assert.throws(() => setTaskTheme("no-such", "home"), ValidationError);
});

test("計画のテーマ: 【名前】の計画は計画名に、親子は親に、前提のつながりは段ごとに付く。段は全部動く", () => {
  reset();
  createTask({ title: "【展示会】申し込む", status: "todo" }, "human");
  tick();
  createTask({ title: "【展示会】ブースを決める", status: "todo" }, "human");
  setPlanTheme("label:展示会", "home");
  assert.deepEqual(readThemeFixes().labels, { 展示会: "home" });
  assert.equal(planThemeOf("label:展示会"), "home");

  const parent = createTask({ title: "腕の試作", status: "todo", tags: ["robot"] }, "human");
  const s1 = createTask({ title: "部品を選ぶ", status: "todo", parentId: parent.id, tags: ["robot"] }, "human");
  tick();
  const s2 = createTask({ title: "組む", status: "todo", parentId: parent.id, tags: ["robot"] }, "human");
  setPlanTheme(parent.id, "other");
  assert.deepEqual(readThemeFixes().tasks, { [parent.id]: "other" }, "親子の計画は親にだけ付ける");
  assert.equal(planThemeOf(parent.id), "other");
  assert.equal(categoryOf({ ...getTask(s2.id)!, tags: ["robot"] }, getFrameSettings()), "other", "段も親の直しを受け継ぐ");

  const d1 = createTask({ title: "見積もりを取る", status: "todo", tags: ["robot"] }, "human");
  const d2 = createTask({ title: "発注する", status: "todo", tags: ["robot"] }, "human");
  setPrerequisites(d2.id, [d1.id], "human");
  const deps = themeOverview().flatMap((t) => t.plans).find((p) => p.kind === "deps")!;
  setPlanTheme(deps.key, "home");
  assert.equal(readThemeFixes().tasks[d1.id], "home");
  assert.equal(readThemeFixes().tasks[d2.id], "home");
  assert.equal(planThemeOf(deps.key), "home");
  assert.throws(() => setPlanTheme("label:無い計画", "home"), ValidationError);
  void s1;
});

test("計画に入れる: 【名前】は題名の頭に付け(別の【名前】は替える)、親子は親を付ける。前提のつながりと、入っている物は断る", () => {
  reset();
  createTask({ title: "【片付け】捨てる物を決める", status: "todo" }, "human");
  tick();
  createTask({ title: "【片付け】棚を買う", status: "todo" }, "human");
  const single = createTask({ title: "【古い名前】床を拭く", status: "todo" }, "human");
  joinPlan(single.id, "label:片付け");
  assert.equal(getTask(single.id)!.title, "【片付け】床を拭く");
  const pin = readThemeFixes().plans.find((p) => p.taskId === single.id)!;
  assert.deepEqual([pin.action, pin.plan, pin.before.title, pin.after.title], ["join", "【片付け】", "【古い名前】床を拭く", "【片付け】床を拭く"]);
  assert.ok(themeOverview().flatMap((t) => t.plans).find((p) => p.key === "label:片付け")!.steps.some((s) => s.id === single.id));
  assert.throws(() => joinPlan(single.id, "label:片付け"), /もうその計画に入っています/);

  const parent = createTask({ title: "引っ越し", status: "todo" }, "human");
  createTask({ title: "箱を買う", status: "todo", parentId: parent.id }, "human");
  tick();
  createTask({ title: "業者を選ぶ", status: "todo", parentId: parent.id }, "human");
  const other = createTask({ title: "住所を変える", status: "todo" }, "human");
  joinPlan(other.id, parent.id);
  assert.equal(getTask(other.id)!.parentId, parent.id);

  const d1 = createTask({ title: "見積もり", status: "todo" }, "human");
  const d2 = createTask({ title: "発注", status: "todo" }, "human");
  setPrerequisites(d2.id, [d1.id], "human");
  const deps = themeOverview().flatMap((t) => t.plans).find((p) => p.kind === "deps")!;
  const lone = createTask({ title: "単発", status: "todo" }, "human");
  assert.throws(() => joinPlan(lone.id, deps.key), /前提のつながり/);
});

test("計画から外す: 【名前】か親を外し、今出ているテーマに残す(テーマが変わる時はテーマを付ける)", () => {
  reset();
  createTask({ title: "【展示会】申し込む", status: "todo" }, "human");
  tick();
  const step = createTask({ title: "【展示会】ブースを決める", status: "todo" }, "human");
  leavePlan(step.id, "label:展示会");
  assert.equal(getTask(step.id)!.title, "ブースを決める");
  assert.equal(themeOf(step.id), "robot", "計画名のルールで入っていたテーマに残る");
  assert.equal(readThemeFixes().tasks[step.id], "robot", "残すためにテーマを付けた");
  assert.equal(readThemeFixes().plans.find((p) => p.taskId === step.id)!.addedTheme, true);

  const parent = createTask({ title: "腕の試作", status: "todo", tags: ["robot"] }, "human");
  createTask({ title: "部品を選ぶ", status: "todo", parentId: parent.id, tags: ["robot"] }, "human");
  tick();
  const s2 = createTask({ title: "組む", status: "todo", parentId: parent.id, tags: ["robot"] }, "human");
  leavePlan(s2.id, parent.id);
  assert.equal(getTask(s2.id)!.parentId, null);
  assert.equal(readThemeFixes().tasks[s2.id], undefined, "テーマが変わらない時は、テーマを付けない");
  const lone = createTask({ title: "単発", status: "todo" }, "human");
  assert.throws(() => leavePlan(lone.id, parent.id), /タスクではありません/);
});

test("戻す: テーマの直しは消す。計画の出入りは題名と親を前に戻し、足したテーマも消す。後で人間が書き換えた欄はそのまま", () => {
  reset();
  createTask({ title: "【展示会】申し込む", status: "todo" }, "human");
  tick();
  const step = createTask({ title: "【展示会】ブースを決める", status: "todo" }, "human");
  leavePlan(step.id, "label:展示会");
  undoFix("plan", step.id);
  assert.equal(getTask(step.id)!.title, "【展示会】ブースを決める");
  assert.equal(readThemeFixes().tasks[step.id], undefined);
  assert.equal(readThemeFixes().plans.length, 0);

  const parent = createTask({ title: "引っ越し", status: "todo" }, "human");
  createTask({ title: "箱を買う", status: "todo", parentId: parent.id }, "human");
  tick();
  createTask({ title: "業者を選ぶ", status: "todo", parentId: parent.id }, "human");
  const t = createTask({ title: "住所を変える", status: "todo" }, "human");
  joinPlan(t.id, parent.id);
  updateTask(t.id, { title: "住所と電話を変える" }, "human");
  undoFix("plan", t.id);
  assert.equal(getTask(t.id)!.parentId, null, "親は前に戻る");
  assert.equal(getTask(t.id)!.title, "住所と電話を変える", "後で人間が書いた題名は残す");

  setTaskTheme(t.id, "home");
  undoFix("task", t.id);
  assert.equal(readThemeFixes().tasks[t.id], undefined);
  setPlanTheme(parent.id, "home");
  setTaskTheme(t.id, "home");
  undoFix("label", "無い");
  assert.throws(() => undoFix("plan", "no-such"), ValidationError);
});

test("入れてから外して元に戻ったら、記録を消す。2回直しても、戻す先は最初の形", () => {
  reset();
  createTask({ title: "【片付け】捨てる物を決める", status: "todo" }, "human");
  tick();
  createTask({ title: "【片付け】棚を買う", status: "todo" }, "human");
  const t = createTask({ title: "床を拭く", status: "todo" }, "human");
  joinPlan(t.id, "label:片付け");
  leavePlan(t.id, "label:片付け");
  assert.equal(getTask(t.id)!.title, "床を拭く");
  assert.equal(readThemeFixes().plans.length, 0, "元の形に戻ったので記録は無い");
  assert.equal(readThemeFixes().tasks[t.id], undefined, "外した時に足したテーマも消す");
});

test("AI: 人間が計画に入れた・外したタスクの、題名の【名前】と親は書き換えられない。ほかの欄は書ける", () => {
  reset();
  const ai = "ai:claude-code:app-dev" as const;
  // 親子の計画に、AI が作ったタスクを人間が入れる(題名は AI の物のまま)
  const parent = createTask({ title: "引っ越し", status: "todo" }, "human");
  createTask({ title: "箱を買う", status: "todo", parentId: parent.id }, "human");
  tick();
  createTask({ title: "業者を選ぶ", status: "todo", parentId: parent.id }, "human");
  const t = createTask({ title: "住所を変える", status: "todo", assigneeType: "ai" }, ai);
  joinPlan(t.id, parent.id);
  const other = createTask({ title: "別の親", status: "todo" }, "human");
  assert.throws(() => updateTask(t.id, { parentId: other.id }, ai), /手で直しました/);
  assert.throws(() => updateTask(t.id, { parentId: "" }, ai), /手で直しました/);
  assert.throws(() => updateTask(t.id, { title: "【掃除】住所を変える" }, ai), /手で直しました/, "【名前】を付けて別の計画へ移すのも断る");
  assert.equal(updateTask(t.id, { title: "住所と電話を変える" }, ai)!.title, "住所と電話を変える", "【名前】が変わらなければ題名は直せる");
  assert.ok(updateTask(t.id, { description: "役所で" }, ai));
  // 【名前】の計画に人間が入れた物は、題名を人間が書いたので、AI は題名をそもそも変えられない
  createTask({ title: "【片付け】捨てる物を決める", status: "todo" }, "human");
  tick();
  createTask({ title: "【片付け】棚を買う", status: "todo" }, "human");
  const u = createTask({ title: "床を拭く", status: "todo", assigneeType: "ai" }, ai);
  joinPlan(u.id, "label:片付け");
  assert.throws(() => updateTask(u.id, { title: "床を拭く" }, ai), ValidationError);
  const free = createTask({ title: "別の物", status: "todo", assigneeType: "ai" }, ai);
  assert.equal(updateTask(free.id, { title: "【片付け】別の物" }, ai)!.title, "【片付け】別の物", "直していないタスクは今までどおり");
});

test("API: 書けるのは人間だけ。一覧と、テーマのページの印を返す", async () => {
  reset();
  const t = createTask({ title: "部品を数える", status: "todo", tags: ["robot"] }, "human");
  const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ok = await fixPost(req("POST", "/api/themes/fix", { action: "theme", taskId: t.id, categoryId: "home" }));
  assert.equal(ok.status, 200);
  assert.equal((await fixPost(req("POST", "/api/themes/fix", { action: "nope" }))).status, 400);
  assert.equal((await fixPost(req("POST", "/api/themes/fix", { action: "undo", kind: "x", key: "y" }))).status, 400);
  const list = (await (await fixGet(req("GET", "/api/themes/fix"))).json()) as ReturnType<typeof listFixes>;
  assert.deepEqual(list.tasks.map((x) => [x.taskId, x.title, x.categoryId]), [[t.id, "部品を数える", "home"]]);
  const themes = (await (await themesGet(req("GET", "/api/themes"))).json()) as { fixed: { tasks: string[] } };
  assert.deepEqual(themes.fixed.tasks, [t.id]);
  process.env.API_TOKEN = "fix-752";
  try {
    const ai = { authorization: "Bearer fix-752", "x-actor-id": "claude-code:app-dev" };
    assert.equal((await fixPost(req("POST", "/api/themes/fix", { action: "theme", taskId: t.id, categoryId: "robot" }, ai))).status, 403);
    assert.equal(readThemeFixes().tasks[t.id], "home", "AI の書き込みは効かない");
    assert.equal((await fixGet(req("GET", "/api/themes/fix", undefined, ai))).status, 200, "読むのは AI もできる");
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("今日の3つ: 案の行のテーマも、直したテーマで出す", () => {
  reset();
  const t = createTask({ title: "部品を数える", status: "todo", tags: ["robot"], dueDate: "2020-01-01" }, "human");
  setTaskTheme(t.id, "home");
  const day = new Date().toLocaleDateString("sv-SE");
  const pick = threeOverview(day, false).suggestion?.picks.find((p) => p.taskId === t.id);
  assert.equal(pick?.category, "home");
});
