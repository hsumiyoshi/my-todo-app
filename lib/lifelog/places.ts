import fs from "node:fs";
import path from "node:path";
import { decodePacked, OTHER_KIND, OUTSIDE_MAP, PLACE_KINDS, type PackedPlaces, type PlaceKind } from "./placesData";

/**
 * 長くいた所の種類を、サーバーの中で当てる(#822)。座標は外へ送らない(人間が「外に送らない」を選んだ)。
 * 地図のデータは places/kanto.bin.gz(OpenStreetMap から抜き出した、駅・店・飲食などの位置と広さだけ)。
 *
 * 当て方(上から順に、最初に当たった物):
 * 1. 広がりのある物(公園・駅の敷地・学校・建物など)の中にいれば、いちばん狭い物の種類。
 *    ただし駅の敷地の中なら、中の店より駅を先にする(東京駅の中が「店」になった。駅にいた日を数えるのがねらい)
 * 2. 点の物(店・飲食など)が NEAR_M の中にあれば、いちばん多い種類(同じ数なら近い方)
 * 3. 駅の点が STATION_M の中にあれば「駅」(大きな駅は、点が真ん中に1つだけの事が多い)
 * 4. どれでもなければ「その他」。地図のデータの範囲の外は「地図の外」
 *
 * 範囲は、物のある約10kmの格子で見る(地図のファイルには、東京の島々や、範囲の外の迷った点も入るので、四角の範囲では広すぎる)。
 * 35万件を1件ずつの物にすると約45MB増えるので、数の並び(PackedPlaces)のまま持つ
 */

export const NEAR_M = 40;
export const STATION_M = 200;
/** 格子の1つの大きさ(度)。約1km */
const CELL = 0.01;
/** 範囲を見る粗い格子(度)。約10km。周りの9つに物が1つも無ければ「地図の外」 */
const COVER = 0.1;
const coverKey = (lat: number, lon: number) => `${Math.floor(lat / COVER)}:${Math.floor(lon / COVER)}`;
const cellKey = (lat: number, lon: number) => `${Math.floor(lat / CELL)}:${Math.floor(lon / CELL)}`;
const STATION = PLACE_KINDS.indexOf("駅");

/** 2点の間の距離(m)。数 km の中なので、経度を緯度の余弦で縮めた平面で測る */
function dist(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dx = (lon2 - lon1) * 111_320 * Math.cos((lat1 * Math.PI) / 180);
  const dy = (lat2 - lat1) * 110_574;
  return Math.hypot(dx, dy);
}

export class PlaceIndex {
  private points = new Map<string, number[]>();
  private areas = new Map<string, number[]>();
  private cover = new Set<string>();
  constructor(readonly file: PackedPlaces) {
    const f = file;
    for (let i = 0; i < f.length; i++) {
      this.cover.add(coverKey(f.lat[i], f.lon[i]));
      if (f.radius[i] === 0) {
        const k = cellKey(f.lat[i], f.lon[i]);
        (this.points.get(k) ?? this.points.set(k, []).get(k)!).push(i);
        continue;
      }
      // 広がりのある物は、円が重なる格子の全部に入れる
      const r = { lat: f.lat[i], lon: f.lon[i] };
      const dLat = f.radius[i] / 110_574;
      const dLon = f.radius[i] / (111_320 * Math.cos((r.lat * Math.PI) / 180));
      for (let a = Math.floor((r.lat - dLat) / CELL); a <= Math.floor((r.lat + dLat) / CELL); a++) {
        for (let b = Math.floor((r.lon - dLon) / CELL); b <= Math.floor((r.lon + dLon) / CELL); b++) {
          const k = `${a}:${b}`;
          (this.areas.get(k) ?? this.areas.set(k, []).get(k)!).push(i);
        }
      }
    }
  }

  /** 地図の範囲の中か(周りの約30km四方に、物が1つでもあるか) */
  private covered(lat: number, lon: number): boolean {
    const a = Math.floor(lat / COVER);
    const b = Math.floor(lon / COVER);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (this.cover.has(`${a + i}:${b + j}`)) return true;
    return false;
  }

  /** 近くの点の物(周りの9つの格子) */
  private nearbyPoints(lat: number, lon: number): number[] {
    const a = Math.floor(lat / CELL);
    const b = Math.floor(lon / CELL);
    const out: number[] = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) out.push(...(this.points.get(`${a + i}:${b + j}`) ?? []));
    return out;
  }

  classify(lat: number, lon: number): PlaceKind | typeof OTHER_KIND | typeof OUTSIDE_MAP {
    const f = this.file;
    if (!this.covered(lat, lon)) return OUTSIDE_MAP;
    let inside: { kind: number; r: number } | null = null;
    let inStation = false;
    for (const i of this.areas.get(cellKey(lat, lon)) ?? []) {
      const r = { kind: f.kind[i], radiusM: f.radius[i] };
      if (dist(lat, lon, f.lat[i], f.lon[i]) > r.radiusM) continue;
      if (r.kind === STATION) inStation = true;
      if (!inside || r.radiusM < inside.r) inside = { kind: r.kind, r: r.radiusM };
    }
    if (inStation) return "駅";
    if (inside) return PLACE_KINDS[inside.kind];
    const near = new Map<number, { n: number; d: number }>();
    let station = false;
    for (const i of this.nearbyPoints(lat, lon)) {
      const r = { kind: f.kind[i] };
      const d = dist(lat, lon, f.lat[i], f.lon[i]);
      if (r.kind === STATION && d <= STATION_M) station = true;
      if (d > NEAR_M) continue;
      const cur = near.get(r.kind);
      near.set(r.kind, { n: (cur?.n ?? 0) + 1, d: Math.min(cur?.d ?? Infinity, d) });
    }
    const best = [...near.entries()].sort((x, y) => y[1].n - x[1].n || x[1].d - y[1].d)[0];
    if (best) return PLACE_KINDS[best[0]];
    return station ? "駅" : OTHER_KIND;
  }
}

/** 置き場の場所。テストと開発では、環境の変数 LIFELOG_PLACES_FILE で替える */
export const placesPath = () => process.env.LIFELOG_PLACES_FILE || path.join(process.cwd(), "places", "kanto.bin.gz");

let loaded: { path: string; index: PlaceIndex | null } | null = null;

/** 地図のデータを1回だけ読む。置き場が無い・壊れている時は null(種類を出さずに集計を続ける) */
export function placeIndex(): PlaceIndex | null {
  const p = placesPath();
  if (loaded?.path === p) return loaded.index;
  let index: PlaceIndex | null = null;
  try {
    index = new PlaceIndex(decodePacked(fs.readFileSync(p)));
  } catch {
    index = null;
  }
  loaded = { path: p, index };
  return index;
}
