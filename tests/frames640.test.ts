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
  bandsOn,
  type FrameSettings,
} from "../lib/frameRules";
import { frameFacets, frameTasks, getFrameSettings, saveFrameSettings } from "../lib/frames";
import { blocksIn, clockLabel, clockOf, dayAheadLabel, frameQueue, frameState, inQueue, type Clock, type QueueTask } from "../lib/frameNow";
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

test("タイムラインの帯: その曜日に掛かる枠を、始まりの早い順に返す。消したカテゴリの枠は出さない", () => {
  // 土曜: 家のこと 9:00〜11:00 と、その中のトレード 10:00〜10:30
  assert.deepEqual(bandsOn(S, 6), [
    { slotId: "b", categoryId: "home", name: "家のこと", order: 2, startMin: 540, endMin: 660 },
    { slotId: "c", categoryId: "trade", name: "トレード", order: 0, startMin: 600, endMin: 630 },
  ]);
  // 火曜と木曜: ロボット。枠の無い曜日は空
  assert.deepEqual(bandsOn(S, 2).map((b) => [b.slotId, b.name, b.order, b.startMin, b.endMin]), [["a", "ロボット", 1, 1260, 1380]]);
  assert.deepEqual(bandsOn(S, 4).map((b) => b.slotId), ["a"]);
  assert.deepEqual(bandsOn(S, 3), []);
  // 並び: 始まりの早い順。同じ時刻に始まる時は、長い枠を先にする(短い枠が上に重なる)
  const mixed: FrameSettings = {
    ...S,
    slots: [
      { id: "late", categoryId: "trade", days: [1], start: "20:00", end: "21:00" },
      { id: "short", categoryId: "robot", days: [1], start: "09:00", end: "09:30" },
      { id: "long", categoryId: "home", days: [1], start: "09:00", end: "12:00" },
      { id: "early", categoryId: "other", days: [1], start: "06:15", end: "07:00" },
    ],
  };
  assert.deepEqual(bandsOn(mixed, 1).map((b) => b.slotId), ["early", "long", "short", "late"]);
  assert.deepEqual(bandsOn(mixed, 1).map((b) => b.order), [3, 2, 1, 0], "色は、カテゴリの並び順で決まる");
  // 消したカテゴリの枠と、時刻の読めない枠・長さの無い枠は出さない(保存の時に断るが、古い記録に備える)
  const broken: FrameSettings = {
    ...S,
    slots: [
      { id: "gone", categoryId: "deleted", days: [1], start: "09:00", end: "10:00" },
      { id: "bad", categoryId: "robot", days: [1], start: "9時", end: "10:00" },
      { id: "zero", categoryId: "robot", days: [1], start: "10:00", end: "10:00" },
      { id: "back", categoryId: "robot", days: [1], start: "11:00", end: "10:00" },
      { id: "ok", categoryId: "robot", days: [1], start: "13:00", end: "13:15" },
    ],
  };
  assert.deepEqual(bandsOn(broken, 1).map((b) => [b.slotId, b.startMin, b.endMin]), [["ok", 780, 795]]);
  // 枠の無い最初の形では、帯は出ない
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].flatMap((d) => bandsOn(DEFAULT_FRAME_SETTINGS, d)), []);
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
  // JSON としては読めても、設定の形でない記録は使わない(カテゴリの無い設定で、画面が崩れないようにする)
  getDb().run(sql`UPDATE meta SET value = '{"categories":[],"rules":[]}' WHERE key = 'frames.settings'`);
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
  // 矢印のある Backlog は、依存図では「あなたの番」になる。枠の列には出さない
  const backlogFirst = mk("Backlog の前提", { status: "backlog" });
  const backlogNext = mk("Backlog の後続", { status: "backlog" });
  setPrerequisites(backlogNext.id, [backlogFirst.id], AI);

  const by = new Map(frameTasks().map((x) => [x.id, x]));
  assert.deepEqual(new Set(by.keys()), new Set([robot.id, chore.id, rest.id, asked.id]));
  for (const hidden of [after, backlog, inbox, aiTask, held, done, backlogFirst, backlogNext]) assert.equal(by.has(hidden.id), false, hidden.title);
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
    // タイムラインの帯は、設定だけを読む(タスクとルールの材料は返さない。段2)
    const only = async (query: string, headers: Record<string, string> = { authorization: "Bearer frames-640-route" }) => {
      const res = await framesGet(new NextRequest(`http://localhost/api/frames${query}`, { headers }));
      return { status: res.status, keys: Object.keys((await res.json()) as object).sort() };
    };
    assert.deepEqual(await only("?only=settings"), { status: 200, keys: ["settings"] });
    assert.deepEqual(await only("?only=tasks"), { status: 200, keys: ["facets", "settings", "tasks"] }, "知らない値は、全部を返す");
    assert.deepEqual((await only("?only=settings", {})).status, 401);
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

