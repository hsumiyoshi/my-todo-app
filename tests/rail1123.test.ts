/**
 * #1123: 右の列の今日のタイムラインで、予定を運んで時刻を変える(日のタイムラインと同じ事を、右の列でも)。
 * 運んだ先の始まりの決まり(lib/blockResize.ts の movedStart)。
 * - 掴んだ所が上端から何分下かを引く(上端が指の位置へ飛ばない)
 * - 15分刻みに丸める
 * - 長さは保ち、0:00 より前と、終わりが 24:00 を越える所へは置かない
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { movedStart } from "../lib/blockResize";

const ten = 10 * 60;

test("掴んだ所を引いて、運んだ分だけ動かす", () => {
  // 10:00 始まりの予定を、上端から20分下で掴み、指を 11:50 の所へ運ぶ → 11:30 始まり
  assert.equal(movedStart({ pointerMin: 11 * 60 + 50, grabMin: 20, duration: 60 }), 11 * 60 + 30);
  // 動かさなければ、そのまま
  assert.equal(movedStart({ pointerMin: ten + 20, grabMin: 20, duration: 60 }), ten);
  // 終日の札は、上端を指の位置に合わせる
  assert.equal(movedStart({ pointerMin: 15 * 60, grabMin: 0, duration: 30 }), 15 * 60);
});

test("15分の半分より手前は切り捨て、半分からは次の刻みへ", () => {
  assert.equal(movedStart({ pointerMin: ten + 7, grabMin: 0, duration: 60 }), ten);
  assert.equal(movedStart({ pointerMin: ten + 8, grabMin: 0, duration: 60 }), ten + 15);
  assert.equal(movedStart({ pointerMin: ten - 8, grabMin: 0, duration: 60 }), ten - 15);
});

test("0:00 より前へは置かない", () => {
  assert.equal(movedStart({ pointerMin: 5, grabMin: 30, duration: 60 }), 0);
  assert.equal(movedStart({ pointerMin: -40, grabMin: 0, duration: 60 }), 0);
});

test("長さを保ち、終わりが 24:00 を越える所へは置かない", () => {
  // 90分の予定を 23:30 へ運んでも、始まりは 22:30(終わりが 24:00)
  assert.equal(movedStart({ pointerMin: 23 * 60 + 30, grabMin: 0, duration: 90 }), 22 * 60 + 30);
  // 24時間より長い物は、0:00 に置く
  assert.equal(movedStart({ pointerMin: 12 * 60, grabMin: 0, duration: 30 * 60 }), 0);
  // 日の終わりを渡せる
  assert.equal(movedStart({ pointerMin: 20 * 60, grabMin: 0, duration: 60, dayEnd: 18 * 60 }), 17 * 60);
});

test("刻みを渡せる", () => {
  assert.equal(movedStart({ pointerMin: ten + 14, grabMin: 0, duration: 60, snap: 30 }), ten);
  assert.equal(movedStart({ pointerMin: ten + 16, grabMin: 0, duration: 60, snap: 30 }), ten + 30);
});
