/** #470 記録庫: 動き出しで記録が戻るのが遅れた所など、点の無い間を見つけ、線を実線と点線に分ける */
import { test } from "node:test";
import assert from "node:assert/strict";
import { findGaps, findJumps, splitLine, toOriginal } from "../lib/lifelog/trackMap";

const T0 = Date.parse("2026-11-01T05:00:00Z");
/** 作った点: 基準の場所から東へ dx m、T0 から s 秒後 */
const pt = (dx: number, s: number, accuracy?: number) => ({
  lat: 35.66,
  lon: 139.7 + dx / (111_320 * Math.cos((35.66 * Math.PI) / 180)),
  at: new Date(T0 + s * 1000).toISOString(),
  ...(accuracy !== undefined ? { accuracy } : {}),
});

test("findGaps: walking off after the phone paused leaves a gap, with its minutes and metres", () => {
  // 同じ所に20分いて、歩き出してから12分、点が来なかった。戻った時は 600m 先にいた(作った値)
  const pts = [pt(0, 0, 10), pt(5, 600, 10), pt(0, 1200, 10), pt(601, 1920, 20), pt(650, 1950, 10)];
  const g = findGaps(pts);
  assert.deepEqual([...g.keys()], [3]);
  assert.deepEqual(g.get(3), { seconds: 720, meters: 600 });
});

test("findGaps: a long stay in one place and an ordinary walk are not gaps", () => {
  // 何時間空いても、前後の点が近ければ止まっていただけ
  assert.equal(findGaps([pt(0, 0, 10), pt(30, 4 * 3600, 10)]).size, 0);
  // 30秒ごとに 40m ずつ歩く
  assert.equal(findGaps([0, 1, 2, 3, 4].map((k) => pt(k * 40, k * 30, 10))).size, 0);
  // 速い電車でも、点が続いていれば点の無い間にしない
  assert.equal(findGaps([0, 1, 2].map((k) => pt(k * 1500, k * 60, 10))).size, 0);
});

test("findGaps: both limits hold at their edges", () => {
  // 3分ちょうど空いて 250m 先は、点の無い間
  assert.deepEqual([...findGaps([pt(0, 0), pt(250, 180)]).keys()], [1]);
  // 3分に1秒足りなければ、離れていても点の無い間にしない
  assert.equal(findGaps([pt(0, 0), pt(2000, 179)]).size, 0);
  // 200m ちょうどは点の無い間、199m は違う
  assert.equal(findGaps([pt(0, 0), pt(200.5, 600)]).size, 1);
  assert.equal(findGaps([pt(0, 0), pt(199, 600)]).size, 0);
});

test("findGaps: the accuracy of both points is taken off the distance", () => {
  // 300m 離れて見えても、誤差がそれぞれ 60m なら動いたのは 180m。点の無い間にしない
  assert.equal(findGaps([pt(0, 0, 60), pt(300, 900, 60)]).size, 0);
  // 誤差が小さければ同じ 300m で点の無い間
  assert.equal(findGaps([pt(0, 0, 10), pt(300, 900, 10)]).size, 1);
});

test("splitLine: solid runs and dashed gaps cover the whole line in order", () => {
  assert.deepEqual(splitLine(5, new Set<number>()), { solid: [[0, 4]], dashed: [] });
  assert.deepEqual(splitLine(5, new Set([3])), { solid: [[0, 2], [3, 4]], dashed: [[2, 3]] });
  // 点の無い間が続くと、間の1点だけの実線は描かない
  assert.deepEqual(splitLine(4, new Set([1, 2])), { solid: [[2, 3]], dashed: [[0, 1], [1, 2]] });
  // 最後の点の前が点の無い間
  assert.deepEqual(splitLine(3, new Set([2])), { solid: [[0, 1]], dashed: [[1, 2]] });
  assert.deepEqual(splitLine(1, new Set<number>()), { solid: [], dashed: [] });
  assert.deepEqual(splitLine(0, new Set<number>()), { solid: [], dashed: [] });
});

test("toOriginal: a gap found after a jumped point marks the right point in the list", () => {
  // 2点目が位置ずれ。線に入れた点では3番目(2)の前が点の無い間で、もとの点では4番目(3)
  const pts = [pt(0, 0, 10), pt(-2500, 20, 10), pt(30, 60, 10), pt(800, 900, 10), pt(850, 930, 10)];
  const jumps = findJumps(pts);
  assert.deepEqual([...jumps.keys()], [1]);
  const kept = pts.filter((_, i) => !jumps.has(i));
  const gaps = findGaps(kept);
  assert.deepEqual([...gaps.keys()], [2]);
  assert.deepEqual([...toOriginal(gaps, pts.length, jumps).keys()], [3]);
  // 位置ずれの点が無ければ、番号はそのまま
  assert.deepEqual([...toOriginal(new Map([[1, "x"]]), 3, new Set<number>()).entries()], [[1, "x"]]);
});
