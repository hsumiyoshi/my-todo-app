/**
 * 記録庫(#422)の位置の点を、地図の上で線に結ぶための計算。
 * OpenStreetMap の地図画像(256px の正方形)を並べ、その上に点を結ぶ線を重ねる。
 * 外の部品を入れず、ウェブメルカトルの式だけで、点がすべて収まる縮尺と、並べる画像を決める。
 * ずらす・拡大縮小できる大きな地図(#442)は、components/TrackMapLarge.tsx が Leaflet で描く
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

/** 位置ずれとみなす速さの下限(m/s)。時速108km。電車の速さは超えうるので、Overland が送る速さの3倍まで上げる */
const JUMP_SPEED = 30;
const seconds = (a: TrackPoint, b: TrackPoint) => Math.max(1, Math.abs(Date.parse(b.at) - Date.parse(a.at)) / 1000);
/** a から b へ動くのに要る速さ(m/s)。両方の誤差の分は動かなくてよいとみなす */
const needSpeed = (a: TrackPoint, b: TrackPoint) => Math.max(0, distanceM(a, b) - (a.accuracy ?? 0) - (b.accuracy ?? 0)) / seconds(a, b);
const tooFast = (a: TrackPoint, b: TrackPoint) => needSpeed(a, b) > Math.max(JUMP_SPEED, 3 * Math.max(a.speed ?? 0, b.speed ?? 0, 0));
/** 回り道とみなす長さの下限(m)。前の点から次の点へ、その点を通ると、まっすぐ行くより何m長くなるか */
const DETOUR_MIN_M = 500;
/**
 * その点を通ると、前の点から次の点へ大きな回り道になるか(#438)。
 * 道の途中にある点(電車で着いた駅など)は、時刻の間隔のせいで速く見えても、位置ずれにしない。
 * 回り道の長さが 500m と、前の点から次の点までの半分の、大きい方を超えた時だけ、回り道とみなす
 */
const detour = (prev: TrackPoint, p: TrackPoint, next: TrackPoint) => {
  const direct = distanceM(prev, next);
  return distanceM(prev, p) + distanceM(p, next) - direct > Math.max(DETOUR_MIN_M, direct / 2);
};
/** 位置ずれの点の、前の点からの間(秒・m)。画面に「30秒で2.2km」のように出す */
export interface TrackGap {
  seconds: number;
  meters: number;
}
const gap = (a: TrackPoint, b: TrackPoint): TrackGap => ({
  seconds: Math.round(Math.abs(Date.parse(b.at) - Date.parse(a.at)) / 1000),
  meters: Math.round(distanceM(a, b)),
});

/**
 * 位置ずれの点を見つける(#423)。iPhone は、記録を再開した直後などに、実際と離れた場所の点を1つだけ渡すことがある。
 * 時刻は計測した時刻(Overland の timestamp)で、受けた時刻ではない。
 * 前の点からその点へは速すぎて行けず、その点を飛ばせば次の点へふつうに行け、その点が大きな回り道になる時、その点を「位置ずれの点」とする。
 * 回り道を見るのは #438 から。電車で着いた駅の点が、速さが届かないため位置ずれと見られ、駅が線から消えた
 * どちらがずれたか決められない時(次の点も遠い・最後の点)は、線に残す。2点以上続けてずれた時も残す。
 * points は古い順。返すのは、位置ずれの点の番号(points の中の位置)と、前の点からの間
 */
export function findJumps(points: TrackPoint[]): Map<number, TrackGap> {
  const jumps = new Map<number, TrackGap>();
  if (points.length < 3) return jumps;
  let start = 0;
  // 最初の点だけが離れている時は、最初の点を位置ずれの点とする(間は次の点との間を出す)
  if (tooFast(points[0], points[1]) && !tooFast(points[1], points[2]) && tooFast(points[0], points[2])) {
    jumps.set(0, gap(points[0], points[1]));
    start = 1;
  }
  let prev = points[start];
  for (let i = start + 1; i < points.length; i++) {
    const p = points[i];
    const next = points[i + 1];
    if (next && tooFast(prev, p) && !tooFast(prev, next) && detour(prev, p, next)) {
      jumps.set(i, gap(prev, p));
      continue;
    }
    prev = p;
  }
  return jumps;
}

/** 点の無い間とみなす、点の間の時間(ミリ秒)と、誤差の分を除いて動いた距離(m)の下限(#470) */
const GAP_MIN_MS = 3 * 60_000;
const GAP_MIN_M = 200;

/**
 * 点の無い間を見つける(#470)。iPhone は、止まって10分ほどで記録を休ませ、動き出してもすぐには戻さないことがある。
 * 戻るまでに動いた分は点が無く、線は前の点からまっすぐ結ぶだけになる。地下鉄など、位置が取れない所も同じ。
 * 前の点から3分以上空き、両方の誤差の分を除いても 200m 以上離れた点を、点の無い間の後の点とする。
 * 止まっていた間は、何時間空いても前後の点が近いので、点の無い間にしない。
 * points は古い順(位置ずれの点は除いておく)。返すのは、点の無い間の後の点の番号と、前の点からの間
 */
