/**
 * #736: テーマのページ。テーマごとに、走っている計画(段・進み具合・メモ)と、計画に入っていないタスク。
 * 人間は「どういう計画でタスクを切るか・切っているかを、テーマ単体の切り口で整理・閲覧できる場所がない」と書いた。
 * テーマ = 時間の枠のテーマ(前の「カテゴリ」)と人間が決めた
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, updateTask } from "../lib/tasks";
import { saveFrameSettings } from "../lib/frames";
import type { FrameSettings } from "../lib/frameRules";
import { NOTE_MAX, planKeyFor, planNotes, setPlanNote } from "../lib/planNotes";
import { planTheme, themeOverview } from "../lib/themes";
import { PUT as noteRoute } from "../app/api/plans/note/route";
import { GET as themesRoute } from "../app/api/themes/route";

const S: FrameSettings = {
  categories: [
    { id: "robot", name: "ロボット" },
    { id: "home", name: "家のこと" },
    { id: "study", name: "勉強" },
  ],
  restId: null,
  rules: [
    { kind: "tag", value: "robot", categoryId: "robot" },
    { kind: "tag", value: "home", categoryId: "home" },
    { kind: "project", value: "school", categoryId: "study" },
    { kind: "plan", value: "片付け", categoryId: "home" },
  ],
  slots: [],
};
const clearNotes = () => getDb().run(sql`DELETE FROM plan_notes`);
const tick = () => {
  const end = Date.now() + 3;
  while (Date.now() < end);
};

test("メモ: 渡した欄だけを変える。改行は1行に、前後の空白は落とす。書いた人と時刻を残す", () => {
  clearNotes();
  const at = new Date("2026-11-18T01:00:00Z");
  const a = setPlanNote("label:展示会", { purpose: "  会場で試作を見せる  " }, "human", at)!;
  assert.deepEqual([a.purpose, a.finish, a.why, a.updatedBy, a.updatedAt], ["会場で試作を見せる", "", "", "human", at.toISOString()]);
  const b = setPlanNote("label:展示会", { finish: "申し込みが\n 通って\n\n展示が終わる" }, "ai:claude-code:app-dev")!;
  assert.equal(b.purpose, "会場で試作を見せる", "渡さない欄はそのまま");
  assert.equal(b.finish, "申し込みが 通って 展示が終わる");
  assert.equal(b.updatedBy, "ai:claude-code:app-dev");
  assert.deepEqual(planNotes(["label:展示会"]).get("label:展示会")?.finish, "申し込みが 通って 展示が終わる");
  assert.equal(planNotes(["label:ほか"]).size, 0, "渡したキーの分だけ返す");
});

test("メモ: 3つとも空になったら消す。null も空として扱う", () => {
  clearNotes();
  setPlanNote("label:片付け", { purpose: "床を空ける", why: "部屋ごとに切った" }, "human");
  assert.ok(setPlanNote("label:片付け", { purpose: "" }, "human"), "まだ1欄残る");
  assert.equal(setPlanNote("label:片付け", { why: null }, "human"), null);
  assert.equal(planNotes().has("label:片付け"), false);
});

test("メモ: 断る物。キーの形が違う・文字でない・長すぎる", () => {
  for (const key of [undefined, "", "展示会", "label:", "deps:abc", "label:" + "あ".repeat(101), 3])
    assert.throws(() => setPlanNote(key, { purpose: "x" }, "human"), /キーが正しくありません/, String(key));
  assert.throws(() => setPlanNote("label:a", { purpose: 3 }, "human"), /目的は文字で/);
  assert.throws(() => setPlanNote("label:a", { why: "あ".repeat(NOTE_MAX + 1) }, "human"), /切り方の考えは200字まで/);
  assert.ok(setPlanNote("label:a", { why: "あ".repeat(NOTE_MAX) }, "human"), "ちょうど200字は通る");
  assert.ok(setPlanNote("deps:12", { purpose: "前提のつながり" }, "human"));
});

test("AIの計画の呼び方からキーを決める: 【名前】・名前・#番号(親なら親のID、無ければその【名前】)", () => {
  const parent = createTask({ title: "引っ越しの準備", status: "todo" }, "human");
  createTask({ title: "箱を買う", status: "todo", parentId: parent.id }, "human");
  const labeled = createTask({ title: "【展示会】申し込む", status: "todo" }, "human");
  const plain = createTask({ title: "ただのタスク", status: "todo" }, "human");
  assert.equal(planKeyFor("【展示会】"), "label:展示会");
  assert.equal(planKeyFor(" 展示会 "), "label:展示会");
  assert.equal(planKeyFor(`#${parent.seq}`), parent.id);
  assert.equal(planKeyFor(String(labeled.seq)), "label:展示会");
  assert.equal(planKeyFor("label:何か"), "label:何か", "キーの形ならそのまま");
  assert.equal(planKeyFor(parent.id), parent.id);
  assert.throws(() => planKeyFor(`#${plain.seq}`), /サブタスクを持つ親でも/);
  assert.throws(() => planKeyFor("#999999"), /のタスクがありません/);
  for (const v of ["", "  ", undefined, "【】"]) assert.throws(() => planKeyFor(v), /計画/, String(v));
});

test("AIの計画の呼び方: Archive したサブタスクしか無い親は、親子の計画に数えない", () => {
  const parent = createTask({ title: "【旅行】やめた準備", status: "todo" }, "human");
  const kid = createTask({ title: "宿", status: "todo", parentId: parent.id }, "human");
  assert.equal(planKeyFor(`#${parent.seq}`), parent.id);
  updateTask(kid.id, { status: "archived" }, "human");
  assert.equal(planKeyFor(`#${parent.seq}`), "label:旅行");
});

test("計画のテーマ: 段のテーマのうち、いちばん多い物。同じ数なら設定で先のテーマ。どこにも入らなければ null", () => {
  const t = (tags: string[], project: string | null = null, title = "x") => ({ title, tags, project });
  assert.equal(planTheme([t(["home"]), t(["robot"]), t(["home"])], S), "home");
  assert.equal(planTheme([t(["home"]), t(["robot"])], S), "robot", "同数なら設定の並びで先");
  assert.equal(planTheme([t([]), t(["robot"]), t([], "school"), t([], "school")], S), "study");
  assert.equal(planTheme([t(["none"]), t([])], S), null);
  assert.equal(planTheme([], S), null);
  assert.equal(planTheme([t([], null, "【片付け】棚")], S), "home", "計画名のルールも見る");
});

test("テーマのまとめ: 計画をテーマへ振り分け、段の数を足す。計画に入っていないタスクは、単発として出す", () => {
  getDb().run(sql`DELETE FROM tasks`);
  clearNotes();
  saveFrameSettings(S);
  const parent = createTask({ title: "腕の試作", status: "todo", tags: ["robot"] }, "human");
  tick();
  const s1 = createTask({ title: "部品を選ぶ", status: "todo", parentId: parent.id, tags: ["robot"] }, "human");
  tick();
  createTask({ title: "組む", status: "todo", parentId: parent.id, tags: ["robot"] }, "human");
  updateTask(s1.id, { status: "done" }, "human");
  createTask({ title: "【片付け】捨てる物を決める", status: "todo" }, "human");
  tick();
  createTask({ title: "【片付け】棚を買う", status: "doing" }, "human");
  setPlanNote("label:片付け", { purpose: "床を空ける" }, "human");
  // 単発: todo・doing・waiting だけ。Inbox・Backlog・済み・Archive は出さない
  createTask({ title: "締切が遅い", status: "todo", tags: ["robot"], dueDate: "2026-12-20" }, "human");
  // 判断待ちは起票では作れない(質問でだけ入る)ので、置き場を直に書き換える
  const asked = createTask({ title: "締切が近い", status: "todo", tags: ["robot"], dueDate: "2026-11-20" }, "human");
  getDb().run(sql`UPDATE tasks SET status = 'waiting' WHERE id = ${asked.id}`);
  // 日付の無い物を先に作る(番号が若くても、予定日のある物が先に並ぶ事を確かめる)
  createTask({ title: "日付なし", status: "todo", tags: ["robot"] }, "human");
  createTask({ title: "予定だけ", status: "doing", tags: ["robot"], scheduledDate: "2026-11-19" }, "human");
  for (const status of ["inbox", "backlog", "done", "archived"]) createTask({ title: `出ない ${status}`, status, tags: ["robot"] }, "human");
  createTask({ title: "どこにも入らない", status: "todo" }, "human");

  const all = themeOverview(S);
  assert.deepEqual(
    all.map((t) => [t.id, t.name]),
    [
      ["robot", "ロボット"],
      ["home", "家のこと"],
      ["study", "勉強"],
      [null, "テーマなし"],
    ]
  );
  const robot = all[0];
  assert.deepEqual(
    robot.plans.map((p) => [p.key, p.done, p.total]),
    [[parent.id, 1, 2]]
  );
  assert.deepEqual([robot.done, robot.total], [1, 2]);
  assert.deepEqual(
    robot.singles.map((s) => s.title),
    ["締切が近い", "締切が遅い", "予定だけ", "日付なし"],
    "締切の近い順 → 予定日 → 番号。親と段は単発に入れない"
  );
  const home = all[1];
  assert.deepEqual(
    home.plans.map((p) => [p.key, p.note?.purpose]),
    [["label:片付け", "床を空ける"]]
  );
  assert.deepEqual(home.singles, []);
  assert.deepEqual(all[2].plans, []);
  assert.deepEqual(
    all[3].singles.map((s) => s.title),
    ["どこにも入らない"]
  );
});

test("テーマのまとめ: どのテーマにも入らない物が無ければ「テーマなし」は出さない。restId があればそこへ入る", () => {
  getDb().run(sql`DELETE FROM tasks`);
  createTask({ title: "ロボの件", status: "todo", tags: ["robot"] }, "human");
  assert.deepEqual(
    themeOverview(S).map((t) => t.id),
    ["robot", "home", "study"]
  );
  createTask({ title: "その他の件", status: "todo" }, "human");
  const withRest = themeOverview({ ...S, restId: "study" });
  assert.deepEqual(
    withRest.map((t) => t.id),
    ["robot", "home", "study"]
  );
  assert.deepEqual(
    withRest[2].singles.map((s) => s.title),
    ["その他の件"]
  );
});

test("画面の口: GET /api/themes はテーマと設定のテーマを返す。PUT /api/plans/note はメモを書く・おかしい物は400", async () => {
  getDb().run(sql`DELETE FROM tasks`);
  clearNotes();
  saveFrameSettings(S);
  createTask({ title: "【展示会】申し込む", status: "todo", tags: ["robot"] }, "human");
  tick();
  createTask({ title: "【展示会】運ぶ", status: "todo", tags: ["robot"] }, "human");
  const req = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const put = await noteRoute(req("PUT", "/api/plans/note", { key: "label:展示会", why: "申し込みと搬入で切った" }));
  assert.equal(put.status, 200);
  assert.equal(((await put.json()) as { note: { why: string; updatedBy: string } }).note.updatedBy, "human");
  assert.equal((await noteRoute(req("PUT", "/api/plans/note", { key: "展示会", why: "x" }))).status, 400);
  assert.equal((await noteRoute(req("PUT", "/api/plans/note", { key: "label:展示会", purpose: "あ".repeat(NOTE_MAX + 1) }))).status, 400);
  const got = (await (await themesRoute(req("GET", "/api/themes"))).json()) as {
    themes: { id: string | null; plans: { key: string; note: { why: string } | null }[] }[];
    categories: { id: string }[];
  };
  assert.deepEqual(
    got.categories.map((c) => c.id),
    ["robot", "home", "study"]
  );
  assert.equal(got.themes[0].plans[0].note?.why, "申し込みと搬入で切った");
  process.env.API_TOKEN = "th-736-route";
  try {
    const ai = { authorization: "Bearer th-736-route", "x-actor-id": "claude-code:app-dev" };
    const aiPut = await noteRoute(req("PUT", "/api/plans/note", { key: "label:展示会", finish: "搬入が済む" }, ai));
    assert.equal(aiPut.status, 200, "AI もメモを書ける");
    assert.equal(((await aiPut.json()) as { note: { updatedBy: string } }).note.updatedBy, "ai:claude-code:app-dev");
    const wrong = { authorization: "Bearer wrong-key" };
    assert.equal((await noteRoute(req("PUT", "/api/plans/note", { key: "label:展示会", finish: "x" }, wrong))).status, 401, "違う鍵は断る");
    assert.equal((await themesRoute(req("GET", "/api/themes", undefined, wrong))).status, 401);
  } finally {
    delete process.env.API_TOKEN;
  }
});