// ---- いまの枠(見ている人の時計で決める) ----

// 火曜 21:40
const NOW: Clock = { date: "2026-11-10", day: 2, minutes: 21 * 60 + 40 };
const q = (seq: number, categoryId: string | null, extra: Partial<QueueTask> = {}): QueueTask => ({
  id: `t${seq}`,
  seq,
  title: `タスク${seq}`,
  categoryId,
  dueDate: null,
  scheduledDate: null,
  priority: null,
  waiting: 0,
  timeBlockStart: null,
  timeBlockEnd: null,
  ...extra,
});

test("時計: 端末の日時から、日付・曜日・0時からの分を取る", () => {
  assert.deepEqual(clockOf(new Date(2026, 10, 10, 21, 40, 30)), { date: "2026-11-10", day: 2, minutes: 1300 });
  assert.deepEqual(clockOf(new Date(2026, 0, 4, 0, 5)), { date: "2026-01-04", day: 0, minutes: 5 });
  assert.equal(clockLabel(1300), "21:40");
  assert.equal(clockLabel(545), "09:05");
  assert.equal(dayAheadLabel(0, 2), "今日");
  assert.equal(dayAheadLabel(1, 2), "明日");
  assert.equal(dayAheadLabel(2, 2), "木曜");
  assert.equal(dayAheadLabel(5, 4), "火曜", "週をまたぐ");
  assert.equal(dayAheadLabel(7, 6), "土曜", "来週の同じ曜日");
});

test("列に入れるか: 時刻の決まった予定は、その時刻が過ぎるまで入れない。過ぎても済んでいなければ戻す", () => {
  assert.equal(inQueue(q(1, "robot"), NOW), true, "時間枠の無い物");
  assert.equal(inQueue(q(1, "robot", { timeBlockStart: "2026-11-10T22:30:00", timeBlockEnd: "2026-11-10T23:00:00" }), NOW), false, "今日の、これからの予定");
  assert.equal(inQueue(q(1, "robot", { timeBlockStart: "2026-11-10T21:30:00", timeBlockEnd: "2026-11-10T22:00:00" }), NOW), false, "いま、やっている予定");
  assert.equal(inQueue(q(1, "robot", { timeBlockStart: "2026-11-10T21:00:00", timeBlockEnd: "2026-11-10T21:40:00" }), NOW), true, "終わりの時刻ちょうどで戻す");
  assert.equal(inQueue(q(1, "robot", { timeBlockStart: "2026-11-10T10:00:00", timeBlockEnd: "2026-11-10T11:00:00" }), NOW), true, "今日の、過ぎた予定(やり残し)");
  assert.equal(inQueue(q(1, "robot", { timeBlockStart: "2026-11-14T10:00:00", timeBlockEnd: "2026-11-14T11:00:00" }), NOW), false, "先の日の予定");
  assert.equal(inQueue(q(1, "robot", { timeBlockStart: "2026-11-09T10:00:00", timeBlockEnd: "2026-11-09T11:00:00" }), NOW), true, "前の日の予定");
  assert.equal(inQueue(q(1, "robot", { timeBlockStart: "2026-11-10T22:30:00" }), NOW), false, "終わりの無い時間枠は、始まりで見る");
  assert.equal(inQueue(q(1, "robot", { timeBlockStart: "2026-11-10T21:40:00" }), NOW), true);
});

test("カテゴリの列: そのカテゴリの物だけを、やる順に並べる。先の時刻の予定は入れない", () => {
  const tasks = [
    q(1, "robot"),
    q(2, "robot", { waiting: 3 }),
    q(3, "home", { dueDate: "2026-11-01" }),
    q(4, "robot", { dueDate: "2026-11-10" }),
    q(5, "robot", { scheduledDate: "2026-11-12" }),
    q(6, "robot", { timeBlockStart: "2026-11-10T22:30:00", timeBlockEnd: "2026-11-10T23:00:00", priority: 0 }),
    q(7, null, { priority: 0 }),
  ];
  const robot = frameQueue(tasks, "robot", NOW);
  assert.deepEqual(robot.map((x) => x.node.seq), [4, 2, 5, 1]);
  assert.deepEqual(robot.map((x) => x.tier), ["now", "blocking", "soon", "later"]);
  assert.deepEqual(frameQueue(tasks, "home", NOW).map((x) => x.node.seq), [3]);
  assert.deepEqual(frameQueue(tasks, "trade", NOW), []);
  // 予定の時刻が過ぎれば、列に戻る(P0 なので先頭)
  assert.deepEqual(frameQueue(tasks, "robot", { ...NOW, minutes: 23 * 60 }).map((x) => x.node.seq), [6, 4, 2, 5, 1]);
  // 「今日」が変わると、段も変わる(予定日 11/12 が今日になる)
  assert.equal(frameQueue(tasks, "robot", { date: "2026-11-12", day: 4, minutes: 600 }).find((x) => x.node.seq === 5)!.tier, "now");
});