export function findGaps(points: TrackPoint[]): Map<number, TrackGap> {
  const gaps = new Map<number, TrackGap>();
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const moved = distanceM(a, b) - (a.accuracy ?? 0) - (b.accuracy ?? 0);
    if (Date.parse(b.at) - Date.parse(a.at) >= GAP_MIN_MS && moved >= GAP_MIN_M) gaps.set(i, gap(a, b));
  }
  return gaps;
}

/**
 * 線に入れた点の番号を、位置ずれの点も含めた、もとの点の番号に直す(#470)。
 * findGaps は位置ずれの点を除いた点で数えるので、明細(もとの点の並び)に印を付ける前に直す。count はもとの点の数
 */
export function toOriginal<T>(marks: Map<number, T>, count: number, skipped: { has(i: number): boolean }): Map<number, T> {
  const at = Array.from({ length: count }, (_, i) => i).filter((i) => !skipped.has(i));
  return new Map([...marks].map(([k, v]) => [at[k], v]));
}

/**
 * 線を、実線で結ぶ区間と、点線で結ぶ点の無い間に分ける(#470)。gaps は点の無い間の後の点の番号。
 * solid は続けて結ぶ点の番号の範囲 [最初, 最後](2点以上の物だけ)、dashed は点線で結ぶ2点の番号
 */
export function splitLine(count: number, gaps: { has(i: number): boolean }): { solid: [number, number][]; dashed: [number, number][] } {
  const solid: [number, number][] = [];
  const dashed: [number, number][] = [];
  let from = 0;
  for (let i = 1; i <= count; i++) {
    if (i < count && !gaps.has(i)) continue;
    if (i - 1 > from) solid.push([from, i - 1]);
    if (i < count) dashed.push([i - 1, i]);
    from = i;
  }
  return { solid, dashed };
}

