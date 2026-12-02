/**
 * #1052: 下のタブ(スマホ)とサイドバー(PC)の「あなたの番」の数は、サーバーの数を足して出す。
 * 「あとで」にしまった質問は、サーバーの数に入らない(AI の画面のタブの数と合わせる)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { yourTurnTotal } from "../components/yourTurn";

test("報告と質問の数を足す", () => {
  assert.equal(yourTurnTotal({ review: 2, questions: 1 }), 3);
  assert.equal(yourTurnTotal({ review: 2, questions: 0 }), 2);
  assert.equal(yourTurnTotal({ review: 0, questions: 4 }), 4);
});

test("数が無い時は 0 として数える(読めなかった時に NaN を出さない)", () => {
  assert.equal(yourTurnTotal({}), 0);
  assert.equal(yourTurnTotal({ review: 1 }), 1);
  assert.equal(yourTurnTotal({ questions: 1 }), 1);
  assert.equal(yourTurnTotal(null), 0);
  assert.equal(yourTurnTotal(undefined), 0);
});
