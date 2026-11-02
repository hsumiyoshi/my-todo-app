/** #422・#423・#425・#429 記録庫: 位置の点を地図の上で線に結ぶ。縮尺・地図の画像・線の位置、位置ずれの点の見分け、道順の URL と寄る点、長くいた所を確かめる */
import { test } from "node:test";
import assert from "node:assert/strict";
import { distanceM, findJumps, findStays, fitTrack, mainMotion, pickStops, project, routeUrl } from "../lib/lifelog/trackMap";

const W = 320;
const H = 200;
const PAD = 24;

/** 並べた画像が枠を隙間なく覆っているか */
function covers(tiles: { left: number; top: number }[]) {
  const lefts = [...new Set(tiles.map((t) => t.left))].sort((a, b) => a - b);
  const tops = [...new Set(tiles.map((t) => t.top))].sort((a, b) => a - b);
  const noGap = (xs: number[]) => xs.every((x, i) => i === 0 || x - xs[i - 1] === 256);
  return lefts[0] <= 0 && tops[0] <= 0 && lefts[lefts.length - 1] + 256 >= W && tops[tops.length - 1] + 256 >= H && noGap(lefts) && noGap(tops) && tiles.length === lefts.length * tops.length;
}

test("project: puts the equator and the date line where Web Mercator does", () => {
  assert.deepEqual(project(0, 0, 0), [128, 128]);
  assert.deepEqual(project(0, 180, 1), [512, 256]);
  const [, north] = project(85.0511, 0, 0);
  assert.ok(Math.abs(north) < 0.01, `north edge ${north}`);
  // 極に近い緯度は端で止める(世界の外へ飛ばない)
  assert.ok(Math.abs(project(89.9, 0, 3)[1]) < 0.01);
  assert.ok(Math.abs(project(-89.9, 0, 3)[1] - 256 * 8) < 0.01);
});

test("fitTrack: fits several points with the margin, at the closest zoom, in the given order", () => {
  // 自転車で数 km 動いた程度の3点(作った値)
  const pts = [
    { lat: 35.66, lon: 139.7 },
    { lat: 35.665, lon: 139.71 },
    { lat: 35.672, lon: 139.718 },
  ];
  const v = fitTrack(pts, W, H, PAD);
  assert.equal(v.line.length, 3);
  for (const [x, y] of v.line) {
    assert.ok(x >= PAD - 1 && x <= W - PAD + 1, `x ${x}`);
    assert.ok(y >= PAD - 1 && y <= H - PAD + 1, `y ${y}`);
  }
  // 1つ寄ると収まらない(いちばん寄った縮尺を選ぶ)
  const xs = pts.map((p) => project(p.lat, p.lon, v.zoom + 1));
  const spanX = Math.max(...xs.map((p) => p[0])) - Math.min(...xs.map((p) => p[0]));
  const spanY = Math.max(...xs.map((p) => p[1])) - Math.min(...xs.map((p) => p[1]));
  assert.ok(spanX > W - 2 * PAD || spanY > H - 2 * PAD, `zoom ${v.zoom} could go closer`);
  // 渡した順に結ぶ: 最初の点は左下(南西)、最後の点は右上(北東)
  assert.ok(v.line[0][0] < v.line[2][0] && v.line[0][1] > v.line[2][1]);
  // 線の中心は枠の中心
  const cx = (Math.min(...v.line.map((p) => p[0])) + Math.max(...v.line.map((p) => p[0]))) / 2;
  const cy = (Math.min(...v.line.map((p) => p[1])) + Math.max(...v.line.map((p) => p[1]))) / 2;
  assert.ok(Math.abs(cx - W / 2) <= 1 && Math.abs(cy - H / 2) <= 1, `center ${cx},${cy}`);
  assert.ok(covers(v.tiles), JSON.stringify(v.tiles));
  for (const t of v.tiles) assert.match(t.url, new RegExp(`^https://tile\\.openstreetmap\\.org/${v.zoom}/\\d+/\\d+\\.png$`));
});

