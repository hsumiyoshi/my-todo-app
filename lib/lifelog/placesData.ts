import { gunzipSync, gzipSync } from "node:zlib";

/**
 * 長くいた所の種類(#822)。OpenStreetMap の地図のデータから、駅・店・飲食などの位置だけを抜き出して、アプリの中に置く。
 * 人間は「外に送らない」を選んだ。座標を外の地図のサービスに送らず、サーバーの中で種類を当てる。
 * このファイルは、抜き出す決まり(地図の札 → 種類)と、置き場の形(縮めた並び)を持つ。作る道具は scripts/places/build-places.ts
 */

/** 種類の並び。置き場には、この並びの番号で残す(並びを変えたら、置き場を作り直す) */
export const PLACE_KINDS = ["駅", "飲食", "店", "公園", "病院", "学校", "運動", "寺社", "観光", "宿", "公共"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];
/** 当てはまる物が無い時。住宅地・道・名札を付けていない会社など */
export const OTHER_KIND = "その他";
/** 地図のデータの範囲の外(関東の外など) */
export const OUTSIDE_MAP = "地図の外";

const has = (v: string | undefined, list: string[]) => v !== undefined && list.includes(v);

/**
 * 地図の札から種類を決める。当てはまらなければ null。
 * 1つの物に札が重なる時は、PLACE_KINDS の並び(駅が先)で決める
 */
export function kindOfTags(tags: Record<string, string>): PlaceKind | null {
  const { amenity, shop, leisure, tourism, railway, building, healthcare, office } = tags;
  if (has(railway, ["station", "halt"]) || tags.public_transport === "station" || building === "train_station") return "駅";
  if (has(amenity, ["restaurant", "cafe", "fast_food", "bar", "pub", "food_court", "ice_cream", "biergarten"])) return "飲食";
  if ((shop !== undefined && !has(shop, ["no", "vacant"])) || amenity === "marketplace") return "店";
  if (has(leisure, ["park", "garden", "playground", "dog_park", "nature_reserve"])) return "公園";
  if (has(amenity, ["hospital", "clinic", "doctors", "dentist"]) || has(healthcare, ["hospital", "clinic", "doctor", "dentist"])) return "病院";
  if (has(amenity, ["school", "university", "college", "kindergarten"])) return "学校";
  if (has(leisure, ["sports_centre", "fitness_centre", "stadium", "swimming_pool", "golf_course", "ice_rink", "sports_hall", "pitch"])) return "運動";
  if (amenity === "place_of_worship") return "寺社";
  if (has(tourism, ["museum", "zoo", "aquarium", "theme_park", "attraction", "gallery"]) || leisure === "water_park") return "観光";
  if (has(tourism, ["hotel", "hostel", "guest_house", "motel"])) return "宿";
  if (has(amenity, ["townhall", "post_office", "library", "bank", "police", "fire_station", "community_centre", "courthouse"]) || office === "government") return "公共";
  return null;
}

/** 1つの物。点の物は radiusM が 0。広がりのある物(公園・駅の敷地・建物)は、同じ広さの円の半径 */
export interface PlaceRecord {
  lat: number;
  lon: number;
  kind: PlaceKind;
  radiusM: number;
}

export interface PlacesFile {
  /** 地図のデータの日付(取り出した元の時刻) */
  source: string;
  bbox: { minLat: number; minLon: number; maxLat: number; maxLon: number };
  records: PlaceRecord[];
}

const MAGIC = "PLC1";
const RECORD_BYTES = 12;
/** 半径の上限(m)。とても広い物(山・大きな公園)で、周りの町まで中に入れないため */
export const MAX_RADIUS_M = 2000;

