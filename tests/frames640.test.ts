/**
 * #640: カテゴリの枠。カテゴリごとに週の枠を決め、その時間に、そのカテゴリのタスクをやる順で出す。
 * - タスクのカテゴリは、計画名 → タグ → プロジェクトの順に、ルールで決める(タスクに欄を足さない)
 * - 枠は「毎週の、何曜の、何時から何時」。今の枠と、次の枠を求める
 * - 列に出すのは、あなたの番で、置き場が Todo・Doing・判断待ちの物(Inbox・Backlog は出さない)
 * - 設定を変えられるのは人間だけ
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, updateTask } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { setPrerequisites } from "../lib/deps";
import {
  categoryOf,
  DEFAULT_FRAME_SETTINGS,
  FrameSettingsError,
  MAX_CATEGORIES,
  minutesOf,
  nextSlot,
  ruleValues,
  slotAt,
  slotLabel,
  spanLabel,
  validateFrameSettings,
  type FrameSettings,
} from "../lib/frameRules";
import { frameFacets, frameTasks, getFrameSettings, saveFrameSettings } from "../lib/frames";
import { GET as framesGet, PUT as framesPut } from "../app/api/frames/route";

const AI = "ai:claude-code:haruki";
const clear = () => {
  const db = getDb();
  db.run(sql`DELETE FROM task_deps`);
  db.run(sql`DELETE FROM questions`);
  db.run(sql`DELETE FROM tasks`);
  db.run(sql`DELETE FROM meta WHERE key = 'frames.settings'`);
};
const mk = (title: string, extra: Record<string, unknown> = {}) => createTask({ title, status: "todo", project: "f640", ...extra }, "human");

const S: FrameSettings = {
  categories: [
    { id: "trade", name: "トレード" },
    { id: "robot", name: "ロボット" },
    { id: "home", name: "家のこと" },
    { id: "other", name: "その他" },
  ],
  restId: "other",
  rules: [
    { kind: "plan", value: "ロボット", categoryId: "robot" },
    { kind: "tag", value: "家事", categoryId: "home" },
    { kind: "tag", value: "相場", categoryId: "trade" },
    { kind: "project", value: "company", categoryId: "robot" },
    { kind: "project", value: "private", categoryId: "home" },
  ],
  slots: [
    { id: "a", categoryId: "robot", days: [2, 4], start: "21:00", end: "23:00" },
    { id: "b", categoryId: "home", days: [6], start: "09:00", end: "11:00" },
    { id: "c", categoryId: "trade", days: [6], start: "10:00", end: "10:30" },
  ],
};
const t = (title: string, tags: string[] = [], project: string | null = null) => ({ title, tags, project });

test("カテゴリ: 計画名 → タグ → プロジェクトの順に見て、最初に当たった物にする", () => {
  assert.deepEqual(ruleValues(t("【ロボット】見積り", ["家事"], "company"), "plan"), ["ロボット"]);
  assert.deepEqual(ruleValues(t("見積り", ["家事", "相場"], "company"), "tag"), ["家事", "相場"]);
  assert.deepEqual(ruleValues(t("見積り"), "project"), []);
  assert.equal(categoryOf(t("【ロボット】見積り"), S), "robot", "計画名");
  assert.equal(categoryOf(t("【ロボット】見積り", ["家事"], "private"), S), "robot", "計画名は、タグとプロジェクトより先");
  assert.equal(categoryOf(t("洗濯機を直す", ["家事"], "company"), S), "home", "タグは、プロジェクトより先");
  assert.equal(categoryOf(t("資料を作る", [], "company"), S), "robot", "プロジェクト");
  assert.equal(categoryOf(t("買い物", ["家事", "相場"]), S), "trade", "タグが2つ当たれば、並びが上のカテゴリ");
  assert.equal(categoryOf(t("【別の計画】段", ["メモ"], "side"), S), "other", "どれにも当たらなければ「その他」");
  assert.equal(categoryOf(t("何も無い"), S), "other");
  assert.equal(categoryOf(t("何も無い"), { ...S, restId: null }), null, "「その他」を決めていなければ、どこにも入らない");
  // 消したカテゴリを指すルールは効かない
  const gone = { ...S, categories: S.categories.filter((c) => c.id !== "robot") };
  assert.equal(categoryOf(t("【ロボット】見積り", [], "private"), gone), "home");
  assert.equal(categoryOf(t("何も無い"), { ...S, restId: "nowhere" }), null, "無いカテゴリを「その他」にしていても入れない");
});

test("最初の形: 利用者が決めた4つのカテゴリ。枠は無い", () => {
  assert.deepEqual(DEFAULT_FRAME_SETTINGS.categories.map((c) => c.name), ["トレード", "ロボット", "家のこと", "その他"]);
  assert.equal(DEFAULT_FRAME_SETTINGS.restId, "other");
  assert.deepEqual(DEFAULT_FRAME_SETTINGS.slots, []);
  assert.equal(categoryOf(t("【ロボット】R1"), DEFAULT_FRAME_SETTINGS), "robot");
  assert.equal(categoryOf(t("【トレード】記録"), DEFAULT_FRAME_SETTINGS), "trade");
  assert.equal(categoryOf(t("歯医者"), DEFAULT_FRAME_SETTINGS), "other");
  assert.deepEqual(validateFrameSettings(DEFAULT_FRAME_SETTINGS), DEFAULT_FRAME_SETTINGS, "最初の形は、確かめを通る");
});

test("時刻: HH:MM を分にする。形が違えば null", () => {
  assert.equal(minutesOf("00:00"), 0);
  assert.equal(minutesOf("21:30"), 1290);
  assert.equal(minutesOf("23:59"), 1439);
  for (const bad of ["24:00", "9:00", "09:60", "0900", "", "aa:bb"]) assert.equal(minutesOf(bad), null, bad);
  assert.equal(spanLabel(45), "45分");
  assert.equal(spanLabel(60), "1時間");
  assert.equal(spanLabel(80), "1時間20分");
  assert.equal(spanLabel(1500), "25時間");
  assert.equal(spanLabel(2880), "2日");
  assert.equal(spanLabel(4400), "3日");
  assert.equal(slotLabel(S.slots[0]), "火・木 21:00〜23:00");
});

test("今の枠: その曜日・その時刻に掛かる枠。終わりの時刻ちょうどは外。重なれば、後から始まった枠", () => {
  assert.equal(slotAt(S, 2, 21 * 60)?.slot.id, "a", "始まりの時刻ちょうどは中");
  assert.deepEqual([slotAt(S, 2, 22 * 60)?.startMin, slotAt(S, 2, 22 * 60)?.endMin], [1260, 1380]);
  assert.equal(slotAt(S, 2, 23 * 60), null, "終わりの時刻ちょうどは外");
  assert.equal(slotAt(S, 2, 20 * 60 + 59), null);
  assert.equal(slotAt(S, 3, 22 * 60), null, "曜日が違う");
  assert.equal(slotAt(S, 6, 9 * 60 + 30)?.slot.id, "b");
  assert.equal(slotAt(S, 6, 10 * 60 + 10)?.slot.id, "c", "広い枠の中の狭い枠");
  assert.equal(slotAt(S, 6, 10 * 60 + 40)?.slot.id, "b", "狭い枠が終われば、広い枠に戻る");
  // 消したカテゴリの枠は、無い物として扱う
  assert.equal(slotAt({ ...S, categories: S.categories.filter((c) => c.id !== "robot") }, 2, 22 * 60), null);
  assert.equal(slotAt({ ...S, slots: [] }, 2, 22 * 60), null);
});

test("次の枠: 今より後に始まる、いちばん近い枠。今日の済んだ枠は、来週に回す", () => {
  // 火曜 18:00 → 今日 21:00 のロボット
  const a = nextSlot(S, 2, 18 * 60)!;
  assert.deepEqual([a.slot.id, a.daysAhead, a.inMin], ["a", 0, 180]);
  // 火曜 21:30(枠の中)→ 次は木曜 21:00
  const b = nextSlot(S, 2, 21 * 60 + 30)!;
  assert.deepEqual([b.slot.id, b.daysAhead, b.inMin], ["a", 2, 2 * 1440 - 30]);
  // 木曜 23:30 → 土曜 9:00 の家のこと
  const c = nextSlot(S, 4, 23 * 60 + 30)!;
  assert.deepEqual([c.slot.id, c.daysAhead, c.inMin], ["b", 2, 1440 + 30 + 9 * 60]);
  // 土曜 9:30(家のことの中)→ 同じ日の 10:00 のトレード
  assert.deepEqual([nextSlot(S, 6, 9 * 60 + 30)!.slot.id, nextSlot(S, 6, 9 * 60 + 30)!.inMin], ["c", 30]);
  // 土曜 12:00 → 火曜 21:00(週をまたぐ)
  const d = nextSlot(S, 6, 12 * 60)!;
  assert.deepEqual([d.slot.id, d.daysAhead], ["a", 3]);
  // 枠が1つだけで、今日のその枠が済んでいれば、7日後
  const one = { ...S, slots: [S.slots[1]] };
  assert.deepEqual([nextSlot(one, 6, 12 * 60)!.daysAhead, nextSlot(one, 6, 12 * 60)!.inMin], [7, 7 * 1440 - 180]);
  assert.equal(nextSlot({ ...S, slots: [] }, 2, 0), null);
  assert.equal(nextSlot({ ...S, categories: [] }, 2, 0), null, "カテゴリの無い枠は数えない");
});

test("設定の確かめ: おかしい所を、どこが違うかと一緒に断る", () => {
  const bad = (patch: Record<string, unknown>, re: RegExp) => assert.throws(() => validateFrameSettings({ ...S, ...patch }), (e) => e instanceof FrameSettingsError && re.test((e as Error).message), JSON.stringify(patch));
  bad({ categories: [] }, /1つ以上/);
  bad({ categories: Array.from({ length: MAX_CATEGORIES + 1 }, (_, i) => ({ id: `c${i}`, name: `名前${i}` })) }, /12 件まで/);
  bad({ categories: [{ id: "a", name: "" }] }, /名前の無い/);
  bad({ categories: [{ id: "a", name: "同じ" }, { id: "b", name: "同じ" }] }, /「同じ」が2つ/);
  bad({ categories: [{ id: "a", name: "い" }, { id: "a", name: "ろ" }] }, /ID が重なって/);
  bad({ categories: [{ id: "A B", name: "い" }] }, /ID が正しく/);
  bad({ slots: [{ categoryId: "robot", days: [], start: "21:00", end: "23:00" }] }, /「ロボット」の枠に、曜日/);
  bad({ slots: [{ categoryId: "robot", days: [2], start: "21:00", end: "21:00" }] }, /始まりを終わりより前/);
  bad({ slots: [{ categoryId: "robot", days: [2], start: "23:00", end: "01:00" }] }, /日をまたぐ枠は、2つに分けます/);
  bad({ slots: [{ categoryId: "robot", days: [2], start: "25:00", end: "26:00" }] }, /時刻が正しく/);
  assert.throws(() => validateFrameSettings(null), FrameSettingsError);
  assert.throws(() => validateFrameSettings("x"), FrameSettingsError);
});

test("設定の確かめ: 形を整える(余分を捨て、重なりを除き、曜日を並べる)", () => {
  const out = validateFrameSettings({
    categories: [{ id: "robot", name: "  ロボット  ", extra: 1 }, { id: "home", name: "家のこと" }],
    restId: "nowhere",
    rules: [
      { kind: "plan", value: " ロボット ", categoryId: "robot" },
      { kind: "plan", value: "ロボット", categoryId: "home" }, // 同じ値の2つ目は捨てる
      { kind: "tag", value: "家事", categoryId: "gone" }, // 無いカテゴリ
      { kind: "tag", value: "", categoryId: "home" }, // 値が空
      { kind: "color", value: "赤", categoryId: "home" }, // 知らない種類
      { kind: "project", value: "private", categoryId: "home" },
    ],
    slots: [
      { id: "x", categoryId: "robot", days: [4, 2, 2, 9, -1, 1.5], start: "21:00", end: "23:00" },
      { id: "x", categoryId: "home", days: [6], start: "09:00", end: "11:00" }, // ID の重なりは付け替える
      { categoryId: "gone", days: [1], start: "09:00", end: "10:00" }, // 無いカテゴリの枠は捨てる
      { categoryId: "home", days: [0], start: "09:00", end: "10:30" }, // ID が無ければ付ける
    ],
    junk: true,
  });
  assert.deepEqual(out.categories, [{ id: "robot", name: "ロボット" }, { id: "home", name: "家のこと" }]);
  assert.equal(out.restId, null, "無いカテゴリは「その他」にできない");
  assert.deepEqual(out.rules, [
    { kind: "plan", value: "ロボット", categoryId: "robot" },
    { kind: "project", value: "private", categoryId: "home" },
  ]);
  assert.deepEqual(out.slots.map((s) => [s.categoryId, s.days, s.start, s.end]), [
    ["robot", [2, 4], "21:00", "23:00"],
    ["home", [6], "09:00", "11:00"],
    ["home", [0], "09:00", "10:30"],
  ]);
  assert.equal(new Set(out.slots.map((s) => s.id)).size, 3, "枠の ID は重ならない");
  assert.deepEqual(Object.keys(out).sort(), ["categories", "restId", "rules", "slots"]);
  // 名前は20字まで
  assert.equal(validateFrameSettings({ categories: [{ id: "a", name: "あ".repeat(30) }] }).categories[0].name.length, 20);
});

test("設定の保存: 無ければ最初の形。保存した物が返る。壊れた記録は最初の形に戻す", () => {
  clear();
  assert.deepEqual(getFrameSettings(), DEFAULT_FRAME_SETTINGS);
  const saved = saveFrameSettings(S);
  assert.deepEqual(saved, S);
  assert.deepEqual(getFrameSettings(), S);
  assert.throws(() => saveFrameSettings({ categories: [] }), FrameSettingsError);
  assert.deepEqual(getFrameSettings(), S, "断った設定は保存しない");
  getDb().run(sql`UPDATE meta SET value = '{broken' WHERE key = 'frames.settings'`);
  assert.deepEqual(getFrameSettings(), DEFAULT_FRAME_SETTINGS);
});

test("枠の列の元: あなたの番で、Todo・Doing・判断待ちの物。カテゴリと、待たせている件数を添える", () => {
  clear();
  saveFrameSettings(S);
  const robot = mk("【ロボット】現場を決める", { dueDate: "2026-11-20", priority: 1 });
  const after = mk("【ロボット】見積りを出す");
  setPrerequisites(after.id, [robot.id], AI);
  const chore = mk("洗濯機を直す", { tags: ["家事"], project: "company", scheduledDate: "2026-11-12" });
  const rest = mk("歯医者に行く", { timeBlockStart: "2026-11-14T10:00:00", timeBlockEnd: "2026-11-14T11:00:00" });
  const asked = mk("【ロボット】先例を調べる", { assigneeType: "ai", assigneeId: "claude-code:haruki" });
  updateTask(asked.id, { status: "doing" }, AI);
  askQuestion(asked.id, "どちらにしますか", ["A", "B"], AI);
  // 出さない物
  const backlog = mk("【ロボット】いつかやる", { status: "backlog" });
  const inbox = mk("まだ振り分けていない", { status: "inbox" });
  const aiTask = mk("AIが調べる", { assigneeType: "ai", assigneeId: "claude-code:haruki" });
  const held = mk("返事を待つ", { waitingFor: "店の返事" });
  const done = mk("終わった");
  updateTask(done.id, { status: "done" }, "human");

  const by = new Map(frameTasks().map((x) => [x.id, x]));
  assert.deepEqual(new Set(by.keys()), new Set([robot.id, chore.id, rest.id, asked.id]));
  for (const hidden of [after, backlog, inbox, aiTask, held, done]) assert.equal(by.has(hidden.id), false, hidden.title);
  assert.deepEqual(
    [by.get(robot.id)!.categoryId, by.get(robot.id)!.waiting, by.get(robot.id)!.dueDate, by.get(robot.id)!.priority],
    ["robot", 1, "2026-11-20", 1]
  );
  assert.deepEqual([by.get(chore.id)!.categoryId, by.get(chore.id)!.tags, by.get(chore.id)!.scheduledDate], ["home", ["家事"], "2026-11-12"], "タグが、プロジェクトより先");
  assert.deepEqual([by.get(rest.id)!.categoryId, by.get(rest.id)!.timeBlockStart, by.get(rest.id)!.timeBlockEnd], ["other", "2026-11-14T10:00:00", "2026-11-14T11:00:00"]);
  assert.deepEqual([by.get(asked.id)!.categoryId, by.get(asked.id)!.status], ["robot", "waiting"], "AIの質問に答える番も、列に入る");
  // 設定を渡せば、その設定で決め直す(保存はしない)
  const moved = frameTasks({ ...S, rules: [], restId: "trade" });
  assert.deepEqual(new Set(moved.map((x) => x.categoryId)), new Set(["trade"]));
  assert.equal(frameTasks().find((x) => x.id === robot.id)!.categoryId, "robot");
});

test("ルールの材料: 終わっていないタスクの、計画名・タグ・プロジェクトと件数(多い順)", () => {
  clear();
  mk("【ロボット】1", { tags: ["家事", "家事"], project: "company" });
  mk("【ロボット】2", { tags: ["相場"], project: "company", status: "backlog" });
  mk("【練習】右手", { tags: ["家事"], project: "private", status: "inbox" });
  mk("名前の無い物", { project: null });
  const done = mk("【済んだ計画】1", { tags: ["済みのタグ"], project: "old" });
  updateTask(done.id, { status: "done" }, "human");
  const archived = mk("【やめた計画】1", { project: "gone" });
  updateTask(archived.id, { status: "archived" }, "human");
  const f = frameFacets();
  assert.deepEqual(f.plan, [{ value: "ロボット", count: 2 }, { value: "練習", count: 1 }]);
  assert.deepEqual(f.tag, [{ value: "家事", count: 2 }, { value: "相場", count: 1 }], "同じタスクの同じタグは1回だけ数える");
  assert.deepEqual(f.project, [{ value: "company", count: 2 }, { value: "private", count: 1 }]);
});

test("受け口: 読むのは鍵があればよい。設定を変えられるのは人間だけ", async () => {
  clear();
  const task = mk("【ロボット】現場を決める");
  process.env.API_TOKEN = "frames-640-route";
  process.env.APP_PASSWORD = "pw-640";
  try {
    const call = async (method: "GET" | "PUT", body?: unknown, headers: Record<string, string> = { authorization: "Bearer frames-640-route" }) => {
      const req = new NextRequest("http://localhost/api/frames", { method, headers: { ...headers, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const res = await (method === "GET" ? framesGet(req) : framesPut(req));
      return { status: res.status, body: (await res.json()) as { settings?: FrameSettings; tasks?: { id: string; categoryId: string | null }[]; facets?: Record<string, unknown[]>; error?: string } };
    };
    const got = await call("GET");
    assert.equal(got.status, 200);
    assert.deepEqual(got.body.settings, DEFAULT_FRAME_SETTINGS);
    assert.deepEqual(got.body.tasks!.map((x) => [x.id, x.categoryId]), [[task.id, "robot"]]);
    assert.deepEqual(Object.keys(got.body.facets!).sort(), ["plan", "project", "tag"]);
    assert.equal((await call("GET", undefined, {})).status, 401);
    assert.equal((await call("PUT", S, {})).status, 401);
    // AIの名前の付いた鍵では変えられない
    const byAi = await call("PUT", S, { authorization: "Bearer frames-640-route", "x-actor-id": "claude-code:haruki" });
    assert.equal(byAi.status, 403);
    assert.match(byAi.body.error!, /人間/);
    assert.deepEqual(getFrameSettings(), DEFAULT_FRAME_SETTINGS, "断った時は、設定を変えない");
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
});