test("fitTrack: a single point (or the same place) sits in the middle at street zoom", () => {
  for (const pts of [[{ lat: 35.66, lon: 139.7 }], [{ lat: 35.66, lon: 139.7 }, { lat: 35.66, lon: 139.7 }]]) {
    const v = fitTrack(pts, W, H, PAD);
    assert.equal(v.zoom, 16);
    for (const [x, y] of v.line) assert.ok(Math.abs(x - W / 2) <= 1 && Math.abs(y - H / 2) <= 1, `${x},${y}`);
    assert.ok(covers(v.tiles));
  }
});

test("fitTrack: a long trip zooms out instead of cutting points off", () => {
  // 東京〜大阪くらい(作った値)
  const v = fitTrack([{ lat: 35.68, lon: 139.77 }, { lat: 34.7, lon: 135.5 }], W, H, PAD);
  assert.ok(v.zoom < 10, `zoom ${v.zoom}`);
  for (const [x, y] of v.line) assert.ok(x >= PAD - 1 && x <= W - PAD + 1 && y >= PAD - 1 && y <= H - PAD + 1);
});

test("fitTrack: tiles across the date line wrap around to the other side", () => {
  const v = fitTrack([{ lat: 0, lon: 179.9999 }], W, H, PAD);
  const n = 2 ** v.zoom;
  const xs = v.tiles.map((t) => Number(t.url.split("/")[4]));
  assert.ok(xs.every((x) => x >= 0 && x < n), xs.join(","));
  assert.ok(xs.includes(0) && xs.includes(n - 1), `both sides of the date line: ${xs.join(",")}`);
});

test("fitTrack: no points means no map", () => {
  assert.deepEqual(fitTrack([], W, H, PAD).tiles, []);
  assert.deepEqual(fitTrack([], W, H, PAD).line, []);
});

test("fitTrack: near the pole, no tile is asked for above the top of the world", () => {
  const v = fitTrack([{ lat: 89, lon: 0 }], W, H, PAD);
  const n = 2 ** v.zoom;
  const ys = v.tiles.map((t) => Number(t.url.split("/")[5].replace(".png", "")));
  assert.ok(ys.length > 0 && ys.every((y) => y >= 0 && y < n), ys.join(","));
});

// #423 位置ずれの点を線から外す・Google マップの道順を開く
const T0 = Date.parse("2026-11-01T01:00:00Z");
/** 作った点: 基準の場所から東へ dx m・北へ dy m、T0 から s 秒後 */
const pt = (dx: number, dy: number, s: number, extra: { accuracy?: number; speed?: number } = {}) => ({
  lat: 35.66 + dy / 111_320,
  lon: 139.7 + dx / (111_320 * Math.cos((35.66 * Math.PI) / 180)),
  at: new Date(T0 + s * 1000).toISOString(),
  ...extra,
});

test("distanceM: measures about 1 km for a 1 km step", () => {
  const d = distanceM(pt(0, 0, 0), pt(1000, 0, 0));
  assert.ok(Math.abs(d - 1000) < 5, `${d}`);
});

test("findJumps: a single point far away in the same minute is a jump, and the line goes around it", () => {
  // 自転車で東へ。2点目だけ 2km 西にずれた(同じ分の中)
  const pts = [pt(0, 0, 0, { accuracy: 40, speed: 5 }), pt(-2200, 0, 30, { accuracy: 29 }), pt(300, 0, 420, { accuracy: 40 })];
  const j = findJumps(pts);
  assert.deepEqual([...j.keys()], [1]);
  // 画面には「前の点から30秒で2.2km」と出す
  assert.deepEqual({ seconds: j.get(1)?.seconds, km: Math.round((j.get(1)?.meters ?? 0) / 100) / 10 }, { seconds: 30, km: 2.2 });
  // 位置ずれの点の次は、ずれる前の点と比べる(ずれた点と比べると、ふつうの点までずれに見える)
  const back = findJumps([pt(0, 0, 0, { accuracy: 40 }), pt(-2200, 0, 30, { accuracy: 29 }), pt(300, 0, 60, { accuracy: 40 }), pt(-2200, 0, 90, { accuracy: 29 })]);
  assert.deepEqual([...back.keys()], [1]);
});

