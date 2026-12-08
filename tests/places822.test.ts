/**
 * #822: 長くいた所の種類(駅・店・飲食など)を、AI に「日ごとの、場所の種類ごとの分」で渡す。
 * 人間は「外に送らない」を選んだ。OpenStreetMap の地図から位置と広さだけを抜き出してアプリに置き、サーバーの中で当てる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { tempDir } from "./tmpdir";
import { decodePlaces, encodePlaces, kindOfTags, OTHER_KIND, OUTSIDE_MAP, pack, type PlaceRecord } from "../lib/lifelog/placesData";
import { NEAR_M, PlaceIndex, placeIndex } from "../lib/lifelog/places";
import { buildWeek, forAi, staySpans, type WeekInput } from "../lib/lifelog/week";
import { Pb, packed, readBlock, undelta } from "../scripts/places/pbf";
import { assembleRings, meanOf, radiusOfArea, ringAreaCentroid } from "../scripts/places/geom";

// 緯度35.6度あたりの、m を度に直す目安
const dLat = (m: number) => m / 110_574;
const dLon = (m: number) => m / (111_320 * Math.cos((35.6 * Math.PI) / 180));
const BASE = { lat: 35.6, lon: 139.6 };
const at = (northM: number, eastM: number) => ({ lat: BASE.lat + dLat(northM), lon: BASE.lon + dLon(eastM) });
const rec = (kind: PlaceRecord["kind"], northM: number, eastM: number, radiusM = 0): PlaceRecord => ({ ...at(northM, eastM), kind, radiusM });
const file = (records: PlaceRecord[]) => ({ source: "試しの地図", bbox: { minLat: 35.5, minLon: 139.5, maxLat: 35.7, maxLon: 139.7 }, records });
/** テストの地図で当てる道具(アプリと同じ、数の並びの形で持つ) */
const indexOf = (records: PlaceRecord[]) => new PlaceIndex(pack(file(records)));

// ---- 地図の札 → 種類 ----

test("地図の札から種類を決める。重なる時は駅が先。当てはまらなければ null", () => {
  assert.equal(kindOfTags({ railway: "station" }), "駅");
  assert.equal(kindOfTags({ public_transport: "station", shop: "convenience" }), "駅", "駅の中の店の札より、駅が先");
  assert.equal(kindOfTags({ building: "train_station" }), "駅");
  assert.equal(kindOfTags({ amenity: "cafe" }), "飲食");
  assert.equal(kindOfTags({ shop: "supermarket" }), "店");
  assert.equal(kindOfTags({ shop: "vacant" }), null, "空き店舗は店にしない");
  assert.equal(kindOfTags({ leisure: "park" }), "公園");
  assert.equal(kindOfTags({ amenity: "clinic" }), "病院");
  assert.equal(kindOfTags({ healthcare: "hospital" }), "病院");
  assert.equal(kindOfTags({ amenity: "university" }), "学校");
  assert.equal(kindOfTags({ leisure: "fitness_centre" }), "運動");
  assert.equal(kindOfTags({ amenity: "place_of_worship" }), "寺社");
  assert.equal(kindOfTags({ tourism: "museum" }), "観光");
  assert.equal(kindOfTags({ tourism: "hotel" }), "宿");
  assert.equal(kindOfTags({ amenity: "post_office" }), "公共");
  assert.equal(kindOfTags({ office: "government" }), "公共");
  assert.equal(kindOfTags({ highway: "elevator" }), null);
  assert.equal(kindOfTags({ building: "house", name: "だれかの家" }), null);
});

// ---- 置き場の形 ----

test("置き場は、位置・種類・半径だけを縮めて残し、同じ物に戻る。名前は入らない", () => {
  const f = file([rec("駅", 0, 0), rec("公園", 100, 50, 321.4)]);
  const back = decodePlaces(encodePlaces(f));
  assert.equal(back.source, "試しの地図");
  assert.deepEqual(back.bbox, f.bbox);
  assert.equal(back.records.length, 2);
  assert.equal(back.records[1].kind, "公園");
  assert.equal(back.records[1].radiusM, 321);
  assert.ok(Math.abs(back.records[1].lat - f.records[1].lat) < 1e-6);
  assert.equal(decodePlaces(encodePlaces(file([rec("公園", 0, 0, 99_999)]))).records[0].radiusM, 2000, "半径は2kmまで");
});

