/**
 * 場所の置き場を作る時の、形の計算(#822)。広がりのある物(公園・駅の敷地・建物)を、同じ広さの円(中心と半径)に直す。
 * 数十 km の範囲なので、経度を緯度の余弦で縮めた平面で計算する
 */

export type LatLon = [number, number];

const M_PER_DEG_LAT = 110_574;
const mPerDegLon = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

/** 閉じた輪の面積(m²。向きは問わない)と重心 */
export function ringAreaCentroid(ring: LatLon[]): { area: number; lat: number; lon: number } | null {
  if (ring.length < 4) return null;
  const [lat0, lon0] = ring[0];
  const kx = mPerDegLon(lat0);
  const pts = ring.map(([la, lo]) => [(lo - lon0) * kx, (la - lat0) * M_PER_DEG_LAT]);
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    const cross = x1 * y2 - x2 * y1;
    a += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  if (Math.abs(a) < 1e-6) return null;
  cx /= 3 * a;
  cy /= 3 * a;
  return { area: Math.abs(a / 2), lat: lat0 + cy / M_PER_DEG_LAT, lon: lon0 + cx / kx };
}

/** 面積を、同じ広さの円の半径(m)に直す */
export const radiusOfArea = (area: number) => Math.sqrt(area / Math.PI);

/**
 * 線のつながりから、閉じた輪を組む(まとまり(multipolygon)の外の線は、何本かに分かれている事がある)。
 * 端と端が同じ点の線をつなぐ。閉じなかった物は捨てる
 */
export function assembleRings(lines: number[][]): number[][] {
  const rings: number[][] = [];
  const open: number[][] = [];
  for (const l of lines) {
    if (l.length < 2) continue;
    if (l[0] === l[l.length - 1]) rings.push(l);
    else open.push([...l]);
  }
  while (open.length) {
    let cur = open.pop()!;
    let grew = true;
    while (cur[0] !== cur[cur.length - 1] && grew) {
      grew = false;
      for (let i = 0; i < open.length; i++) {
        const o = open[i];
        const last = cur[cur.length - 1];
        if (o[0] === last) cur = cur.concat(o.slice(1));
        else if (o[o.length - 1] === last) cur = cur.concat([...o].reverse().slice(1));
        else if (o[o.length - 1] === cur[0]) cur = o.concat(cur.slice(1));
        else if (o[0] === cur[0]) cur = [...o].reverse().concat(cur.slice(1));
        else continue;
        open.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (cur.length >= 4 && cur[0] === cur[cur.length - 1]) rings.push(cur);
  }
  return rings;
}

/** 点の並びの真ん中(閉じていない線や、輪を組めなかった時) */
export function meanOf(coords: LatLon[]): LatLon | null {
  if (!coords.length) return null;
  const s = coords.reduce((a, [la, lo]) => [a[0] + la, a[1] + lo], [0, 0]);
  return [s[0] / coords.length, s[1] / coords.length];
}
