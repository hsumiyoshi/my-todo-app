/**
 * 続けて押した時に、入れ替わった画面のボタンへ当たらないようにする決まり(36回目のレビュー。components/tapGuard.ts)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { GUARD_MS, GUARD_PX, repeated } from "../components/tapGuard";

test("同じ場所の、短い間の押下だけを捨てる", () => {
  const g = { x: 200, y: 600, until: 10_000 };
  const tap = (dx: number, dy: number, now: number, detail = 1) => repeated(g, { clientX: g.x + dx, clientY: g.y + dy, detail }, now);
  assert.equal(tap(3, -4, 9_999), true);
  assert.equal(tap(3, -4, 10_000), false, "時間がたてば、同じ場所も押せる");
  assert.equal(tap(GUARD_PX, 0, 9_000), true);
  assert.equal(tap(GUARD_PX, 1, 9_000), false, "別の場所は、いつでも押せる");
  assert.equal(tap(0, 0, 9_000, 0), false, "キーボードと読み上げの操作は捨てない");
  assert.equal(repeated(null, { clientX: 0, clientY: 0, detail: 1 }, 0), false);
  // 指で2回押す間(0.5〜1秒)より長く、次の操作の邪魔にならない短さ
  assert.ok(GUARD_MS >= 1_000 && GUARD_MS <= 2_000);
});
