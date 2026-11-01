/**
 * 記録庫(#422)の位置の点を、地図の上で線に結ぶための計算。
 * OpenStreetMap の地図画像(256px の正方形)を並べ、その上に点を結ぶ線を重ねる。
 * 外の部品を入れず、ウェブメルカトルの式だけで、点がすべて収まる縮尺と、並べる画像を決める
 */

const TILE = 256;
const MAX_ZOOM = 17;
const MIN_ZOOM = 2;
/** 点が1つだけ(または同じ場所だけ)の時の縮尺。町の通りが読める */
const SINGLE_ZOOM = 16;
/** ウェブメルカトルで描ける緯度の端 */
const MAX_LAT = 85.0511;

export interface TrackTile {
  /** 地図画像の URL */
  url: string;
  /** 枠の左上からの位置(px) */
  left: number;
  top: number;
}

export interface TrackMapView {
  zoom: number;
  tiles: TrackTile[];
  /** 枠の左上からの各点の位置(px)。渡した順 */
  line: [number, number][];
}

/** 縮尺 zoom での、世界の左上からの位置(px) */
export function project(lat: number, lon: number, zoom: number): [number, number] {
  const size = TILE * 2 ** zoom;
  const phi = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  const x = ((lon + 180) / 360) * size;
  const y = ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * size;
  return [x, y];
}

/**
 * 点がすべて、幅 w・高さ h の枠に余白 pad を残して収まる縮尺を選び、中心を点の範囲の真ん中に置く。
 * 返す画像は枠に掛かる物だけ。経度は1周で折り返し、緯度の外は出さない
 */
export function fitTrack(points: { lat: number; lon: number }[], w: number, h: number, pad = 24): TrackMapView {
  if (points.length === 0) return { zoom: SINGLE_ZOOM, tiles: [], line: [] };
  const spanAt = (z: number) => {
    const xy = points.map((p) => project(p.lat, p.lon, z));
    const xs = xy.map((p) => p[0]);
    const ys = xy.map((p) => p[1]);
    return { xy, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  };
  let zoom = MIN_ZOOM;
  const flat = spanAt(MAX_ZOOM);
  if (flat.maxX - flat.minX < 1 && flat.maxY - flat.minY < 1) zoom = SINGLE_ZOOM;
  else {
    for (let z = MAX_ZOOM; z >= MIN_ZOOM; z--) {
      const s = spanAt(z);
      if (s.maxX - s.minX <= w - 2 * pad && s.maxY - s.minY <= h - 2 * pad) {
        zoom = z;
        break;
      }
    }
  }
  const s = spanAt(zoom);
  // 枠の左上を整数の px にそろえ、画像の継ぎ目に隙間を出さない
  const ox = Math.round((s.minX + s.maxX) / 2 - w / 2);
  const oy = Math.round((s.minY + s.maxY) / 2 - h / 2);
  const n = 2 ** zoom;
  const tiles: TrackTile[] = [];
  for (let ty = Math.floor(oy / TILE); ty <= Math.floor((oy + h - 1) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(ox / TILE); tx <= Math.floor((ox + w - 1) / TILE); tx++) {
      const x = ((tx % n) + n) % n;
      tiles.push({ url: `https://tile.openstreetmap.org/${zoom}/${x}/${ty}.png`, left: tx * TILE - ox, top: ty * TILE - oy });
    }
  }
  const line = s.xy.map(([x, y]) => [Math.round((x - ox) * 10) / 10, Math.round((y - oy) * 10) / 10] as [number, number]);
  return { zoom, tiles, line };
}

/** 線を引く1点。時刻(ISO)と、Overland が送る誤差(m)・速さ(m/s)を持つ */
export interface TrackPoint {
  lat: number;
  lon: number;
  at: string;
  accuracy?: number;
  speed?: number;
}

/** 2点の間の距離(m)。地球を球とみなす(数 km の線では十分な精度) */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 飛んだとみなす速さの下限(m/s)。時速108km。電車の速さは超えうるので、Overland が送る速さの3倍まで上げる */
const JUMP_SPEED = 30;
const seconds = (a: TrackPoint, b: TrackPoint) => Math.max(1, Math.abs(Date.parse(b.at) - Date.parse(a.at)) / 1000);
/** a から b へ動くのに要る速さ(m/s)。両方の誤差の分は動かなくてよいとみなす */
const needSpeed = (a: TrackPoint, b: TrackPoint) => Math.max(0, distanceM(a, b) - (a.accuracy ?? 0) - (b.accuracy ?? 0)) / seconds(a, b);
const tooFast = (a: TrackPoint, b: TrackPoint) => needSpeed(a, b) > Math.max(JUMP_SPEED, 3 * Math.max(a.speed ?? 0, b.speed ?? 0, 0));
/** 見せる時速(km)。誤差を引かない、ふつうの距離÷時間 */
const kmh = (a: TrackPoint, b: TrackPoint) => Math.round((distanceM(a, b) / seconds(a, b)) * 3.6);

/**
 * 1点だけ飛んだ点を見つける(#423)。iPhone は、記録を再開した直後などに、離れた場所の点を1つだけ渡すことがある。
 * 前の点からその点へは速すぎて行けず、その点を飛ばせば次の点へふつうに行ける時、その点を「飛んだ点」とする。
 * どちらが飛んだか決められない時(次の点も遠い・最後の点)は、線に残す。2点以上続けて飛んだ時も残す。
 * points は古い順。返すのは、飛んだ点の番号(points の中の位置)と、その点へ行くのに要った時速(km)
 */
export function findJumps(points: TrackPoint[]): Map<number, number> {
  const jumps = new Map<number, number>();
  if (points.length < 3) return jumps;
  let start = 0;
  // 最初の点だけが離れている時は、最初の点を飛んだ点とする
  if (tooFast(points[0], points[1]) && !tooFast(points[1], points[2]) && tooFast(points[0], points[2])) {
    jumps.set(0, kmh(points[0], points[1]));
    start = 1;
  }
  let prev = points[start];
  for (let i = start + 1; i < points.length; i++) {
    const p = points[i];
    const next = points[i + 1];
    if (next && tooFast(prev, p) && !tooFast(prev, next)) {
      jumps.set(i, kmh(prev, p));
      continue;
    }
    prev = p;
  }
  return jumps;
}

/** Google マップの道順の移動手段。Overland の動きから選ぶ */
const TRAVEL_MODES: Record<string, string> = { cycling: "bicycling", walking: "walking", running: "walking", driving: "driving" };

/**
 * 点を通る道順を Google マップで開く URL(#423)。Google マップは道に沿って引き直すので、記録の線そのものではない。
 * 途中に寄れる点は、スマホのブラウザでは3つまでなので、途中の点から3つを間を空けて選ぶ。
 * points は古い順。2点未満なら null
 */
export function routeUrl(points: { lat: number; lon: number }[], motion?: string): string | null {
  if (points.length < 2) return null;
  const at = (p: { lat: number; lon: number }) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  const mid = points.slice(1, -1);
  const stops = mid.length <= 3 ? mid : [1, 2, 3].map((k) => mid[Math.round((k * (mid.length + 1)) / 4) - 1]);
  const q = new URLSearchParams({ api: "1", origin: at(points[0]), destination: at(points[points.length - 1]) });
  if (stops.length > 0) q.set("waypoints", stops.map(at).join("|"));
  const mode = motion ? TRAVEL_MODES[motion] : undefined;
  if (mode) q.set("travelmode", mode);
  return `https://www.google.com/maps/dir/?${q}`;
}