test("枠に重なる予定: 今日の、これからの(いまの)予定で、枠の時間に掛かる物。カテゴリは問わない", () => {
  const b = (seq: number, start: string, end: string | null, categoryId: string | null = "home") =>
    q(seq, categoryId, { timeBlockStart: `2026-11-10T${start}:00`, timeBlockEnd: end ? `2026-11-10T${end}:00` : null });
  const tasks = [
    b(1, "22:30", "23:00"), // 枠の中
    b(2, "21:30", "22:00"), // いま、やっている
    b(3, "20:00", "21:00"), // もう終わった
    b(4, "23:00", "23:30"), // 枠の終わりから始まる(重ならない)
    b(5, "22:45", "23:30", null), // 枠の終わりをまたぐ。カテゴリなし
    b(6, "22:00", null), // 終わりの無い時間枠
    q(7, "robot", { timeBlockStart: "2026-11-11T22:00:00", timeBlockEnd: "2026-11-11T22:30:00" }), // 明日
    q(8, "robot"), // 時間枠なし
  ];
  // ロボットの枠 21:00〜23:00
  const got = blocksIn(tasks, NOW, 21 * 60, 23 * 60);
  assert.deepEqual(got.map((x) => x.seq), [2, 6, 1, 5]);
  assert.deepEqual([got[0].startMin, got[0].endMin, got[0].title, got[0].id], [1290, 1320, "タスク2", "t2"]);
  assert.deepEqual([got[1].startMin, got[1].endMin], [1320, 1320], "終わりが無ければ、始まりと同じ");
  // 手で始めた時は、今から今日の終わりまでを見る
  assert.deepEqual(blocksIn(tasks, NOW, NOW.minutes, 1440).map((x) => x.seq), [2, 6, 1, 5, 4]);
  // 枠より前に終わる予定は出さない
  assert.deepEqual(blocksIn([b(9, "21:45", "21:50")], NOW, 22 * 60, 23 * 60), []);
  // 枠の中で、もう終わった予定は出さない(列に戻っている)
  assert.deepEqual(blocksIn([b(10, "21:00", "21:30"), b(11, "21:50", "22:10")], NOW, 21 * 60, 23 * 60).map((x) => x.seq), [11]);
  assert.deepEqual(blocksIn([], NOW, 0, 1440), []);
});

test("画面の様子: 枠の中・手で始めた・次の枠・枠なし", () => {
  assert.deepEqual(frameState(S, NOW, null), { kind: "now", categoryId: "robot", startMin: 1260, endMin: 1380, leftMin: 80 });
  // 手で始めたカテゴリは、枠の中でも外でも優先する
  assert.deepEqual(frameState(S, NOW, "home"), { kind: "manual", categoryId: "home" });
  assert.deepEqual(frameState(S, { ...NOW, minutes: 600 }, "trade"), { kind: "manual", categoryId: "trade" });
  // 無いカテゴリを覚えていたら、手で始めていない物として扱う
  assert.equal(frameState(S, NOW, "gone").kind, "now");
  // 枠の外
  const out = frameState(S, { ...NOW, minutes: 18 * 60 + 10 }, null);
  assert.equal(out.kind, "next");
  assert.deepEqual(out.kind === "next" && [out.next.slot.categoryId, out.next.daysAhead, out.next.inMin, out.next.startMin], ["robot", 0, 170, 1260]);
  // 枠が終わった直後は、次の枠
  assert.equal(frameState(S, { ...NOW, minutes: 23 * 60 }, null).kind, "next");
  assert.deepEqual(frameState({ ...S, slots: [] }, NOW, null), { kind: "none" });
  assert.deepEqual(frameState(DEFAULT_FRAME_SETTINGS, NOW, null), { kind: "none" }, "最初の形は、枠が無い");
  assert.deepEqual(frameState(DEFAULT_FRAME_SETTINGS, NOW, "robot"), { kind: "manual", categoryId: "robot" }, "枠が無くても、手で始められる");
});