test("findJumps: an ordinary ride, a fast train and a lone far last point are left as they are", () => {
  const ride = [0, 1, 2, 3, 4].map((k) => pt(k * 300, 0, k * 60, { accuracy: 10, speed: 5 }));
  assert.equal(findJumps(ride).size, 0);
  // 時速120km の電車。速さが届いていなくても、続けて速いなら位置ずれにしない
  const train = [0, 1, 2, 3].map((k) => pt(k * 2000, 0, k * 60));
  assert.equal(findJumps(train).size, 0);
  // 最後の点だけ遠い: 次の点が無く、どちらがずれたか決められないので残す
  assert.equal(findJumps([pt(0, 0, 0), pt(100, 0, 60), pt(5000, 0, 70)]).size, 0);
  // 2点続けてずれた時も、決められないので残す
  assert.equal(findJumps([pt(0, 0, 0), pt(100, 0, 60), pt(-3000, 0, 80), pt(-3050, 0, 100), pt(300, 0, 460)]).size, 0);
});

test("findJumps: a far first point is the jump when the rest agree", () => {
  const j = findJumps([pt(-2500, 0, 0), pt(0, 0, 20), pt(150, 0, 60)]);
  assert.deepEqual([...j.keys()], [0]);
});

test("findJumps: the accuracy of both points is allowed for, and the reported speed raises the limit", () => {
  // 1秒で100m 動いたように見えても、誤差がそれぞれ60mなら動いていなくてよい
  assert.equal(findJumps([pt(0, 0, 0, { accuracy: 60 }), pt(100, 0, 1, { accuracy: 60 }), pt(0, 0, 60, { accuracy: 60 })]).size, 0);
  // 秒速40m の電車が速さを送っていれば、1分で2.4km 進み、次の駅で止まっても位置ずれにしない
  const train = [pt(0, 0, 0, { speed: 40 }), pt(2400, 0, 60, { speed: 40 }), pt(2600, 0, 300, { speed: 0 })];
  assert.equal(findJumps(train).size, 0);
  // 速さが届いていなくても、2点目は前後の点の道の途中にあるので残す(#438。前は位置ずれにして、着いた駅が線から消えた)
  assert.equal(findJumps(train.map(({ speed: _s, ...p }) => p)).size, 0);
});

test("findJumps: a point on the way between its neighbours is kept however fast it looks; only a big detour is a jump (#438)", () => {
  // 前の点と次の点の真ん中から、横へ y m ずれた点。前の点から5秒で着いたように見える(速すぎる)
  const side = (direct: number, y: number, s: number, last: number) => [pt(0, 0, 0), pt(direct / 2, y, s), pt(direct, 0, last)];
  // 前後が 600m の時は、回り道 500m までは残す(回り道は約450m と約600m)
  assert.equal(findJumps(side(600, 430, 5, 120)).size, 0);
  assert.deepEqual([...findJumps(side(600, 520, 5, 120)).keys()], [1]);
  // 前後が 2km の時は、その半分の 1km までは残す(回り道は約800m と約1200m)
  assert.equal(findJumps(side(2000, 980, 10, 300)).size, 0);
  assert.deepEqual([...findJumps(side(2000, 1250, 10, 300)).keys()], [1]);
  // 次の点を通り越して戻る点は、道の途中ではないので位置ずれにする
  assert.deepEqual([...findJumps([pt(0, 0, 0), pt(3000, 0, 20), pt(1000, 0, 300)]).keys()], [1]);
});

test("routeUrl: opens Google Maps directions from the first to the last point, with up to 3 stops", () => {
  assert.equal(routeUrl([pt(0, 0, 0)]), null);
  const two = new URL(routeUrl([pt(0, 0, 0), pt(500, 0, 60)], "cycling") ?? "");
  assert.equal(two.origin + two.pathname, "https://www.google.com/maps/dir/");
  assert.equal(two.searchParams.get("api"), "1");
  assert.equal(two.searchParams.get("travelmode"), "bicycling");
  assert.equal(two.searchParams.get("waypoints"), null);
  assert.match(two.searchParams.get("origin") ?? "", /^35\.66000,139\.70000$/);
  // 途中の点が5つなら、間を空けて3つ選ぶ(古い順のまま)
  const seven = [0, 1, 2, 3, 4, 5, 6].map((k) => pt(k * 100, 0, k * 60));
  const u = new URL(routeUrl(seven, "walking") ?? "");
  const stops = (u.searchParams.get("waypoints") ?? "").split("|");
  assert.equal(stops.length, 3);
  const lons = stops.map((s) => Number(s.split(",")[1]));
  assert.ok(lons[0] < lons[1] && lons[1] < lons[2], stops.join(" "));
  assert.equal(u.searchParams.get("travelmode"), "walking");
  // 動きが分からない時は、移動手段を Google マップに任せる
  assert.equal(new URL(routeUrl(seven) ?? "").searchParams.get("travelmode"), null);
  assert.equal(new URL(routeUrl(seven, "stationary") ?? "").searchParams.get("travelmode"), null);
});

