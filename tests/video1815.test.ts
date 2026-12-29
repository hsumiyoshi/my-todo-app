/**
 * #1815: スマホの写真アプリにある動画を、添付で選べるようにする。
 * 選ぶ窓に伝える種類と、空きに入らない時・秘書の窓で読めない時の文を見る。画面の動きは scripts/e2e/vd1815.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatRefusal, FILE_ACCEPT, fitSeconds, PHOTO_ACCEPT, refusal, roomShort, SMALL_ACCEPT } from "../lib/fileRules";

test("選ぶ窓に伝える種類: 「写真・動画」も「ファイル」も、写真と動画の両方。秘書の窓の「ファイル」は、PDF と文字だけ", () => {
  assert.deepEqual(PHOTO_ACCEPT.split(","), ["image/*", "video/*"]);
  const all = FILE_ACCEPT.split(",");
  assert.ok(all.includes("image/*") && all.includes("video/*") && all.includes(".mov"));
  assert.ok(!/image|video/.test(SMALL_ACCEPT));
});

test("空きに入らない時(#1818): 空きと合計を書く。動画なら、切り方と、入る秒数も書く", () => {
  const MB = 1_000_000;
  assert.equal(roomShort(500 * MB, 500 * MB), null);
  assert.equal(roomShort(500 * MB + 1, 500 * MB), "サーバーの空きが足りません(空き 500.0MB。添えた物は合わせて 500.0MB)。いくつか外してください");
  const one = roomShort(800 * MB, 600 * MB, { name: "旅.mov", bytes: 700 * MB, seconds: 100 })!;
  assert.match(one, /「完了」→「ビデオを新規クリップとして保存」で切れます\(元の動画も残ります\)。「旅\.mov」は、64秒くらいまでなら入ります$/, "ほかの100MB を引いた空きで数える");
  // 長さが分からない・2本以上・1秒も入らない時は、秒数を書かない
  for (const v of [{ name: "旅.mov", bytes: 700 * MB }, { name: "旅.mov", bytes: 700 * MB, seconds: 1 }]) assert.match(roomShort(800 * MB, 600 * MB, v)!, /\(元の動画も残ります\)$/);
});

test("何秒まで切れば入るか: 1割の余りを見る。1秒も入らない・長さが分からない時は出さない", () => {
  const room = 50_000_000;
  assert.equal(fitSeconds(100_000_000, 60, room), 27);
  assert.equal(fitSeconds(45_000_000, 1, room), 1);
  assert.deepEqual([fitSeconds(100_000_000, 2, room), fitSeconds(100_000_000, 0, room), fitSeconds(100_000_000, Infinity, room), fitSeconds(100_000_000, NaN, room), fitSeconds(100_000_000, 60, -5)], [null, null, null, null, null]);
});

test("Android の古い形とビデオカメラの形は、文字のファイルと取り違えずに断る", () => {
  for (const name of ["a.3gp", "a.3G2", "a.mts", "a.M2TS"]) assert.match(refusal(name, 10)!, /この形のままでは添えられません\(zip にまとめると添えられます\)/);
});

test("秘書の窓: 動画は、読める物と、代わりに添える所を書いて断る", () => {
  assert.equal(chatRefusal("IMG_1.MOV", 10), "「IMG_1.MOV」は、秘書の窓では読めません(読めるのは、写真・PDF・文字のファイル)。AI の画面の依頼か、タスクのコメントに添えると、担当の AI が読みます");
});