/** 主な動き。止まっているは数えない。印の付いた点の過半数で、2点以上ある時だけ返す(#425: 自転車の帰り道の1点だけが「乗り物」と出て、道順が車になった) */
export function mainMotion(motions: (string[] | undefined)[]): string | undefined {
  const counts = new Map<string, number>();
  let tagged = 0;
  for (const m of motions) {
    const moving = (m ?? []).filter((x) => x !== "stationary");
    if (moving.length === 0) continue;
    tagged++;
    for (const x of new Set(moving)) counts.set(x, (counts.get(x) ?? 0) + 1);
  }
  const [top, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  return top && n !== undefined && n >= 2 && n * 2 > tagged ? top : undefined;
}

/** 長くいた所とみなす範囲(m)と、いた長さの下限(ミリ秒) */
export const STAY_RADIUS_M = 150;
export const STAY_MIN_MS = 15 * 60_000;
/** 範囲に足す誤差の上限(m)。誤差の大きい点(±数百m)で、離れた所まで1か所にまとめない */
const STAY_ACCURACY_CAP_M = 200;

/** 長くいた所。from・to は points の中の位置(古い順)で、from の点に印を付ける */
export interface Stay {
  from: number;
  to: number;
  minutes: number;
}

/**
 * 長くいた所を見つける(#429)。1日を外出ごとに分けず、長くいた所に印を付けて見せる(#425 の区切りはやめた)。
 * 最初の点から 150m(両方の誤差の分は広げる)の内に続く点を1か所とし、最初と最後の点が15分以上離れていれば、長くいた所とする。
 * 止まっている間は iPhone が記録を休ませ、点が来ない。点の間が何時間空いても、前後の点が近ければ、いた所として数える。
 * points は古い順(位置ずれの点は除いておく)
 */
export function findStays(points: TrackPoint[]): Stay[] {
  const stays: Stay[] = [];
  const slack = (p: TrackPoint) => Math.min(p.accuracy ?? 0, STAY_ACCURACY_CAP_M);
  const near = (a: TrackPoint, b: TrackPoint) => distanceM(a, b) - slack(a) - slack(b) <= STAY_RADIUS_M;
  let i = 0;
  while (i < points.length) {
    let j = i;
    while (j + 1 < points.length && near(points[i], points[j + 1])) j++;
    const ms = Date.parse(points[j].at) - Date.parse(points[i].at);
    if (j > i && ms >= STAY_MIN_MS) {
      stays.push({ from: i, to: j, minutes: Math.round(ms / 60_000) });
      i = j + 1;
    } else i++;
  }
  return stays;
}

/** 平面に直した位置(m)。数十 km の範囲なら、経度を緯度の余弦で縮めるだけで足りる */
const flat = (p: { lat: number; lon: number }, lat0: number): [number, number] => [p.lon * Math.cos((lat0 * Math.PI) / 180) * 111_320, p.lat * 110_574];

/** 点 p から線分 ab までの距離(m) */
function toSegment(p: [number, number], a: [number, number], b: [number, number]): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** 形を決める点とみなす、線からの最小の離れ(m) */
const STOP_MIN_M = 30;

/**
 * 途中に寄る点を max 個まで選ぶ(#425)。線の形を一番変える点(結んだ線から一番離れた点)から順に選ぶ。
 * 行って戻る外出なら、折り返しの点(行き先)を必ず選ぶ。以前は点の並びから等間隔に選び、行き先を飛ばした。
 * 形を変える点が足りない時(まっすぐな道)は、残りを等間隔で足す。points は古い順、返すのは位置(古い順)
 */
export function pickStops(points: { lat: number; lon: number }[], max: number): number[] {
  const inner = points.length - 2;
  if (inner <= max) return Array.from({ length: Math.max(0, inner) }, (_, i) => i + 1);
  const lat0 = points[0].lat;
  const xy = points.map((p) => flat(p, lat0));
  const picked: number[] = [];
  const spans: [number, number][] = [[0, points.length - 1]];
  while (picked.length < max) {
    let best = { d: STOP_MIN_M, i: -1, s: -1 };
    spans.forEach(([a, b], s) => {
      for (let i = a + 1; i < b; i++) {
        const d = toSegment(xy[i], xy[a], xy[b]);
        if (d > best.d) best = { d, i, s };
      }
    });
    if (best.i < 0) break;
    const [a, b] = spans[best.s];
    spans.splice(best.s, 1, [a, best.i], [best.i, b]);
    picked.push(best.i);
  }
  // 足りない分は、選んでいない途中の点から等間隔に足す
  const rest = Array.from({ length: inner }, (_, i) => i + 1).filter((i) => !picked.includes(i));
  const need = max - picked.length;
  for (let k = 1; k <= need; k++) picked.push(rest[Math.round((k * (rest.length + 1)) / (need + 1)) - 1]);
  return [...new Set(picked)].sort((x, y) => x - y);
}

/** 乗り物の区間を切る動き。止まっている(駅での停車)と、動きの無い点では切らない */
const OFF_BOARD = ["walking", "running", "cycling"];

/**
 * 乗り物(Overland の driving)の区間の、最初と最後の点(#442)。電車に乗った・降りた駅の辺りになる。
 * 乗り物の点が2つ以上ある区間だけを返す(1点だけの「乗り物」は、自転車などの読み違いのことがある。#425)。
 * points は古い順。返すのは points の中の位置
 */
export function rideEnds(points: { motion?: string[] }[]): { board: number; alight: number }[] {
  const rides: { board: number; alight: number }[] = [];
  let board = -1;
  let alight = -1;
  let count = 0;
  const close = () => {
    if (count >= 2) rides.push({ board, alight });
    board = alight = -1;
    count = 0;
  };
  points.forEach((p, i) => {
    const m = p.motion ?? [];
    if (m.includes("driving")) {
      if (board < 0) board = i;
      alight = i;
      count++;
    } else if (m.some((x) => OFF_BOARD.includes(x))) close();
  });
  close();
  return rides;
}

/** Google マップの道順の移動手段。Overland の動きから選ぶ */
const TRAVEL_MODES: Record<string, string> = { cycling: "bicycling", walking: "walking", running: "walking", driving: "driving" };

/**
 * 点を通る道順を Google マップで開く URL(#423)。Google マップは道に沿って引き直すので、記録の線そのものではない。
 * 途中に寄れる点は、スマホのブラウザでは3つまでなので、長くいた所(stays。長い順)を先に選び(#429)、
 * 次に乗り物を降りた点・乗った点(#442: 電車で降りた四ツ谷駅を、道順が通らなかった)、
 * 足りない分を線の形を一番変える点(pickStops)で埋める。出発・着きと同じ所の点は寄る点にしない。
 * points は古い順。2点未満なら null
 */
export function routeUrl(points: { lat: number; lon: number; motion?: string[] }[], motion?: string, stays: Stay[] = []): string | null {
  if (points.length < 2) return null;
  const at = (p: { lat: number; lon: number }) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  const last = points.length - 1;
  const chosen = [...stays]
    .filter((s) => s.from > 0 && s.to < last)
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 3)
    .map((s) => s.from);
  const rides = rideEnds(points);
  const ends = [...rides.map((r) => r.alight), ...rides.map((r) => r.board)].filter((i) => i > 0 && i < last);
  for (const i of ends) if (chosen.length < 3 && !chosen.includes(i)) chosen.push(i);
  for (const i of pickStops(points, 3)) if (chosen.length < 3 && !chosen.includes(i)) chosen.push(i);
  const stops = chosen.sort((a, b) => a - b).map((i) => points[i]);
  const q = new URLSearchParams({ api: "1", origin: at(points[0]), destination: at(points[points.length - 1]) });
  if (stops.length > 0) q.set("waypoints", stops.map(at).join("|"));
  const mode = motion ? TRAVEL_MODES[motion] : undefined;
  if (mode) q.set("travelmode", mode);
  return `https://www.google.com/maps/dir/?${q}`;
}
