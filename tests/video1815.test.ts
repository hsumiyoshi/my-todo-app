/**
 * #1815: スマホの写真アプリにある動画を、添付で選べるようにする。
 * 選ぶ窓に伝える種類と、大きすぎる時・秘書の窓で読めない時の文を見る。画面の動きは scripts/e2e/vd1815.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatRefusal, FILE_ACCEPT, FILE_MAX, fitSeconds, PHOTO_ACCEPT, refusal, SMALL_ACCEPT, tooBig } from "../lib/fileRules";

test("選ぶ窓に伝える種類: 「写真・動画」も「ファイル」も、写真と動画の両方。秘書の窓の「ファイル」は、PDF と文字だけ", () => {
  assert.deepEqual(PHOTO_ACCEPT.split(","), ["image/*", "video/*"]);
  const all = FILE_ACCEPT.split(",");
  assert.ok(all.includes("image/*") && all.includes("video/*") && all.includes(".mov"));
  assert.ok(!/image|video/.test(SMALL_ACCEPT));
});

test("大きすぎる動画は、今の大きさ・上限・切り方を書く。上限ちょうどは通る", () => {
  assert.equal(refusal("IMG_1.MOV", FILE_MAX.video), null);
  const why = refusal("IMG_1.MOV", 82_400_000)!;
  assert.match(why, /^「IMG_1\.MOV」が大きすぎます\(82\.4MB。動画は1本 50MB まで\)。短く切ってから、選び直してください。/);
  assert.match(why, /「完了」→「ビデオを新規クリップとして保存」で切れます\(元の動画も残ります\)$/);
  assert.match(tooBig("a.mp4", "video"), /^「a\.mp4」が大きすぎます\(動画は1本 50MB まで\)。/);
  // 動画のほかは、今までの文のまま
  assert.equal(refusal("a.zip", FILE_MAX.zip + 1), "「a.zip」が大きすぎます(zipは1つ 30MB まで)");
});

test("何秒まで切れば入るか: 1割の余りを見る。1秒も入らない・長さが分からない時は出さない", () => {
  assert.equal(fitSeconds(100_000_000, 60), 27);
  assert.equal(fitSeconds(51_000_000, 10), 8);
  assert.equal(fitSeconds(45_000_000, 1), 1);
  assert.deepEqual([fitSeconds(100_000_000, 2), fitSeconds(100_000_000, 0), fitSeconds(100_000_000, Infinity), fitSeconds(100_000_000, NaN)], [null, null, null, null]);
});

test("Android の古い形とビデオカメラの形は、文字のファイルと取り違えずに断る", () => {
  for (const name of ["a.3gp", "a.3G2", "a.mts", "a.M2TS"]) assert.match(refusal(name, 10)!, /この形のままでは添えられません\(zip にまとめると添えられます\)/);
});

test("秘書の窓: 動画は、読める物と、代わりに添える所を書いて断る", () => {
  assert.equal(chatRefusal("IMG_1.MOV", 10), "「IMG_1.MOV」は、秘書の窓では読めません(読めるのは、写真・PDF・文字のファイル)。AI の画面の依頼か、タスクのコメントに添えると、担当の AI が読みます");
});
