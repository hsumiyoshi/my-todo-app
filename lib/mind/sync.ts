/**
 * 地図のページとの突き合わせ(#1923)。受け渡しの形は、ページの側(#1905)と決めてある。変える時は、先にページの側と決める。
 *
 * ページは、持っている地図を毎回全部並べ、前に合わせた後に変わった枝だけを送る。my-todo は先に受け取り、
 * ページがまだ知らない枝を返す。送られて来なかった枝を、消したと読まない(消した枝は d:1 で送られて来る)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";
import { type Branch, clean, isId, MAX_BRANCHES, MAX_BYTES, MAX_MAPS, type Top } from "./model";
import { type Place, placesOf } from "./places";
import { headOf, listMaps, type MapHead, noteDevice, saveBranch, saveHead } from "./store";

/** 1回に返す枝の数と、大きさ(バイト) */
const SEND_BRANCHES = 200;
const SEND_BYTES = 300_000;

export interface SyncInput {
  v: number;
  /** ページを開いた端末 */
  dev?: string;
  /** 画面で開いている地図と、選んでいる枝の番号 */
  cur?: string | null;
  sel?: number | null;
  maps: Record<string, unknown>[];
  /** ページが名前を知りたいリンクの住所(#1932) */
  names?: string[];
}
type Sent = Record<string, Record<string, unknown>>;
type Back =
  | { id: string; reset: true }
  | { id: string; rev: number; top: Top; nodes: Record<string, Branch>; more: boolean; kept: string[]; full: boolean };
export interface SyncResult {
  v: 1;
  now: number;
  maps: Back[];
  /** 訊かれた住所ごとの、タスクかページの名前。訊かれた時だけ */
  names?: Record<string, Place>;
}
interface NodeRow {
  id: string;
  u: number;
  r: number;
  body: string;
}

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 地図の頭。形が違えば断る(受け取った事にすると、ページは送り直さない) */
function topOf(v: unknown): Top | null {
  if (v === undefined || v === null) return null;
  if (!isObject(v) || !isId(v.root)) throw new ValidationError("top の形が違います。name と root が要ります");
  return { ...v, name: clean(v.name), root: v.root, made: Number(v.made) || 0, gone: v.gone ? 1 : 0 };
}

/** ページが送って来た枝を、1本ずつ受け取る。受け取った id・受け取らなかった id(kept)・入り切らない枝が有ったか(full)を返す */
function receive(m: MapHead, nodes: Sent, known: number): { took: Set<string>; kept: string[]; full: boolean } {
  const db = getDb();
  const took = new Set<string>();
  const kept: string[] = [];
  let full = false;
  let room = MAX_BRANCHES - db.get<{ n: number }>(sql`SELECT count(*) AS n FROM mind_nodes WHERE map_id = ${m.id}`)!.n;
  for (const [id, b] of Object.entries(nodes)) {
    if (!isId(id) || !isObject(b) || !Number.isFinite(b.u)) {
      kept.push(id);
      continue;
    }
    const was = db.get<NodeRow>(sql`SELECT id, u, r, body FROM mind_nodes WHERE map_id = ${m.id} AND id = ${id}`);
    const u = b.u as number;
    if (was?.u === u) continue;
    // ページがまだ知らない直しが有る枝と、こちらが新しい枝は、上書きしない。ページが欄ごとに合わせて、送り直す
    if (was && (was.r > known || was.u > u)) {
      kept.push(id);
      continue;
    }
    if (!was && room-- <= 0) {
      full = true;
      kept.push(id);
      continue;
    }
    // r は my-todo だけの欄。字は、届いたまま持つ(ページと同じ u で中身が違うと、食い違いに誰も気付けない)
    const { r: _r, ...body } = b;
    saveBranch(m.id, id, { ...body, n: Number(b.n) || 0, t: String(b.t ?? ""), p: isId(b.p) ? b.p : null, o: Number(b.o) || 0, u }, ++m.rev);
    took.add(id);
  }
  return { took, kept, full };
}

/** 1回に返せる残り */
interface Room {
  branches: number;
  bytes: number;
}

