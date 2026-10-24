/** #239: 写真を縮めて区切る計算(長いスクショの文字をつぶさない) */
import { test } from "node:test";
import assert from "node:assert/strict";
import { isSingleColor, slicePlan } from "../components/captureImage";

const hs = (p: ReturnType<typeof slicePlan>) => p.slices.map((s) => [s.y, s.height]);

test("写真の区切り: 幅は 1280px まで縮め、低い物は1枚のまま", () => {
  // 横長の紙の写真(4032x3024)
  assert.deepEqual([slicePlan(4032, 3024).width, slicePlan(4032, 3024).height, hs(slicePlan(4032, 3024))], [1280, 960, [[0, 960]]]);
  // 小さいスクショは拡大しない
  assert.deepEqual(hs(slicePlan(800, 600)), [[0, 600]]);
  // 縦長の紙の写真(3024x4032 → 1280x1707)は、短い切れ端を作らず1枚
  assert.deepEqual(hs(slicePlan(3024, 4032)), [[0, 1707]]);
});

test("写真の区切り: 長いスクショは高さ 1600px ごとに、48px 重ねて区切る", () => {
  // iPhone の長いスクショ(1170x5000。幅は縮めない)
  const p = slicePlan(1170, 5000);
  assert.equal(p.width, 1170);
  assert.equal(p.height, 5000);
  assert.deepEqual(hs(p), [[0, 1600], [1552, 1600], [3104, 1600], [4656, 344]]);
  // 隙間が無い(どの行もどれかの区切りに入る)
  for (let i = 1; i < p.slices.length; i++) assert.ok(p.slices[i].y < p.slices[i - 1].y + p.slices[i - 1].height);
  assert.equal(p.slices.at(-1)!.y + p.slices.at(-1)!.height, p.height);
});

test("写真の区切り: スマホの画面1枚分のスクショは区切らない(#243)", () => {
  // iPhone の画面1枚分(1290x2796 → 1280x2774、1179x2556)
  assert.deepEqual(hs(slicePlan(1290, 2796)), [[0, 2774]]);
  assert.deepEqual(hs(slicePlan(1179, 2556)), [[0, 2556]]);
  // Android の 20:9(1080x2400)
  assert.deepEqual(hs(slicePlan(1080, 2400)), [[0, 2400]]);
  // 画面2枚分を超える長いスクショは区切る
  assert.equal(slicePlan(1179, 5000).slices.length, 4);
});

test("写真の区切り: 最後の切れ端が低ければ前の区切りにつなげる", () => {
  // 1280x1800: 0-1600 と 1552-1800(248px)→ つなげて 0-1800
  assert.deepEqual(hs(slicePlan(1280, 1800)), [[0, 1800]]);
  // 1280x3300: 0-1600, 1552-3152, 3104-3300(196px)→ 1552-3300
  assert.deepEqual(hs(slicePlan(1280, 3300)), [[0, 1600], [1552, 1748]]);
});

test("#348: 縮めた写真が1色だけか(読めずに白い下地だけが残った写真を見つける)", () => {
  const px = (...cs: [number, number, number][]) => cs.flatMap(([r, g, b]) => [r, g, b, 255]);
  // 真っ白・真っ黒は1色。JPEG の小さな揺れ(2以内)も1色に数える
  assert.equal(isSingleColor(px([255, 255, 255], [255, 255, 255], [255, 255, 255])), true);
  assert.equal(isSingleColor(px([0, 0, 0], [0, 0, 0])), true);
  assert.equal(isSingleColor(px([255, 255, 255], [254, 253, 255])), true);
  // 白い紙に文字が1つでもあれば1色ではない
  assert.equal(isSingleColor(px([255, 255, 255], [255, 255, 255], [34, 34, 34])), false);
  // 色むら(3以上の差)も1色ではない
  assert.equal(isSingleColor(px([240, 240, 240], [244, 240, 240])), false);
  // step 画素ごとに見る: 間を飛ばすと、飛ばした所の文字は見ない
  assert.equal(isSingleColor(px([255, 255, 255], [34, 34, 34], [255, 255, 255]), 2, 2), true);
  assert.equal(isSingleColor([]), true);
});