test("壊れた置き場は投げる(黙って「その他」にしない)", () => {
  assert.throws(() => decodePlaces(gzipSync(Buffer.from("XXXX"))), /形が違います/);
  const good = encodePlaces(file([rec("駅", 0, 0)]));
  const raw = (require("node:zlib") as typeof import("node:zlib")).gunzipSync(good);
  assert.throws(() => decodePlaces(gzipSync(raw.subarray(0, raw.length - 1))), /長さが合いません/);
  const bad = Buffer.from(raw);
  bad.writeUInt8(99, bad.length - 4);
  assert.throws(() => decodePlaces(gzipSync(bad)), /知らない種類/);
});

// ---- 種類を当てる ----

test("広がりのある物の中なら、いちばん狭い物の種類。公園の中の店の建物なら店", () => {
  const idx = indexOf(([rec("公園", 0, 0, 300), rec("店", 100, 0, 15), rec("飲食", 5, 5)]));
  assert.equal(idx.classify(at(100, 0).lat, at(100, 0).lon), "店");
  assert.equal(idx.classify(at(-200, 0).lat, at(-200, 0).lon), "公園");
  assert.equal(idx.classify(at(0, 0).lat, at(0, 0).lon), "公園", "公園の中では、近くの点の物より公園が先");
  const station = indexOf(([rec("駅", 0, 0, 300), rec("店", 50, 0, 20)]));
  assert.equal(station.classify(at(50, 0).lat, at(50, 0).lon), "駅", "駅の敷地の中なら、中の店より駅");
});

test("点の物は40m以内のいちばん多い種類。同じ数なら近い方", () => {
  const idx = indexOf(([rec("飲食", 10, 0), rec("飲食", -10, 0), rec("飲食", 0, 15), rec("店", 0, 5), rec("店", 0, 30), rec("病院", 0, -35)]));
  assert.equal(idx.classify(BASE.lat, BASE.lon), "飲食", "飲食3・店2・病院1。近い店(5m)より、多い飲食が先");
  const tie = indexOf(([rec("飲食", 20, 0), rec("店", 0, 8)]));
  assert.equal(tie.classify(BASE.lat, BASE.lon), "店", "1つずつなら近い方");
  const far = indexOf(([rec("飲食", NEAR_M + 5, 0)]));
  assert.equal(far.classify(BASE.lat, BASE.lon), OTHER_KIND, "40mより遠い点は数えない");
});

test("近くに何も無くても、200m以内に駅の点があれば駅。地図の範囲の外は「地図の外」", () => {
  assert.equal(indexOf(([rec("駅", 150, 0)])).classify(BASE.lat, BASE.lon), "駅");
  assert.equal(indexOf(([rec("駅", 250, 0)])).classify(BASE.lat, BASE.lon), OTHER_KIND);
  assert.equal(indexOf(([rec("駅", 0, 0)])).classify(36.5, 140.5), OUTSIDE_MAP, "約30km四方に物が無ければ範囲の外");
  assert.equal(indexOf(([rec("駅", 0, 0)])).classify(BASE.lat + 0.15, BASE.lon), OTHER_KIND, "隣の約10kmの格子に物があれば範囲の中");
  // 格子の境目をまたいでも見つける(格子は約1km)
  const edge = { lat: 35.60999, lon: 139.60999 };
  assert.equal(indexOf(([{ lat: 35.61001, lon: 139.61001, kind: "飲食", radiusM: 0 }])).classify(edge.lat, edge.lon), "飲食");
});

test("置き場は1回だけ読む。無い時と壊れた時は null(集計は種類なしで続ける)", () => {
  const dir = tempDir("places822-");
  const p = path.join(dir, "kanto.bin.gz");
  fs.writeFileSync(p, encodePlaces(file([rec("駅", 0, 0)])));
  process.env.LIFELOG_PLACES_FILE = p;
  try {
    const idx = placeIndex();
    assert.ok(idx);
    assert.equal(placeIndex(), idx, "同じ物を返す");
    process.env.LIFELOG_PLACES_FILE = path.join(dir, "none.bin.gz");
    assert.equal(placeIndex(), null);
    const broken = path.join(dir, "broken.bin.gz");
    fs.writeFileSync(broken, "壊れた");
    process.env.LIFELOG_PLACES_FILE = broken;
    assert.equal(placeIndex(), null);
  } finally {
    delete process.env.LIFELOG_PLACES_FILE;
  }
});

// ---- 週の集計 ----

