/** iOS でキーボードを閉じた後、画面下の＋とメニューが上に残る不具合の打ち消し量 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextMaxHeight, stuckShift, vvShift } from "../components/ViewportHeal";

test("表示領域のずれ: ふだんは0、表示領域が基準より下へずれた分だけ下へ送る", () => {
  // ふだん: 表示領域とレイアウトの表示領域が同じ
  assert.equal(vvShift(844, 844, 0), 0);
  // キーボード表示中: 表示領域が縮む。ボタンは持ち上げない(キーボードの上に重ねない)
  assert.equal(vvShift(844, 508, 0), 0);
  assert.equal(vvShift(844, 508, 120), 0);
  // キーボードを閉じても offsetTop が残った: その分だけ下へ送る
  assert.equal(vvShift(844, 844, 24), 24);
  // レイアウトの表示領域だけが縮んだまま: 表示領域との差だけ下へ送る
  assert.equal(vvShift(553, 844, 0), 291);
  assert.equal(vvShift(844, 844.4, 0.3), 1);
});

test("低いまま残った画面: 一番高かった時との差だけ下へ送り、小さな揺れは0にする(#244)", () => {
  // ふだん: 一番高い値と同じ
  assert.equal(stuckShift(932, 932), 0);
  // キーボードを閉じた後も、高さが揃って低いまま(932 → 596)
  assert.equal(stuckShift(596, 932), 336);
  // 40px 未満の差は揺れとみなす
  assert.equal(stuckShift(900, 932), 0);
  assert.equal(stuckShift(892, 932), 40);
  // まだ一度も測っていない時(一番高い値が0)は送らない
  assert.equal(stuckShift(596, 0), 0);
});

test("一番高い画面の高さ: 高い方を残し、画面(screen)より高い値は画面の高さで止める(#322)", () => {
  // 初めて測った時
  assert.equal(nextMaxHeight(undefined, 956, 956), 956);
  // 低いまま読み込み直しても、端末に残した一番高い値は下げない
  assert.equal(nextMaxHeight(956, 620, 956), 956);
  // 画面より高い値は測り違いとみなす
  assert.equal(nextMaxHeight(2000, 956, 956), 956);
  // 画面の大きさが取れない時は、そのまま比べる
  assert.equal(nextMaxHeight(900, 956, 0), 956);
});
