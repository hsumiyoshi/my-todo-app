/**
 * #1597: スマホのホライズンで、上の欄を1行にたたむ(案A。lib/homeFold.ts)。
 * 人間は「ホライズンの上の方が長くて、毎回スクロールするのが大変」と書き、見本から案A を選んだ(質問691)。
 * - スマホだけたたむ。覚えていない時はたたみ、「開く」を押した("1")後は開いておく。PC はいつも開く
 * - たたんだ目標のカードに添える計画の数と、日付の点検の数(1行の文は、計画の節目から作る。tests/miles1776.test.ts)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HOME_FOLD_KEYS, gapTotal, homeFoldable, homeFolded, homeFoldNext, planCountLabel } from "../lib/homeFold";

test("スマホ: 覚えていない時はたたむ。「開く」を押した後は開く。「たたむ」を押した後はたたむ", () => {
  assert.equal(homeFolded("goals", true, null), true);
  assert.equal(homeFolded("goals", true, "1"), false);
  assert.equal(homeFolded("goals", true, "0"), true);
  assert.equal(homeFolded("goals", true, "on"), true, "読めない値は、覚えていない時と同じ");
});

test("PC: 覚えた値に関わらず、たたまない", () => {
  for (const stored of [null, "1", "0", "x"]) assert.equal(homeFolded("goals", false, stored), false, String(stored));
});

test("AIのおすすめと日付の点検は、PC でも1行にたたむ(#1781)。目標は、PC ではいつも開く", () => {
  for (const part of ["suggest", "dates"] as const) {
    assert.equal(homeFoldable(part, false), true, part);
    assert.equal(homeFolded(part, false, null), true, part);
    assert.equal(homeFolded(part, false, "1"), false, part);
    assert.equal(homeFolded(part, true, null), true, part);
  }
  assert.equal(homeFoldable("goals", false), false);
  assert.equal(homeFoldable("goals", true), true);
});

test("押した後に覚える値: たたんでいれば開く、開いていればたたむ", () => {
  assert.equal(homeFoldNext(true), "1");
  assert.equal(homeFoldNext(false), "0");
});

test("覚える鍵は欄ごとに分け、AI画面の目標のカードの鍵とも分ける", () => {
  const keys = Object.values(HOME_FOLD_KEYS);
  assert.equal(new Set(keys).size, 3);
  assert.deepEqual(Object.keys(HOME_FOLD_KEYS).sort(), ["dates", "goals", "suggest"]);
  assert.ok(!keys.includes("todo:three:ai-open"));
});

test("計画の数の札: 計画がある時だけ出す(目標の文と分け、… で切れないようにする)", () => {
  assert.equal(planCountLabel(3), "計画 3件");
  assert.equal(planCountLabel(1), "計画 1件");
  assert.equal(planCountLabel(0), null);
  assert.equal(planCountLabel(-1), null);
  assert.equal(planCountLabel(1.5), null);
});

test("日付の点検の数: 種類ごとの数を足す。0・負・数でない値は足さない", () => {
  assert.equal(gapTotal({ dueOnly: 9, schedOnly: 5, none: 9 }), 23);
  assert.equal(gapTotal({ dueOnly: 0, schedOnly: 0, none: 0 }), 0);
  assert.equal(gapTotal({ a: 2, b: -1, c: Number.NaN }), 2);
  assert.equal(gapTotal({}), 0);
});