const MIN = 60_000;
const START = Date.parse("2031-03-03T00:00:00+09:00"); // 月曜
const home = { name: "家", ...at(0, 0), radiusM: 150 };
const settings = { places: [home], sideJob: { hosts: [], apps: [] }, aiRead: true, weather: false, voiceShare: true };
/** from 分から to 分まで、5分ごとに同じ所にいる点 */
const stay = (fromMin: number, toMin: number, northM: number) => {
  const out = [];
  for (let m = fromMin; m <= toMin; m += 5) out.push({ t: START + m * MIN, ...at(northM, 0), accuracy: 10 });
  return out;
};
const week = (points: WeekInput["points"], stayKind?: WeekInput["stayKind"]) =>
  buildWeek({ weekStart: "2031-03-03", now: START + 7 * 86_400_000, settings, points, web: [], apps: [], health: {}, stayKind });

test("名札の外で15分以上いた所を、種類ごとの分にする。名札の中の滞在と、短い寄り道は数えない", () => {
  const points = [
    ...stay(0, 60, 0), // 家に1時間(名札の中)
    ...stay(120, 150, 2000), // 2km 北に30分
    ...stay(200, 210, 4000), // 4km 北に10分(短い)
    ...stay(300, 345, 6000), // 6km 北に45分
  ];
  const kinds: Record<number, string> = { 2000: "駅", 6000: "飲食" };
  const classify = (lat: number) => kinds[Math.round((lat - BASE.lat) * 110_574 / 1000) * 1000] ?? OTHER_KIND;
  const w = week(points, { classify, source: "試しの地図" });
  assert.deepEqual(w.days[0].stayKindMin, { 駅: 30, 飲食: 45 });
  assert.deepEqual(w.total.stayKindMin, { 飲食: 45, 駅: 30 });
  assert.deepEqual(Object.keys(w.total.stayKindMin), ["飲食", "駅"], "合計は長い順");
  assert.deepEqual(w.days[1].stayKindMin, {});
  assert.match(w.stayKindMethod!, /試しの地図.*OpenStreetMap contributors/);
  assert.match(w.stayKindMethod!, /座標は外へ送っていない/);
});

test("日をまたぐ滞在は、日ごとに分ける。種類を当てる地図が無ければ、種類の分を出さない", () => {
  const points = stay(23 * 60 + 30, 24 * 60 + 20, 3000);
  const w = week(points, { classify: () => "公園", source: "試しの地図" });
  assert.deepEqual([w.days[0].stayKindMin, w.days[1].stayKindMin], [{ 公園: 30 }, { 公園: 20 }]);
  const none = week(points);
  assert.equal(none.stayKindMethod, null);
  assert.deepEqual(none.days[0].stayKindMin, {});
  assert.deepEqual(none.total.stayKindMin, {});
});

test("滞在の区間は、真ん中が名札の外の物だけ。区間の端は最初と最後の点の時刻", () => {
  const spans = staySpans([...stay(0, 30, 0), ...stay(40, 70, 3000)], [home], () => "店");
  assert.deepEqual(spans, [[START + 40 * MIN, START + 70 * MIN, "店"]]);
});

test("AI に渡す形にも入る。緯度経度・名前は入らない", () => {
  const w = forAi(week(stay(120, 150, 2000), { classify: () => "駅", source: "試しの地図" }), true);
  assert.deepEqual(w.days[0].stayKindMin, { 駅: 30 });
  const text = JSON.stringify(w);
  assert.ok(!text.includes(String(BASE.lat).slice(0, 5)) && !text.includes("139.6"), "座標は入らない");
});

// ---- 地図のファイルの読み手(開発の機械で使う) ----

/** protobuf を書く小さな道具(読み手のテスト用) */
const vint = (n: number): number[] => {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
};
const zz = (n: number) => (n < 0 ? -n * 2 - 1 : n * 2);
const field = (f: number, bytes: number[]) => [...vint(f * 8 + 2), ...vint(bytes.length), ...bytes];
const fvar = (f: number, n: number) => [...vint(f * 8), ...vint(n)];
const pk = (ns: number[], signed = false) => ns.flatMap((n) => vint(signed ? zz(n) : n));
const delta = (ns: number[]) => ns.map((n, i) => n - (ns[i - 1] ?? 0));
const str = (s: string) => [...Buffer.from(s, "utf8")];

