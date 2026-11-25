import fs from "node:fs";
import { inflateSync } from "node:zlib";

/**
 * OpenStreetMap の地図のファイル(.osm.pbf)を読む、小さな読み手(#822)。外の部品を使わない(node の zlib だけ)。
 * 形は https://wiki.openstreetmap.org/wiki/PBF_Format の通り。点(DenseNodes)・線(Way)・まとまり(Relation)と札を読む。
 * 開発の機械で、場所の置き場を作る時にだけ使う。アプリの中では使わない
 */

/** protobuf の読み手。数は Number で持つ(OpenStreetMap の番号と位置は 2^53 に収まる) */
export class Pb {
  pos: number;
  constructor(
    public buf: Uint8Array,
    start = 0,
    public end = buf.length,
  ) {
    this.pos = start;
  }
  more() {
    return this.pos < this.end;
  }
  varint(): number {
    let result = 0;
    let mul = 1;
    for (;;) {
      const b = this.buf[this.pos++];
      result += (b & 0x7f) * mul;
      if (b < 0x80) return result;
      mul *= 128;
    }
  }
  /** zigzag で縮めた符号付きの数 */
  svarint(): number {
    const n = this.varint();
    return n % 2 === 1 ? -(n + 1) / 2 : n / 2;
  }
  bytes(): Uint8Array {
    const len = this.varint();
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }
  /** 札の番号と形(wire type) */
  key(): [number, number] {
    const k = this.varint();
    return [Math.floor(k / 8), k % 8];
  }
  skip(wire: number) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) {
      // 長さを先に読む(this.pos += this.varint() は、読む前の位置に足してしまう)
      const len = this.varint();
      this.pos += len;
    }
    else if (wire === 5) this.pos += 4;
    else throw new Error(`読めない形 ${wire}`);
  }
}

/** 詰めた(packed)数の並び */
export function packed(bytes: Uint8Array, signed: boolean): number[] {
  const p = new Pb(bytes);
  const out: number[] = [];
  while (p.more()) out.push(signed ? p.svarint() : p.varint());
  return out;
}

/** 差分で縮めた並びを、元の値に戻す */
export function undelta(values: number[]): number[] {
  let acc = 0;
  return values.map((v) => (acc += v));
}

export interface NodeItem {
  id: number;
  lat: number;
  lon: number;
  tags: Record<string, string> | null;
}
export interface WayItem {
  id: number;
  refs: number[];
  tags: Record<string, string>;
}
export interface RelationItem {
  id: number;
  tags: Record<string, string>;
  members: { type: "node" | "way" | "relation"; ref: number; role: string }[];
}
export interface BlockHandlers {
  node?: (n: NodeItem) => void;
  way?: (w: WayItem) => void;
  relation?: (r: RelationItem) => void;
}

const utf8 = new TextDecoder();

