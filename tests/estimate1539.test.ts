/**
 * 見積りの案(#1539)。見積りの無いタスクに、題名の似たタスクの長さから案を5分刻みで出す。
 * - 長さは 実績 → 終えたタスクの時間の枠 → 見積り の順に取る(人間の画面には実績の欄が無い)
 * - 似たタスクを近い順に5件まで使い、真ん中の値を案にする。似た物が無ければ、同じ持ち場のふだんの長さ(5件以上の時だけ)
 * - 同じ担い手(人間か AI か)のタスクだけを元にする。案を出すタスク自身・片付けた物・1年より前に終えた物は使わない
 * - 案は出すだけ。台帳には書かない。読めるのは人間の画面だけ
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";
import { createTask, getTask } from "../lib/tasks";
import { DONE_LOOKBACK_DAYS, estimateHintFor } from "../lib/estimateHint";
import {
  BLOCK_MAX_MIN,
  hintBasisText,
  median,
  minutesOf,
  pickEstimate,
  roundTo5,
  SIMILAR_TAKE,
  USUAL_MIN_COUNT,
  type EstimateSource,
} from "../lib/estimateHintRules";
import { GET as hintRoute } from "../app/api/tasks/[id]/estimate-hint/route";

const clear = () => getDb().run(sql`DELETE FROM tasks`);
let n = 0;
const src = (over: Partial<EstimateSource>): EstimateSource => ({
  id: `s${++n}`,
  seq: n,
  title: "歯医者の予約",
  status: "done",
  project: null,
  actualMin: null,
  estimateMin: null,
  timeBlockStart: null,
  timeBlockEnd: null,
  ...over,
});

test("1件の長さは 実績 → 終えたタスクの時間の枠 → 見積り の順。0・空・長すぎる枠・終わっていない枠は使わない", () => {
  const block = { timeBlockStart: "2026-12-01T10:00:00", timeBlockEnd: "2026-12-01T10:45:00" };
  assert.deepEqual(minutesOf(src({ actualMin: 20, estimateMin: 60, ...block })), { minutes: 20, basis: "actual" });
  assert.deepEqual(minutesOf(src({ actualMin: 0, estimateMin: 60, ...block })), { minutes: 45, basis: "block" });
  assert.deepEqual(minutesOf(src({ estimateMin: 60, ...block, status: "todo" })), { minutes: 60, basis: "estimate" }, "終わっていない枠は予定でしかない");
  assert.deepEqual(minutesOf(src({ estimateMin: 30 })), { minutes: 30, basis: "estimate" });
  assert.equal(minutesOf(src({ estimateMin: 0 })), null);
  assert.equal(minutesOf(src({})), null);
  // 枠の長さ: ちょうど半日は使い、それを超えると置き間違いとみなす。終わりが始まりより前・同じも使わない
  assert.deepEqual(minutesOf(src({ timeBlockStart: "2026-12-01T08:00:00", timeBlockEnd: "2026-12-01T20:00:00" })), { minutes: BLOCK_MAX_MIN, basis: "block" });
  assert.equal(minutesOf(src({ timeBlockStart: "2026-12-01T08:00:00", timeBlockEnd: "2026-12-01T20:05:00" })), null);
  assert.equal(minutesOf(src({ timeBlockStart: "2026-12-01T10:00:00", timeBlockEnd: "2026-12-01T10:00:00" })), null);
  assert.equal(minutesOf(src({ timeBlockStart: "2026-12-01T10:00:00", timeBlockEnd: "2026-12-01T09:00:00" })), null);
  assert.equal(minutesOf(src({ timeBlockStart: "壊れた", timeBlockEnd: "2026-12-01T09:00:00" })), null);
  // 日をまたぐ枠も分で数える
  assert.deepEqual(minutesOf(src({ timeBlockStart: "2026-12-01T23:30:00", timeBlockEnd: "2026-12-02T00:15:00" })), { minutes: 45, basis: "block" });
});

test("案は真ん中の値を5分刻みにする(5分未満は5分)", () => {
  assert.equal(median([90, 10, 20]), 20);
  assert.equal(median([10, 40, 20, 30]), 25);
  assert.equal(median([7]), 7);
  assert.equal(roundTo5(2), 5);
  assert.equal(roundTo5(0), 5);
  assert.equal(roundTo5(22), 20);
  assert.equal(roundTo5(22.5), 25);
  assert.equal(roundTo5(23), 25);
  assert.equal(roundTo5(60), 60);
});

test("似たタスクを近い順に5件まで使う。長さの分からない物は数えない。案の元と件数を返す", () => {
  const pool = [
    src({ title: "歯医者の予約を取る", estimateMin: 10 }),
    src({ title: "歯医者の予約", actualMin: 15 }),
    src({ title: "歯医者の予約(2回目)", timeBlockStart: "2026-12-01T10:00:00", timeBlockEnd: "2026-12-01T10:30:00" }),
    src({ title: "歯医者の予約 再", estimateMin: 25 }),
    src({ title: "歯医者の予約の電話", estimateMin: 200 }),
    src({ title: "歯医者の予約の確認", estimateMin: 300 }),
    src({ title: "歯医者の予約メモ" }),
    src({ title: "確定申告の書類", estimateMin: 120 }),
  ];
  const h = pickEstimate("歯医者の予約", null, pool)!;
  assert.equal(h.from, "similar");
  assert.equal(h.count, SIMILAR_TAKE);
  // 同じ題名が一番近い。長さの無い「メモ」と、似ていない確定申告は入らない
  assert.equal(h.samples[0].title, "歯医者の予約");
  assert.ok(h.samples.every((s) => s.title.startsWith("歯医者の予約")));
  assert.ok(!h.samples.some((s) => s.title === "歯医者の予約メモ"));
  assert.equal(h.minutes, roundTo5(median(h.samples.map((s) => s.minutes))));
  assert.deepEqual(new Set(h.samples.map((s) => s.basis)), new Set(["actual", "block", "estimate"]));
  assert.equal(hintBasisText(h), `似たタスク${SIMILAR_TAKE}件の実績・時間の枠・見積りから`);
  // 1件でも案にする
  const one = pickEstimate("確定申告の書類を出す", null, pool)!;
  assert.deepEqual([one.minutes, one.count, one.samples[0].basis], [120, 1, "estimate"]);
  assert.equal(hintBasisText(one), "似たタスク1件の見積りから");
});

test("近さが同じ時は、元の並び(新しい順)の先の物を使う。近さの下限に届かない物は使わない", () => {
  const pool = Array.from({ length: SIMILAR_TAKE + 2 }, (_, i) => src({ title: "週の買い物", estimateMin: (i + 1) * 10 }));
  const h = pickEstimate("週の買い物", null, pool)!;
  assert.deepEqual(h.samples.map((s) => s.minutes), [10, 20, 30, 40, 50]);
  assert.equal(h.minutes, 30);
  // 2文字の組が1つも重ならない題名は似ていない
  assert.equal(pickEstimate("ゴミ出し", "x", [src({ title: "週の買い物", estimateMin: 30, project: "y" })]), null);
  // 少し重なっても、近さが下限(0.4)に届かなければ似ていない(「の予」「予約」だけが重なり、近さは約0.31)
  assert.equal(pickEstimate("歯医者の予約", "x", [src({ title: "病院の予約を変える", estimateMin: 30, project: "y" })]), null);
});

test("似たタスクが無ければ、同じ持ち場で長さの分かる物が5件以上ある時だけ、その真ん中を案にする", () => {
  const mine = Array.from({ length: USUAL_MIN_COUNT }, (_, i) => src({ title: `別の用事${"あいうえおかきくけこ"[i]}${"さしすせそ"[i]}`, project: "home", estimateMin: [10, 20, 30, 40, 200][i] }));
  const other = Array.from({ length: 10 }, () => src({ title: "まったく違う", project: "work", estimateMin: 5 }));
  const h = pickEstimate("ゴミ出し", "home", [...mine, ...other])!;
  assert.deepEqual([h.from, h.minutes, h.count, h.samples.length], ["usual", 30, USUAL_MIN_COUNT, 0]);
  assert.equal(hintBasisText(h), `似たタスクが無いので、ふだんの長さ(${USUAL_MIN_COUNT}件の真ん中)`);
  // 4件では出さない。長さの無い物は数えない
  assert.equal(pickEstimate("ゴミ出し", "home", [...mine.slice(1), src({ title: "用", project: "home" }), ...other]), null);
  // 持ち場なし(null)同士も同じ持ち場とみなす
  const loose = mine.map((t) => ({ ...t, project: null }));
  assert.equal(pickEstimate("ゴミ出し", null, loose)?.from, "usual");
  assert.equal(pickEstimate("ゴミ出し", "home", loose), null);
});

test("台帳から: 同じ担い手のタスクだけ。自身・片付けた物・1年より前に終えた物は使わない。見積りがある・終えたタスクには出さない", () => {
  clear();
  const now = new Date("2026-12-19T09:00:00Z");
  const db = getDb();
  const target = createTask({ title: "車検の予約", status: "todo" }, "human");
  const done = createTask({ title: "車検の予約を入れる", status: "done", estimateMin: 20 }, "human");
  db.update(tasks).set({ completedAt: new Date(now.getTime() - 10 * 86_400_000).toISOString() }).where(eq(tasks.id, done.id)).run();
  const open = createTask({ title: "車検の予約の電話", status: "todo", estimateMin: 30 }, "human");
  const old = createTask({ title: "車検の予約(去年)", status: "done", estimateMin: 500 }, "human");
  db.update(tasks).set({ completedAt: new Date(now.getTime() - (DONE_LOOKBACK_DAYS + 1) * 86_400_000).toISOString() }).where(eq(tasks.id, old.id)).run();
  createTask({ title: "車検の予約(片付けた)", status: "archived", estimateMin: 500 }, "human");
  createTask({ title: "車検の予約を調べる", status: "todo", estimateMin: 500, assigneeType: "ai" }, "human");
  const h = estimateHintFor(target.id, now)!;
  assert.deepEqual(h.samples.map((s) => s.minutes).sort((a, b) => a - b), [20, 30]);
  assert.equal(h.minutes, 25);
  assert.ok(h.samples.some((s) => s.seq === open.seq));
  // 自身は使わない(AI の報告で実績だけ付いた物も)
  db.update(tasks).set({ actualMin: 999 }).where(eq(tasks.id, target.id)).run();
  assert.ok(!estimateHintFor(target.id, now)!.samples.some((s) => s.seq === target.seq), "自身は使わない");
  db.update(tasks).set({ actualMin: null }).where(eq(tasks.id, target.id)).run();
  // 1年ちょうど前に終えた物は使う
  db.update(tasks).set({ completedAt: new Date(now.getTime() - DONE_LOOKBACK_DAYS * 86_400_000).toISOString() }).where(eq(tasks.id, old.id)).run();
  assert.equal(estimateHintFor(target.id, now)!.count, 3);
  // AI の仕事には AI の仕事の長さから
  const aiTask = createTask({ title: "車検の予約を調べ直す", status: "todo", assigneeType: "ai" }, "human");
  assert.deepEqual(estimateHintFor(aiTask.id, now)!.samples.map((s) => s.minutes), [500]);
  // 見積りがある・終えた・片付けた・無いタスクには出さない。案を出しても台帳には書かない
  assert.equal(estimateHintFor(open.id, now), null);
  assert.equal(estimateHintFor(done.id, now), null);
  db.update(tasks).set({ status: "archived" }).where(eq(tasks.id, aiTask.id)).run();
  assert.equal(estimateHintFor(aiTask.id, now), null);
  assert.equal(estimateHintFor("nope", now), null);
  assert.equal(getTask(target.id)!.estimateMin, null);
});

test("案を読めるのは人間の画面だけ(AI の鍵では断る)", async () => {
  clear();
  createTask({ title: "車検の予約を入れる", status: "todo", estimateMin: 20 }, "human");
  const t = createTask({ title: "車検の予約", status: "todo" }, "human");
  const call = (headers: Record<string, string> = {}) =>
    hintRoute(new NextRequest(`http://localhost/api/tasks/${t.id}/estimate-hint`, { headers }), { params: Promise.resolve({ id: t.id }) });
  const ok = await call();
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).hint.minutes, 20);
  process.env.API_TOKEN = "e1539";
  try {
    const ai = await call({ authorization: "Bearer e1539", "x-actor-id": "claude-code:app-dev" });
    assert.equal(ai.status, 403);
    assert.match((await ai.json()).error, /人間の画面だけ/);
    assert.equal((await call({ authorization: "Bearer wrong" })).status, 401);
  } finally {
    delete process.env.API_TOKEN;
  }
  // 案が無い時は null
  const lone = createTask({ title: "ゴミ出し", status: "todo" }, "human");
  const none = await hintRoute(new NextRequest(`http://localhost/api/tasks/${lone.id}/estimate-hint`), { params: Promise.resolve({ id: lone.id }) });
  assert.equal((await none.json()).hint, null);
});