/** 置き場の形に縮める。位置は小数6桁(約10cm)、半径は1m刻み */
export function encodePlaces(f: PlacesFile): Buffer {
  const source = Buffer.from(f.source, "utf8");
  const head = Buffer.alloc(4 + 4 + 2 + source.length + 32);
  head.write(MAGIC, 0, "ascii");
  head.writeUInt32LE(f.records.length, 4);
  head.writeUInt16LE(source.length, 8);
  source.copy(head, 10);
  let o = 10 + source.length;
  for (const v of [f.bbox.minLat, f.bbox.minLon, f.bbox.maxLat, f.bbox.maxLon]) {
    head.writeDoubleLE(v, o);
    o += 8;
  }
  const body = Buffer.alloc(f.records.length * RECORD_BYTES);
  f.records.forEach((r, i) => {
    const b = i * RECORD_BYTES;
    body.writeInt32LE(Math.round(r.lat * 1e6), b);
    body.writeInt32LE(Math.round(r.lon * 1e6), b + 4);
    body.writeUInt8(PLACE_KINDS.indexOf(r.kind), b + 8);
    body.writeUInt8(0, b + 9);
    body.writeUInt16LE(Math.min(MAX_RADIUS_M, Math.max(0, Math.round(r.radiusM))), b + 10);
  });
  return gzipSync(Buffer.concat([head, body]), { level: 9 });
}

/**
 * 数の並びで持つ形。アプリの中ではこちらを使う(1件ずつの物にすると、35万件で約45MB増え、本番の512MBの機械に重い)。
 * kind は PLACE_KINDS の番号
 */
export interface PackedPlaces {
  source: string;
  bbox: PlacesFile["bbox"];
  length: number;
  lat: Float64Array;
  lon: Float64Array;
  kind: Uint8Array;
  radius: Uint16Array;
}

/** 置き場から、数の並びで読む。形が違えば投げる(壊れた置き場で、黙って「その他」にしない) */
export function decodePacked(gz: Buffer): PackedPlaces {
  const buf = gunzipSync(gz);
  if (buf.toString("ascii", 0, 4) !== MAGIC) throw new Error("場所の置き場の形が違います");
  const n = buf.readUInt32LE(4);
  const sl = buf.readUInt16LE(8);
  const source = buf.toString("utf8", 10, 10 + sl);
  let o = 10 + sl;
  const [minLat, minLon, maxLat, maxLon] = [0, 1, 2, 3].map((i) => buf.readDoubleLE(o + i * 8));
  o += 32;
  if (buf.length !== o + n * RECORD_BYTES) throw new Error("場所の置き場の長さが合いません");
  const p: PackedPlaces = {
    source,
    bbox: { minLat, minLon, maxLat, maxLon },
    length: n,
    lat: new Float64Array(n),
    lon: new Float64Array(n),
    kind: new Uint8Array(n),
    radius: new Uint16Array(n),
  };
  for (let i = 0; i < n; i++) {
    const b = o + i * RECORD_BYTES;
    const k = buf.readUInt8(b + 8);
    if (k >= PLACE_KINDS.length) throw new Error("場所の置き場に、知らない種類があります");
    p.lat[i] = buf.readInt32LE(b) / 1e6;
    p.lon[i] = buf.readInt32LE(b + 4) / 1e6;
    p.kind[i] = k;
    p.radius[i] = buf.readUInt16LE(b + 10);
  }
  return p;
}

/** 1件ずつの物の並びにする(テストと、置き場を作る道具の確かめ用) */
export function unpack(p: PackedPlaces): PlacesFile {
  const records: PlaceRecord[] = [];
  for (let i = 0; i < p.length; i++) records.push({ lat: p.lat[i], lon: p.lon[i], kind: PLACE_KINDS[p.kind[i]], radiusM: p.radius[i] });
  return { source: p.source, bbox: p.bbox, records };
}

/** 1件ずつの物を、数の並びにする(テスト用) */
export function pack(f: PlacesFile): PackedPlaces {
  return decodePacked(encodePlaces(f));
}

export const decodePlaces = (gz: Buffer): PlacesFile => unpack(decodePacked(gz));
