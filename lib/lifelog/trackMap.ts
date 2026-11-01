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