// #425 道順が行き先を飛ばした・1日の外出が1本になった・自転車が車になった
test("pickStops: keeps the turnaround of an out-and-back trip, which even spacing skipped", () => {
  // 東へ行き、南へ折れて行き先(南端)で止まり、北へ戻る(作った値)。点は古い順
  const path = [
    pt(0, 0, 0), pt(300, 0, 60), pt(600, 0, 120), pt(900, 0, 180), pt(1200, 0, 240),
    pt(1200, -400, 300), pt(1200, -800, 360), pt(1200, -1200, 420),
    pt(1100, -800, 3600), pt(1000, -400, 3660), pt(900, 0, 3720), pt(800, 400, 3780),
  ];
  const far = 7;
  const picked = pickStops(path, 3);
  assert.ok(picked.includes(far), `stops ${picked.join(",")}`);
  assert.deepEqual(picked, [...picked].sort((a, b) => a - b));
  assert.equal(picked.length, 3);
  const u = new URL(routeUrl(path) ?? "");
  const at = (p: { lat: number; lon: number }) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  assert.ok((u.searchParams.get("waypoints") ?? "").split("|").includes(at(path[far])), u.href);
  assert.equal(u.searchParams.get("destination"), at(path[path.length - 1]));
  // 以前の等間隔の選び方(10点の途中から 3・5・8 番目)では、南端を飛ばしていた
  assert.ok(![3, 6, 8].includes(far));
});

test("pickStops: few points are all kept, and a straight road falls back to even spacing", () => {
  assert.deepEqual(pickStops([pt(0, 0, 0), pt(100, 0, 60), pt(200, 0, 120)], 3), [1]);
  assert.deepEqual(pickStops([pt(0, 0, 0), pt(100, 0, 60)], 3), []);
  const line = Array.from({ length: 11 }, (_, i) => pt(i * 100, 0, i * 60));
  assert.deepEqual(pickStops(line, 3), [3, 5, 8]);
  // 線から少しだけ(30m 以下)外れた点では、形を変える点とみなさない
  const wobble = line.map((p, i) => (i === 2 ? pt(200, 20, 120) : p));
  assert.deepEqual(pickStops(wobble, 3), [3, 5, 8]);
});

test("mainMotion: names the motion only when most tagged points agree", () => {
  assert.equal(mainMotion([["cycling"], ["walking"], ["driving"]]), undefined);
  assert.equal(mainMotion([["driving"]]), undefined);
  assert.equal(mainMotion([["cycling"], ["cycling"], ["driving"], undefined, []]), "cycling");
  assert.equal(mainMotion([["stationary"], ["stationary"], ["stationary"]]), undefined);
  assert.equal(mainMotion([["cycling", "stationary"], ["cycling"], ["stationary"]]), "cycling");
  assert.equal(mainMotion([["walking"], ["walking"], ["driving"], ["driving"]]), undefined);
});