test("読み手: 数(符号付き・詰めた並び・差分)と、長さ付きの物を飛ばす", () => {
  const p = new Pb(Uint8Array.from([...vint(300), ...vint(zz(-5)), ...field(7, [1, 2, 3]), ...fvar(2, 9)]));
  assert.equal(p.varint(), 300);
  assert.equal(p.svarint(), -5);
  const [f, w] = p.key();
  assert.deepEqual([f, w], [7, 2]);
  p.skip(w);
  assert.deepEqual(p.key(), [2, 0], "長さ付きの物を飛ばした後、次の札を正しく読む(長さを読む前の位置に足していた)");
  assert.equal(p.varint(), 9);
  assert.deepEqual(packed(Uint8Array.from(pk([1, -2, 3], true)), true), [1, -2, 3]);
  assert.deepEqual(undelta([5, 1, -2]), [5, 6, 4]);
  assert.equal(new Pb(Uint8Array.from(vint(2 ** 40 + 7))).varint(), 2 ** 40 + 7, "大きな番号も読む");
});

test("読み手: 点(札つき・札なし)・線・まとまりを、札と位置つきで渡す", () => {
  const strings = ["", "amenity", "cafe", "name", "x", "leisure", "park", "type", "multipolygon", "outer"];
  const st = field(1, strings.flatMap((s) => field(1, str(s))));
  const ids = [10, 11];
  // 位置は 100ナノ度(granularity 100)の数。35.6度 = 356_000_000
  const lats = [356_000_000, 356_001_000];
  const lons = [1_396_000_000, 1_396_002_000];
  const dense = field(2, [
    ...field(1, pk(delta(ids), true)),
    ...field(8, pk(delta(lats), true)),
    ...field(9, pk(delta(lons), true)),
    ...field(10, pk([1, 2, 3, 4, 0, 0])),
  ]);
  const way = field(3, [...fvar(1, 20), ...field(2, pk([5])), ...field(3, pk([6])), ...field(8, pk(delta([10, 11, 10]), true))]);
  const rel = field(4, [
    ...fvar(1, 30),
    ...field(2, pk([7, 5])),
    ...field(3, pk([8, 6])),
    ...field(8, pk([9])),
    ...field(9, pk(delta([20]), true)),
    ...field(10, pk([1])),
  ]);
  const block = Uint8Array.from([...st, ...field(2, dense), ...field(2, way), ...field(2, rel), ...fvar(17, 100)]);
  const nodes: unknown[] = [];
  const ways: unknown[] = [];
  const rels: unknown[] = [];
  readBlock(block, { node: (n) => nodes.push(n), way: (w) => ways.push(w), relation: (r) => rels.push(r) });
  assert.deepEqual(nodes, [
    { id: 10, lat: 35.6, lon: 139.6, tags: { amenity: "cafe", name: "x" } },
    { id: 11, lat: 35.6001, lon: 139.6002, tags: null },
  ]);
  assert.deepEqual(ways, [{ id: 20, refs: [10, 11, 10], tags: { leisure: "park" } }]);
  assert.deepEqual(rels, [{ id: 30, tags: { type: "multipolygon", leisure: "park" }, members: [{ type: "way", ref: 20, role: "outer" }] }]);
});

// ---- 形の計算 ----

test("形: 四角の面積と重心、同じ広さの円の半径、分かれた線から輪を組む", () => {
  const sq = [at(0, 0), at(0, 100), at(100, 100), at(100, 0), at(0, 0)].map((p) => [p.lat, p.lon] as [number, number]);
  const a = ringAreaCentroid(sq)!;
  assert.ok(Math.abs(a.area - 10_000) < 50, String(a.area));
  assert.ok(Math.abs(a.lat - at(50, 50).lat) < 1e-6 && Math.abs(a.lon - at(50, 50).lon) < 1e-6);
  assert.equal(ringAreaCentroid(sq.slice(0, 3)), null, "点が足りない物は輪にしない");
  assert.ok(Math.abs(radiusOfArea(Math.PI * 100 * 100) - 100) < 1e-9);
  const [ring] = assembleRings([[1, 2, 3], [3, 4], [1, 4]]);
  assert.ok(ring && ring.length === 5 && ring[0] === ring[4], "向きの違う線もつなぎ、閉じた輪にする");
  assert.deepEqual([...new Set(ring)].sort(), [1, 2, 3, 4]);
  assert.deepEqual(assembleRings([[1, 2, 3], [7, 8]]), [], "閉じない物は捨てる");
  assert.deepEqual(assembleRings([[5, 6, 7, 5]]), [[5, 6, 7, 5]]);
  assert.deepEqual(meanOf([[1, 2], [3, 4]]), [2, 3]);
  assert.equal(meanOf([]), null);
});
