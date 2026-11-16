/**
 * 30回目のレビュー(QA)の、塞ぐテスト。29回目の後に足した物(#596〜#671)の、境目と同点を確かめる。
 * どれも、今のコードで通る。壊し方(mutants.mjs)のうち、今のテストを素通りした物を検出する。
 * リポジトリの外に置いてあるので、import は絶対パスで書く(tests/ へ取り込む時は "../lib/..." に直す)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, listTasks, updateTask, ValidationError } from "../lib/tasks";
import { dependencyGraph, setPrerequisites } from "../lib/deps";
import { normalizeSteps, STEP_MAX_CHARS, stepParts, updateStepProblems } from "../lib/stepRules";
import { nextSlot, slotAt, type FrameSettings } from "../lib/frameRules";
import { rankTurns, type Rankable } from "../lib/turnRank";
import { sawAfter } from "../lib/pushPolicy";
import { flushDuePushes, notifyHuman, pendingPushes, setPushTransport } from "../lib/pushQueue";
import { resetHumanSeen } from "../lib/humanSeen";
import { splitTaskRefs } from "../lib/taskRefs";

const AI = "ai:claude-code:qa30";
const refs = (text: string) => splitTaskRefs(text).filter((p) => p.seq !== null).map((p) => p.seq);

// ---- #666・#671 手順

test("手順の頭の番号: 3桁の数字で始まる中身は、番号として落とさない", () => {
  assert.deepEqual(normalizeSteps(["100. 円玉を用意する", "12. 送る", "365.日の予定を見る"]), ["100. 円玉を用意する", "送る", "365.日の予定を見る"]);
});

test("手順の中の URL: 後ろに続く記号は、いくつ並んでも URL に入れない。% の入った URL は、切らない", () => {
  assert.deepEqual(stepParts("https://example.com/a?!"), [
    { kind: "link", label: "example.com/a", href: "https://example.com/a" },
    { kind: "text", text: "?!" },
  ]);
  assert.deepEqual(stepParts("詳しくは https://example.com/a... を見る").map((p) => (p.kind === "link" ? p.href : p.text)), ["詳しくは ", "https://example.com/a", "... を見る"]);
  // 日本語を % で書いた URL(https://ja.wikipedia.org/wiki/%E6%9D%B1 など)は、終わりまで URL と読む
  const enc = "https://example.com/wiki/%E6%9D%B1%E4%BA%AC";
  const first = stepParts(`${enc} を開く`)[0];
  assert.deepEqual([first.kind, first.kind === "link" ? first.href : ""], ["link", enc]);
});

test("手順の形: 人間が作ったタスクに AI が足す手順も、長さを確かめる(要らないタスクでも、画面に出る)", () => {
  const long = "あ".repeat(STEP_MAX_CHARS + 1);
  const mine = { createdBy: "human", assigneeType: "human", steps: [] as string[] };
  assert.equal(updateStepProblems({ actor: AI, existing: mine, patch: { steps: [long] } }).length, 1);
  assert.match(updateStepProblems({ actor: AI, existing: mine, patch: { steps: [long] } })[0], /1行目が長すぎます/);
  // 8行も断る。空にするのは、要らないタスクなら通す
  assert.match(updateStepProblems({ actor: AI, existing: mine, patch: { steps: ["a", "b", "c", "d", "e", "f", "g", "h"] } })[0], /8行/);
  assert.deepEqual(updateStepProblems({ actor: AI, existing: { ...mine, steps: ["a"] }, patch: { steps: [] } }), []);
  // AI の担当のままの、AI が作ったタスクも同じ
  assert.equal(updateStepProblems({ actor: AI, existing: { createdBy: AI, assigneeType: "ai", steps: [] }, patch: { steps: [long] } }).length, 1);
});

test("手順の保存: REST や画面から来ても、1行500字・50行を超える物は断る(壊れた入力の守り)", () => {
  assert.throws(() => createTask({ title: "長い手順", steps: ["a".repeat(501)] }, "human"), ValidationError);
  assert.throws(() => createTask({ title: "多い手順", steps: Array.from({ length: 51 }, (_, i) => `手順${i}`) }, "human"), ValidationError);
  const ok = createTask({ title: "ちょうどの手順", steps: ["a".repeat(500)] }, "human");
  assert.equal(ok.steps[0].length, 500);
  assert.throws(() => updateTask(ok.id, { steps: ["b".repeat(501)] }, "human"), ValidationError);
});

// ---- #640 カテゴリの枠

const frames = (slots: FrameSettings["slots"]): FrameSettings => ({
  categories: [
    { id: "trade", name: "トレード" },
    { id: "robot", name: "ロボット" },
  ],
  restId: null,
  rules: [],
  slots,
});

test("枠の重なり: 同じ時刻に始まる2つの枠は、先に書いた枠を今の枠にする(読むたびに替わらない)", () => {
  const s = frames([
    { id: "wide", categoryId: "trade", days: [1], start: "09:00", end: "12:00" },
    { id: "narrow", categoryId: "robot", days: [1], start: "09:00", end: "10:00" },
  ]);
  assert.equal(slotAt(s, 1, 9 * 60 + 30)?.slot.id, "wide");
  // 後から始まる枠は、書いた順に関わらず、後から始まる方
  const t = frames([
    { id: "late", categoryId: "robot", days: [1], start: "09:30", end: "10:00" },
    { id: "wide", categoryId: "trade", days: [1], start: "09:00", end: "12:00" },
  ]);
  assert.equal(slotAt(t, 1, 9 * 60 + 45)?.slot.id, "late");
  assert.equal(slotAt(t, 1, 10 * 60)?.slot.id, "wide", "狭い枠の終わりの時刻ちょうどは、広い枠に戻る");
});

test("次の枠: ちょうど今始まった枠は「次」に数えない(来週の同じ曜日に回す)", () => {
  const s = frames([{ id: "a", categoryId: "trade", days: [1], start: "09:00", end: "10:00" }]);
  const at = nextSlot(s, 1, 9 * 60);
  assert.deepEqual([at?.daysAhead, at?.inMin], [7, 7 * 1440]);
  // 1分前なら、今日の1分後
  const before = nextSlot(s, 1, 9 * 60 - 1);
  assert.deepEqual([before?.daysAhead, before?.inMin], [0, 1]);
});

// ---- #637 やる順

const node = (seq: number, extra: Partial<Rankable>): Rankable => ({ seq, dueDate: null, scheduledDate: null, priority: null, waiting: 0, ...extra });

test("やる順の同点: 7日以内の段は 日付 → 優先度 → 番号。待たせている段は 件数 → 優先度 → 日付 → 番号", () => {
  const today = "2031-06-10";
  // 7日以内: 同じ日なら、優先度の高い物(P2)を、優先度の無い物より先にする。番号は逆にしてある
  const soon = rankTurns([node(1, { dueDate: "2031-06-13" }), node(2, { dueDate: "2031-06-13", priority: 2 }), node(3, { dueDate: "2031-06-12", priority: 3 })], today);
  assert.deepEqual(soon.map((r) => [r.node.seq, r.tier]), [[3, "soon"], [2, "soon"], [1, "soon"]]);
  // 待たせている: 件数と優先度が同じなら、日付の近い物を先にする。日付の無い物は後ろ
  const blocking = rankTurns(
    [node(1, { waiting: 2 }), node(2, { waiting: 2, dueDate: "2031-07-20" }), node(3, { waiting: 2, scheduledDate: "2031-07-01" }), node(4, { waiting: 3 })],
    today
  );
  assert.deepEqual(blocking.map((r) => [r.node.seq, r.tier]), [[4, "blocking"], [3, "blocking"], [2, "blocking"], [1, "blocking"]]);
});

// ---- #644 探す

test("一覧の検索: 数字で始まる語は、番号の検索にしない(「3月の請求」は題名から探す)", () => {
  for (let i = 0; i < 4; i++) createTask({ title: `埋め草${i}` }, "human");
  const a = createTask({ title: "3月の請求を出す" }, "human");
  assert.ok((a.seq ?? 0) > 3);
  assert.deepEqual(listTasks({ q: "3月の請求" }).map((t) => t.id), [a.id]);
  assert.deepEqual(listTasks({ q: "３月" }).map((t) => t.id), [a.id], "全角の数字でも当たる");
  // 数字だけ・# 付きは、番号で探す
  assert.deepEqual(listTasks({ q: `#${a.seq}` }).map((t) => t.id), [a.id]);
  assert.deepEqual(listTasks({ q: "3" }).map((t) => t.seq), [3]);
});

// ---- #646 通知

test("見たかの判定: 出来事と同じ時刻の操作・画面の記録は「見た」に数えない(後の物だけ)", async () => {
  // 出来事と同じ時刻の操作(たとえば、その出来事を起こした呼び出し)は、見た事にしない
  assert.equal(sawAfter(1_000, null, 1_000), false);
  assert.equal(sawAfter(1_000, null, 1_001), true);
  assert.equal(sawAfter(1_000, 1_000, 900), false, "同じ時刻の読み直しも、見た事にしない");

  const sent: unknown[] = [];
  setPushTransport({ enabled: () => true, send: async (p) => (sent.push(p), 1) });
  resetHumanSeen();
  const db = getDb();
  db.run(sql`DELETE FROM push_pending`);
  db.run(sql`DELETE FROM page_views`);
  db.run(sql`DELETE FROM meta WHERE key = 'push.lastBundleAt'`);
  const at = (h: number, m: number) => new Date(2031, 2, 15, h, m, 0);
  const text = (n: number) => ({ title: `報告${n}`, body: `#${n} 題名\n1行目`, url: `/ai?task=t${n}`, tag: `delivered-t${n}` });
  assert.equal(await notifyHuman("report", text(1), at(10, 0)), "send");
  assert.equal(await notifyHuman("report", text(2), at(10, 5)), "hold-bundle");
  // 報告と同じ時刻の画面の記録では、見た事にしない。30分後に送る
  db.run(sql`INSERT INTO page_views (at, kind, path, device, app, sid) VALUES (${at(10, 5).toISOString()}, 'view', '/ai', 'phone', 1, 's30qa')`);
  assert.equal(await flushDuePushes(at(10, 30)), 1);
  assert.deepEqual(sent, [text(1), text(2)]);
  assert.deepEqual(pendingPushes(), []);
  setPushTransport(null);
});

// ---- #633 番号

test("文の中の番号: 「pull request #5」「プルリクエスト #5」は、タスクの番号にしない", () => {
  assert.deepEqual(refs("詳しくは pull request #5 を見る"), []);
  assert.deepEqual(refs("プルリクエスト #5 を出した"), []);
  assert.deepEqual(refs("プルリクエスト#5"), []);
  // 手前の語が PR でなければ、番号にする
  assert.deepEqual(refs("前の request は #5 と #6"), [5, 6]);
});

// ---- #632 依存図

test("依存図の「◯件が待つ」: 済んだ前提には付けない(後続が残っていても、もう待たせていない)", () => {
  const a = createTask({ title: "【QA30】先にやる", status: "todo" }, "human");
  const b = createTask({ title: "【QA30】後でやる", status: "todo" }, "human");
  setPrerequisites(b.id, [a.id], "human");
  const before = dependencyGraph().nodes.find((n) => n.id === a.id);
  assert.equal(before?.waiting, 1);
  updateTask(a.id, { status: "done" }, "human");
  const g = dependencyGraph();
  assert.equal(g.nodes.find((n) => n.id === a.id)?.waiting, 0);
  assert.equal(g.nodes.find((n) => n.id === b.id)?.blocked, false);
});