/** 1つの PrimitiveBlock を読み、点・線・まとまりを渡す */
export function readBlock(data: Uint8Array, h: BlockHandlers): void {
  const p = new Pb(data);
  let strings: string[] = [];
  const groups: Uint8Array[] = [];
  let gran = 100;
  let latOff = 0;
  let lonOff = 0;
  while (p.more()) {
    const [f, w] = p.key();
    if (f === 1 && w === 2) {
      const st = new Pb(p.bytes());
      strings = [];
      while (st.more()) {
        const [sf, sw] = st.key();
        if (sf === 1 && sw === 2) strings.push(utf8.decode(st.bytes()));
        else st.skip(sw);
      }
    } else if (f === 2 && w === 2) groups.push(p.bytes());
    else if (f === 17 && w === 0) gran = p.varint();
    else if (f === 19 && w === 0) latOff = p.varint();
    else if (f === 20 && w === 0) lonOff = p.varint();
    else p.skip(w);
  }
  const coord = (raw: number, off: number) => (off + gran * raw) / 1e9;
  const tagsOf = (keys: number[], vals: number[]) => {
    const t: Record<string, string> = {};
    keys.forEach((k, i) => (t[strings[k]] = strings[vals[i]]));
    return t;
  };
  for (const g of groups) {
    const gp = new Pb(g);
    while (gp.more()) {
      const [f, w] = gp.key();
      if (f === 2 && w === 2) {
        const bytes = gp.bytes();
        if (!h.node) continue;
        const dp = new Pb(bytes);
        let ids: number[] = [];
        let lats: number[] = [];
        let lons: number[] = [];
        let kv: number[] = [];
        while (dp.more()) {
          const [df, dw] = dp.key();
          if (df === 1 && dw === 2) ids = undelta(packed(dp.bytes(), true));
          else if (df === 8 && dw === 2) lats = undelta(packed(dp.bytes(), true));
          else if (df === 9 && dw === 2) lons = undelta(packed(dp.bytes(), true));
          else if (df === 10 && dw === 2) kv = packed(dp.bytes(), false);
          else dp.skip(dw);
        }
        let k = 0;
        for (let i = 0; i < ids.length; i++) {
          let tags: Record<string, string> | null = null;
          if (kv.length) {
            while (k < kv.length && kv[k] !== 0) {
              (tags ??= {})[strings[kv[k]]] = strings[kv[k + 1]];
              k += 2;
            }
            k++;
          }
          h.node({ id: ids[i], lat: coord(lats[i], latOff), lon: coord(lons[i], lonOff), tags });
        }
      } else if (f === 3 && w === 2) {
        const bytes = gp.bytes();
        if (!h.way) continue;
        const wp = new Pb(bytes);
        let id = 0;
        let keys: number[] = [];
        let vals: number[] = [];
        let refs: number[] = [];
        while (wp.more()) {
          const [wf, ww] = wp.key();
          if (wf === 1 && ww === 0) id = wp.varint();
          else if (wf === 2 && ww === 2) keys = packed(wp.bytes(), false);
          else if (wf === 3 && ww === 2) vals = packed(wp.bytes(), false);
          else if (wf === 8 && ww === 2) refs = undelta(packed(wp.bytes(), true));
          else wp.skip(ww);
        }
        h.way({ id, refs, tags: tagsOf(keys, vals) });
      } else if (f === 4 && w === 2) {
        const bytes = gp.bytes();
        if (!h.relation) continue;
        const rp = new Pb(bytes);
        let id = 0;
        let keys: number[] = [];
        let vals: number[] = [];
        let roles: number[] = [];
        let mems: number[] = [];
        let types: number[] = [];
        while (rp.more()) {
          const [rf, rw] = rp.key();
          if (rf === 1 && rw === 0) id = rp.varint();
          else if (rf === 2 && rw === 2) keys = packed(rp.bytes(), false);
          else if (rf === 3 && rw === 2) vals = packed(rp.bytes(), false);
          else if (rf === 8 && rw === 2) roles = packed(rp.bytes(), false);
          else if (rf === 9 && rw === 2) mems = undelta(packed(rp.bytes(), true));
          else if (rf === 10 && rw === 2) types = packed(rp.bytes(), false);
          else rp.skip(rw);
        }
        const T = ["node", "way", "relation"] as const;
        h.relation({ id, tags: tagsOf(keys, vals), members: mems.map((ref, i) => ({ type: T[types[i]] ?? "node", ref, role: strings[roles[i]] ?? "" })) });
      } else gp.skip(w);
    }
  }
}

/** Blob を開く(生のまま・zlib)。ほかの縮め方は、この地図のファイルでは使われない */
export function openBlob(blob: Uint8Array): Uint8Array {
  const p = new Pb(blob);
  let raw: Uint8Array | null = null;
  let zlib: Uint8Array | null = null;
  while (p.more()) {
    const [f, w] = p.key();
    if (f === 1 && w === 2) raw = p.bytes();
    else if (f === 3 && w === 2) zlib = p.bytes();
    else p.skip(w);
  }
  if (raw) return raw;
  if (zlib) return inflateSync(zlib);
  throw new Error("開けない Blob(zlib でも生でもない)");
}

/** 地図のファイルを、頭から順に読む。block ごとに handlers を呼ぶ。OSMHeader は飛ばす */
export function readPbf(path: string, h: BlockHandlers, onBlock?: (i: number) => void): void {
  const fd = fs.openSync(path, "r");
  try {
    const lenBuf = Buffer.alloc(4);
    let pos = 0;
    let i = 0;
    for (;;) {
      if (fs.readSync(fd, lenBuf, 0, 4, pos) < 4) break;
      const hl = lenBuf.readUInt32BE(0);
      const head = Buffer.alloc(hl);
      fs.readSync(fd, head, 0, hl, pos + 4);
      const hp = new Pb(head);
      let type = "";
      let size = 0;
      while (hp.more()) {
        const [f, w] = hp.key();
        if (f === 1 && w === 2) type = utf8.decode(hp.bytes());
        else if (f === 3 && w === 0) size = hp.varint();
        else hp.skip(w);
      }
      const blob = Buffer.alloc(size);
      fs.readSync(fd, blob, 0, size, pos + 4 + hl);
      pos += 4 + hl + size;
      if (type === "OSMData") readBlock(openBlob(blob), h);
      onBlock?.(i++);
    }
  } finally {
    fs.closeSync(fd);
  }
}