/** ページがまだ知らない枝と、受け取らなかった枝を、変わった順に返す。入り切らない分は、次の回に続きを返す(more) */
function give(m: MapHead, known: number, got: { took: Set<string>; kept: string[]; full: boolean }, room: Room): Back {
  const db = getDb();
  const held = new Set(got.kept);
  // 今回受け取った枝は、いちばん後ろに並ぶ。読む数を限っても、返す枝は落ちない
  const fresh = db.all<NodeRow>(sql`SELECT id, u, r, body FROM mind_nodes WHERE map_id = ${m.id} AND r > ${known} ORDER BY r LIMIT ${room.branches + 1}`);
  const older = got.kept.flatMap((id) => db.all<NodeRow>(sql`SELECT id, u, r, body FROM mind_nodes WHERE map_id = ${m.id} AND id = ${id} AND r <= ${known}`));
  const rows = [...older.sort((a, b) => a.r - b.r), ...fresh.filter((r) => !got.took.has(r.id))];
  const nodes: Record<string, Branch> = {};
  let last = known;
  let more = false;
  for (const r of rows) {
    const size = bytes(r.body) + r.id.length + 4;
    // 1本で上限を超える枝でも、止まらずに進む
    if (room.branches < 1 || (size > room.bytes && room.bytes < SEND_BYTES)) {
      more = true;
      break;
    }
    nodes[r.id] = JSON.parse(r.body) as Branch;
    last = Math.max(last, r.r);
    room.branches--;
    room.bytes -= size;
  }
  return { id: m.id, rev: more ? last : m.rev, top: m.top, nodes, more, kept: [...held], full: got.full };
}

export function syncMaps(input: SyncInput, at = Date.now()): SyncResult {
  if (input.v !== 1) throw new ValidationError("v は 1 だけを受け付けます");
  if (bytes(JSON.stringify(input)) > MAX_BYTES) throw new ValidationError(`1回に送れるのは${MAX_BYTES / 1000}KBまでです。分けて送ってください`);
  return getDb().transaction(() => {
    const all = listMaps();
    let count = all.length;
    const out: Back[] = [];
    const room: Room = { branches: SEND_BRANCHES, bytes: SEND_BYTES };
    const listed = new Set<string>();
    const answers: { m: MapHead; known: number; got: ReturnType<typeof receive> }[] = [];
    for (const g of input.maps) {
      if (!isId(g.id) || listed.has(g.id)) throw new ValidationError("maps の id の形が違うか、同じ地図が2つ有ります");
      const known = g.rev ?? 0;
      if (typeof known !== "number" || !Number.isInteger(known) || known < 0) throw new ValidationError("rev は0以上の整数です");
      listed.add(g.id);
      const top = topOf(g.top);
      const nodes = (isObject(g.nodes) ? g.nodes : {}) as Sent;
      const was = headOf(g.id);
      if (!was && count >= MAX_MAPS) {
        // 枚数の上限。送って来た時だけ、入り切らないと返す
        if (top || Object.keys(nodes).length) out.push({ id: g.id, rev: known, top: top ?? { name: "", root: "", made: 0, gone: 0 }, nodes: {}, more: false, kept: Object.keys(nodes), full: true });
        continue;
      }
      // 写しが消えた・控えから戻して古くなった時は、ページに初めから送り直してもらう
      if (was ? known > was.rev : !top || known !== 0) {
        out.push({ id: g.id, reset: true });
        continue;
      }
      const m: MapHead = was ?? { id: g.id, rev: 0, top: top!, at };
      if (!was) count++;
      const before = m.rev;
      if (!was || (top && JSON.stringify(top) !== JSON.stringify(m.top))) {
        m.top = top!;
        m.rev++;
      }
      const got = receive(m, nodes, known);
      if (m.rev !== before) saveHead(m, at);
      answers.push({ m, known, got });
    }
    // ページが並べなかった地図も返す(声で作った地図・ほかの端末から入った地図)
    for (const m of all) if (!listed.has(m.id)) answers.push({ m, known: 0, got: { took: new Set(), kept: [], full: false } });
    for (const { m, known, got } of answers) if (m.rev !== known || got.kept.length || got.full) out.push(give(m, known, got, room));
    if (isId(input.dev)) noteDevice(input.dev, isId(input.cur) ? input.cur : null, Number.isInteger(input.sel) ? input.sel! : null, at);
    return { v: 1, now: at, maps: out, ...(input.names?.length ? { names: placesOf(input.names) } : {}) };
  });
}
