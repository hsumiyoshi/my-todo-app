/** #422 記録庫: 位置の点を地図の上で線に結ぶ。点が収まる縮尺・並べる地図の画像・線の位置を確かめる */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fitTrack, project } from "../lib/lifelog/trackMap";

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
