import fs from "node:fs";
import { readPbf } from "./pbf";
import { assembleRings, meanOf, radiusOfArea, ringAreaCentroid, type LatLon } from "./geom";
import { encodePlaces, kindOfTags, PLACE_KINDS, type PlaceKind, type PlaceRecord } from "../../lib/lifelog/placesData";

/**
 * 場所の置き場を作る(#822)。OpenStreetMap の地図のファイルから、駅・店・飲食などの位置と広さだけを抜き出す。
 * 名前・住所・番号は残さない。開発の機械で、地図を入れ替える時にだけ走らせる(手順は places/README.md)。
 *
 *   node --max-old-space-size=8192 node_modules/.bin/tsx scripts/places/build-places.ts <地図.osm.pbf> places/kanto.bin.gz "<元の名前と日付>"
 *
 * 地図のファイルは3回読む。1回目で札の付いた点・線・まとまりを拾い、2回目でまとまりの外の線を、3回目で線の点の位置を拾う
 */

const [input, output, source] = process.argv.slice(2);
if (!input || !output || !source) {
  console.error("使い方: build-places.ts <地図.osm.pbf> <置き場.bin.gz> <元の名前と日付>");
  process.exit(2);
}

const t0 = Date.now();
const log = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(0)}s ${s}`);

const records: PlaceRecord[] = [];
const ways = new Map<number, { kind: PlaceKind; refs: number[] }>();
const rels: { kind: PlaceKind; outers: number[] }[] = [];

// 1回目: 札の付いた点は、そのまま置く。線とまとまりは、形を組むために残す
readPbf(input, {
  node: (n) => {
    const kind = n.tags && kindOfTags(n.tags);
    if (kind) records.push({ lat: n.lat, lon: n.lon, kind, radiusM: 0 });
  },
  way: (w) => {
    const kind = kindOfTags(w.tags);
    if (kind) ways.set(w.id, { kind, refs: w.refs });
  },
  relation: (r) => {
    if (r.tags.type !== "multipolygon") return;
    const kind = kindOfTags(r.tags);
    if (!kind) return;
    rels.push({ kind, outers: r.members.filter((m) => m.type === "way" && (m.role === "outer" || m.role === "")).map((m) => m.ref) });
  },
});
log(`1回目: 点 ${records.length} / 線 ${ways.size} / まとまり ${rels.length}`);

// 2回目: まとまりの外の線(札の無い線が多い)の点の並び
const memberIds = new Set(rels.flatMap((r) => r.outers));
const memberRefs = new Map<number, number[]>();
readPbf(input, {
  way: (w) => {
    if (memberIds.has(w.id)) memberRefs.set(w.id, w.refs);
  },
});
log(`2回目: まとまりの線 ${memberRefs.size}/${memberIds.size}`);

// 3回目: 要る点の位置
const needed = new Set<number>();
for (const w of ways.values()) for (const r of w.refs) needed.add(r);
for (const refs of memberRefs.values()) for (const r of refs) needed.add(r);
const coords = new Map<number, LatLon>();
readPbf(input, {
  node: (n) => {
    if (needed.has(n.id)) coords.set(n.id, [n.lat, n.lon]);
  },
});
log(`3回目: 点の位置 ${coords.size}/${needed.size}`);

const at = (refs: number[]) => refs.map((r) => coords.get(r)).filter((c): c is LatLon => !!c);

for (const w of ways.values()) {
  const pts = at(w.refs);
  const closed = w.refs.length >= 4 && w.refs[0] === w.refs[w.refs.length - 1] && pts.length === w.refs.length;
  const a = closed ? ringAreaCentroid(pts) : null;
  if (a) records.push({ lat: a.lat, lon: a.lon, kind: w.kind, radiusM: radiusOfArea(a.area) });
  else {
    const m = meanOf(pts);
    if (m) records.push({ lat: m[0], lon: m[1], kind: w.kind, radiusM: 0 });
  }
}

for (const r of rels) {
  const lines = r.outers.map((id) => memberRefs.get(id) ?? ways.get(id)?.refs).filter((l): l is number[] => !!l);
  let area = 0;
  let sLat = 0;
  let sLon = 0;
  for (const ring of assembleRings(lines)) {
    const pts = at(ring);
    if (pts.length !== ring.length) continue;
    const a = ringAreaCentroid(pts);
    if (!a) continue;
    area += a.area;
    sLat += a.lat * a.area;
    sLon += a.lon * a.area;
  }
  if (area > 0) records.push({ lat: sLat / area, lon: sLon / area, kind: r.kind, radiusM: radiusOfArea(area) });
  else {
    const m = meanOf(at(lines.flat()));
    if (m) records.push({ lat: m[0], lon: m[1], kind: r.kind, radiusM: 0 });
  }
}

// 範囲の四角は、置いた物から取る(地図のファイルの点には、範囲の外の迷った点も入る)。アプリは約10kmの格子で範囲を見る
const bbox = { minLat: 90, minLon: 180, maxLat: -90, maxLon: -180 };
for (const r of records) {
  bbox.minLat = Math.min(bbox.minLat, r.lat);
  bbox.maxLat = Math.max(bbox.maxLat, r.lat);
  bbox.minLon = Math.min(bbox.minLon, r.lon);
  bbox.maxLon = Math.max(bbox.maxLon, r.lon);
}
const counts = Object.fromEntries(PLACE_KINDS.map((k) => [k, records.filter((r) => r.kind === k).length]));
const areas = records.filter((r) => r.radiusM > 0).length;
fs.writeFileSync(output, encodePlaces({ source, bbox, records }));
log(`置き場: ${records.length} 件(広がりのある物 ${areas})→ ${output}(${fs.statSync(output).size} バイト)`);
console.log(JSON.stringify({ bbox, counts }));
