/** iOS でキーボードを閉じた後、画面下の＋とメニューが上に残る不具合の打ち消し量 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { driftShift, nextMaxHeight, stuckShift, vvShift } from "../components/ViewportHeal";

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
  // 80px 未満の差は、揺れか表示の姿の違いとみなす
  assert.equal(stuckShift(900, 932), 0);
  assert.equal(stuckShift(853, 932), 0);
  assert.equal(stuckShift(852, 932), 80);
  // まだ一度も測っていない時(一番高い値が0)は送らない
  assert.equal(stuckShift(596, 0), 0);
});

test("ステータスバーの分だけ低い姿は、低いまま残ったとみなさない(#379 の測り値)", () => {
  // 10/28 の本番: 一度だけ 932 で開き、その後のふだんの 873 で＋を 59px 下へ送り、画面の外へ出した
  assert.equal(stuckShift(873, 932), 0);
  // 覚えた値も今の姿に合わせる(残すと、次にキーボードで低いまま残った時に 59px 多く送る)
  assert.equal(nextMaxHeight(932, 873, 932), 873);
  assert.equal(stuckShift(537, nextMaxHeight(932, 873, 932)), 336);
  // 画面いっぱいの姿に戻れば、高い方を覚える
  assert.equal(nextMaxHeight(873, 932, 932), 932);
  // 境目: 80px 以上低い時は、これまでどおり一番高い値を残す
  assert.equal(nextMaxHeight(932, 853, 932), 853);
  assert.equal(nextMaxHeight(932, 852, 932), 932);
  // 同じ高さの時は変えない
  assert.equal(nextMaxHeight(873, 873, 932), 873);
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

test("表示領域だけが縮んだまま残った時: 固定の印がずれた分だけ下へ送る(#342 の測り値)", () => {
  // 18:31 の本番の値: 画面 873・表示領域 527 のまま 236px スクロールし、固定の物が 236px 上がった
  assert.equal(driftShift(873, 527, 1, 873 - 236, false), 236);
  // スクロールする前(印がずれていない)は送らない
  assert.equal(driftShift(873, 527, 1, 873, false), 0);
  // ふだん(表示領域が縮んでいない)は、端の跳ね返りで印が動いても送らない
  assert.equal(driftShift(873, 873, 1, 873 - 120, false), 0);
  assert.equal(driftShift(873, 873, 1, 988, false), 0);
  // キーボード表示中・指で拡大している時は送らない
  assert.equal(driftShift(873, 459, 1, 637, true), 0);
  assert.equal(driftShift(873, 436, 2, 600, false), 0);
  // 縮み方が揺れ(40px 未満)なら送らない
  assert.equal(driftShift(873, 850, 1, 800, false), 0);
});