// #429 1日を分けず、長くいた所に印を付ける。道順は長くいた所を先に通る
test("findStays: a place kept for 15 minutes or more is a stay, even when iOS sent no points in between", () => {
  // 東へ動き、行き先で4時間(点は着いた時と出た時の2つだけ)、また動く(作った値)
  const day = [pt(0, 0, 0), pt(500, 0, 120), pt(1000, 0, 240), pt(1040, 30, 300, { accuracy: 14 }), pt(1050, 20, 300 + 4 * 3600, { accuracy: 70 }), pt(1500, 0, 300 + 4 * 3600 + 300)];
  assert.deepEqual(findStays(day), [{ from: 2, to: 4, minutes: 241 }]);
  // 動いている間・15分に満たない立ち寄りは、長くいた所にしない
  assert.deepEqual(findStays([pt(0, 0, 0), pt(300, 0, 60), pt(600, 0, 120)]), []);
  assert.deepEqual(findStays([pt(0, 0, 0), pt(20, 0, 14 * 60), pt(800, 0, 15 * 60)]), []);
  assert.deepEqual(findStays([pt(0, 0, 0), pt(20, 0, 15 * 60)]), [{ from: 0, to: 1, minutes: 15 }]);
});

test("findStays: the accuracy widens the circle, but only up to 200m per point", () => {
  // 300m 離れて見えても、誤差が ±224m なら同じ所にいたとみなす
  assert.equal(findStays([pt(0, 0, 0, { accuracy: 20 }), pt(300, 0, 30 * 60, { accuracy: 224 })]).length, 1);
  // 誤差が ±2000m でも、広げるのは 200m まで(遠い所までまとめない)
  assert.equal(findStays([pt(0, 0, 0, { accuracy: 2000 }), pt(900, 0, 30 * 60, { accuracy: 2000 })]).length, 0);
  // 2か所に分かれていれば、2つの印にする
  const two = findStays([pt(0, 0, 0), pt(10, 0, 20 * 60), pt(3000, 0, 40 * 60), pt(3010, 0, 70 * 60), pt(6000, 0, 80 * 60)]);
  assert.deepEqual(two.map((s) => [s.from, s.to, s.minutes]), [[0, 1, 20], [2, 3, 30]]);
});

test("routeUrl: goes through the longest stays first, but not the ones at the start or the end", () => {
  const at = (p: { lat: number; lon: number }) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  // 家(出発) → 店A(20分) → 店B(4時間) → 店C(16分) → 店D(30分) → 家(着き)。点は古い順
  const pts = [
    pt(0, 0, 0), pt(0, 0, 40 * 60),
    pt(1000, 0, 50 * 60), pt(1010, 0, 70 * 60),
    pt(2000, 0, 80 * 60), pt(2010, 0, 80 * 60 + 4 * 3600),
    pt(3000, 0, 5 * 3600 + 30 * 60), pt(3010, 0, 5 * 3600 + 46 * 60),
    pt(4000, 0, 6 * 3600), pt(4010, 0, 6 * 3600 + 30 * 60),
    pt(10, 0, 7 * 3600), pt(0, 0, 8 * 3600),
  ];
  const stays = findStays(pts);
  assert.deepEqual(stays.map((s) => s.minutes), [40, 20, 240, 16, 30, 60]);
  const u = new URL(routeUrl(pts, "cycling", stays) ?? "");
  // 出発と着き(家)にいた分は寄る点にせず、長い順に3つ(B・D・A)を古い順に並べる
  assert.deepEqual((u.searchParams.get("waypoints") ?? "").split("|"), [at(pts[2]), at(pts[4]), at(pts[8])]);
  assert.equal(u.searchParams.get("origin"), at(pts[0]));
  assert.equal(u.searchParams.get("destination"), at(pts[11]));
  // 長くいた所が無ければ、線の形を一番変える点で選ぶ(#425 と同じ)
  const line = Array.from({ length: 11 }, (_, i) => pt(i * 100, 0, i * 60));
  assert.equal(new URL(routeUrl(line) ?? "").searchParams.get("waypoints"), [3, 5, 8].map((i) => at(line[i])).join("|"));
  // 長くいた所が1つなら、残りの2つを形の点で埋める
  const one = [pt(0, 0, 0), pt(500, 0, 60), pt(1000, 0, 120), pt(1010, 0, 120 + 30 * 60), pt(1500, 0, 2000), pt(2000, 0, 2100), pt(2500, 0, 2200)];
  const oneStops = (new URL(routeUrl(one, undefined, findStays(one)) ?? "").searchParams.get("waypoints") ?? "").split("|");
  assert.equal(oneStops.length, 3);
  assert.ok(oneStops.includes(at(one[2])), oneStops.join(" "));
});
