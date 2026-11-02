/**
 * #442 記録庫: Google マップの道順が、電車を降りた駅を通らなかった。
 * 乗り物の区間の最初と最後の点(乗った・降りた駅の辺り)を、長くいた所の次に寄る点にする。
 * 点はすべて作り物(実際の記録は使わない)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rideEnds, routeUrl } from "../lib/lifelog/trackMap";

/** 基準から東へ dx m・北へ dy m の点。motion は Overland の動き */
const pt = (dx: number, dy: number, motion?: string[]) => ({
  lat: 35.66 + dy / 111_320,
  lon: 139.7 + dx / (111_320 * Math.cos((35.66 * Math.PI) / 180)),
  ...(motion ? { motion } : {}),
});
const W = ["walking"];
const D = ["driving"];
const at = (p: { lat: number; lon: number }) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
const stopsOf = (url: string | null) => new URL(url ?? "").searchParams.get("waypoints")?.split("|") ?? [];

test("rideEnds: 乗り物の点が2つ以上続く区間の、最初と最後の点を返す。停車と動きの無い点では区間を切らない", () => {
  const pts = [pt(0, 0, W), pt(100, 0, W), pt(200, 0, D), pt(800, 0, ["driving", "stationary"]), pt(900, 0, ["stationary"]), pt(1500, 0), pt(2000, 0, D), pt(2100, 0, W)];
  assert.deepEqual(rideEnds(pts), [{ board: 2, alight: 6 }]);
});

test("rideEnds: 乗り物の点が1つだけの区間は返さない。歩いて区切られた2つの区間は別々に返す", () => {
  assert.deepEqual(rideEnds([pt(0, 0, W), pt(100, 0, D), pt(200, 0, W)]), []);
  assert.deepEqual(rideEnds([pt(0, 0, W), pt(100, 0, D), pt(200, 0, D), pt(300, 0, ["running"]), pt(400, 0, D), pt(500, 0, D), pt(600, 0, ["cycling"])]), [
    { board: 1, alight: 2 },
    { board: 4, alight: 5 },
  ]);
  // 最後まで乗り物のままでも返す
  assert.deepEqual(rideEnds([pt(0, 0, W), pt(100, 0, D), pt(200, 0, D)]), [{ board: 1, alight: 2 }]);
});

test("routeUrl: 歩いて電車に乗り、降りて歩いた日は、降りた点と乗った点を通る", () => {
  // 東へ歩き、電車で北西へ大きく回り、降りて少し東へ歩く
  const pts = [
    pt(0, 0, W),
    pt(300, 0, W),
    pt(600, 0, W),
    pt(500, 1000, D),
    pt(0, 2000, D),
    pt(-1000, 2500, D),
    pt(-2000, 2400, D),
    pt(-1800, 2300, W),
    pt(-1600, 2300, W),
  ];
  const stops = stopsOf(routeUrl(pts, "walking"));
  assert.equal(stops.length, 3);
  assert.ok(stops.includes(at(pts[3])), `乗った点: ${stops}`);
  assert.ok(stops.includes(at(pts[6])), `降りた点: ${stops}`);
  // 寄る順は時刻の順
  assert.ok(stops.indexOf(at(pts[3])) < stops.indexOf(at(pts[6])));
});

test("routeUrl: 長くいた所が先。空きが1つなら、乗った点より降りた点を選ぶ。出発・着きの点は寄る点にしない", () => {
  const pts = [pt(0, 0, W), pt(1000, 0, W), pt(2000, 0, W), pt(3000, 0, D), pt(4000, 500, D), pt(5000, 0, W), pt(6000, 0, W)];
  const stays = [
    { from: 1, to: 1, minutes: 60 },
    { from: 2, to: 2, minutes: 30 },
  ];
  assert.deepEqual(stopsOf(routeUrl(pts, "walking", stays)), [at(pts[1]), at(pts[2]), at(pts[4])]);
  // 着いた点が降りた点(最後まで乗り物)なら、降りた点は寄る点にせず、乗った点を寄る点にする
  const toEnd = [pt(0, 0, W), pt(1000, 0, W), pt(2000, 0, D), pt(3000, 0, D)];
  assert.deepEqual(stopsOf(routeUrl(toEnd, "walking", [{ from: 1, to: 1, minutes: 60 }])), [at(toEnd[1]), at(toEnd[2])]);
});
