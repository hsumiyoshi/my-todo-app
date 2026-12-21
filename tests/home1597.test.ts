/**
 * #1597: スマホのホライズンで、上の欄を1行にたたむ(案A。lib/homeFold.ts)。
 * 人間は「ホライズンの上の方が長くて、毎回スクロールするのが大変」と書き、見本から案A を選んだ(質問691)。
 * - スマホだけたたむ。覚えていない時はたたみ、「開く」を押した("1")後は開いておく。PC はいつも開く
 * - たたんだ目標のカードの1行の文と、要対応の行に出す日付の点検の数
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HOME_FOLD_KEYS, gapTotal, goalsSummary, homeFolded, homeFoldNext } from "../lib/homeFold";

test("スマホ: 覚えていない時はたたむ。「開く」を押した後は開く。「たたむ」を押した後はたたむ", () => {
  assert.equal(homeFolded(true, null), true);
  assert.equal(homeFolded(true, "1"), false);
  assert.equal(homeFolded(true, "0"), true);
  assert.equal(homeFolded(true, "on"), true, "読めない値は、覚えていない時と同じ");
});

test("PC: 覚えた値に関わらず、たたまない", () => {
  for (const stored of [null, "1", "0", "x"]) assert.equal(homeFolded(false, stored), false, String(stored));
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

test("たたんだ目標の1行: 今週の目標を並べ、走っている計画があれば数を足す", () => {
  assert.equal(goalsSummary(["資料を仕上げる", "部屋を片付ける"], 0, false), "今週: 資料を仕上げる ・ 部屋を片付ける");
  assert.equal(goalsSummary(["資料を仕上げる"], 2, false), "今週: 資料を仕上げる / 計画 2件");
  assert.equal(goalsSummary([" 余白 ", ""], 0, false), "今週: 余白", "空の目標は飛ばし、前後の空白は取る");
});

test("たたんだ目標の1行: 目標が無い時・週の始めに選ぶ間", () => {
  assert.equal(goalsSummary([], 0, false), "今週はまだ選んでいません");
  assert.equal(goalsSummary([], 1, false), "今週はまだ選んでいません / 計画 1件");
  assert.equal(goalsSummary(["前の目標"], 0, true), "今週の目標を選ぶ", "選ぶ間は、選ぶ欄を先に知らせる");
});

test("日付の点検の数: 種類ごとの数を足す。0・負・数でない値は足さない", () => {
  assert.equal(gapTotal({ dueOnly: 9, schedOnly: 5, none: 9 }), 23);
  assert.equal(gapTotal({ dueOnly: 0, schedOnly: 0, none: 0 }), 0);
  assert.equal(gapTotal({ a: 2, b: -1, c: Number.NaN }), 2);
  assert.equal(gapTotal({}), 0);
});
