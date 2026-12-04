/**
 * #1111: 週タイムラインで、予定の下端を引いて長さを変える。日の表示と同じ決まり(lib/blockResize.ts)。
 * - 引いた量を15分刻みに丸める
 * - 短くしても15分は残す
 * - 24:00 を越えない
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resizedEnd, RESIZE_SNAP_MIN } from "../lib/blockResize";

const PX = 0.8; // 1分 0.8px(48px で1時間)
const nine = 9 * 60;
const ten = 10 * 60;

test("下へ引くと伸び、上へ引くと縮む(15分刻み)", () => {
  assert.equal(RESIZE_SNAP_MIN, 15);
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: 30 * PX, pxPerMin: PX }), ten + 30);
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: -30 * PX, pxPerMin: PX }), ten - 30);
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: 0, pxPerMin: PX }), ten, "動かさなければ、そのまま");
});

test("15分の半分より手前は切り捨て、半分からは次の刻みへ", () => {
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: 7 * PX, pxPerMin: PX }), ten);
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: 8 * PX, pxPerMin: PX }), ten + 15);
});

test("始まりより上へ引いても、15分は残す", () => {
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: -200 * PX, pxPerMin: PX }), nine + 15);
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: -45 * PX, pxPerMin: PX }), nine + 15, "ちょうど15分");
});

test("24:00 を越えない。23:50 始まりでも 24:00 で止める", () => {
  assert.equal(resizedEnd({ startMin: 23 * 60, origEnd: 23 * 60 + 30, dy: 120 * PX, pxPerMin: PX }), 24 * 60);
  assert.equal(resizedEnd({ startMin: 23 * 60 + 50, origEnd: 24 * 60, dy: -100 * PX, pxPerMin: PX }), 24 * 60);
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: 60 * PX, pxPerMin: PX, dayEnd: 10 * 60 + 30 }), 10 * 60 + 30, "日の終わりを渡せる");
});

test("刻みを渡せる", () => {
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: 12 * PX, pxPerMin: PX, snap: 30 }), ten);
  assert.equal(resizedEnd({ startMin: nine, origEnd: ten, dy: 16 * PX, pxPerMin: PX, snap: 30 }), ten + 30);
});
