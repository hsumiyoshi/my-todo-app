/**
 * 枝の地図を声で直す(#1923)。ops を下書き(draft.ts)に上から順に当て、1つも断られなければ、まとめて書く。
 * 1回の頼みが、1回の「戻す」で戻る
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";
import { Draft, EMPTY, FIELDS, type Op, sameField, sayDid } from "./draft";
import { type Branch, type Branches, clean, isLive, MAX_MAPS, type MindMap, newId, quote } from "./model";
import { getNote, headOf, listMaps, loadMap, resolveMap, setNote, writeBranches } from "./store";

export const MAX_OPS = 50;
export const SAID_MAX = 200;
/** 消えるのがこの数以上なら、消す前に確かめる */
export const ASK_FROM = 5;
/** 確かめの印が効く間と、同じ頼みを2回目と見る間(ミリ秒) */
const ASK_MS = 5 * 60_000;
const AGAIN_MS = 20_000;
/** 地図ごとに戻せる回数 */
const KEEP = 20;

export interface EditInput {
  map?: string;
  ops: Op[];
  said: string;
  confirm?: string;
}
/** 声で変える欄と写真の印だけを取った、枝の中身。無い欄には、空の値を入れる。前に無かった枝は null */
type Shape = Partial<Branch> | null;
interface EditRow {
  id: number;
  map_id: string;
  at: number;
  rev: number;
  text: string;
  before: string;
  after: string;
  undone: number;
}

const shape = (b: Branch | undefined): Shape => b ? Object.fromEntries([...FIELDS, "im"].map((f) => [f, b[f] ?? (EMPTY as Record<string, unknown>)[f] ?? null])) : null;
const tell = (m: { id: string; top: { name: string } }, text: string) => `${quote(m.top.name)}で、${text}\n地図の id: ${m.id}`;

// ---------------------------------------------------------------- 直す

function record(m: MindMap, key: string, said: string, text: string, before: Record<string, Shape>, after: Record<string, Shape>, now: number) {
  const db = getDb();
  // 新しく直したら、やり直せる物は無くなる
  db.run(sql`DELETE FROM mind_edits WHERE map_id = ${m.id} AND undone = 1`);
  db.run(sql`INSERT INTO mind_edits (map_id, at, rev, key, said, text, before, after)
    VALUES (${m.id}, ${now}, ${m.rev}, ${key}, ${said}, ${text}, ${JSON.stringify(before)}, ${JSON.stringify(after)})`);
  db.run(sql`DELETE FROM mind_edits WHERE map_id = ${m.id} AND id NOT IN (SELECT id FROM mind_edits WHERE map_id = ${m.id} ORDER BY id DESC LIMIT ${KEEP})`);
  setNote("last", m.id);
}

/** 20秒以内に来た同じ頼みの、前の返事。声では、同じ頼みが2回届く事がある。間に地図が変わっていれば、別の頼みと見る */
function again(key: string, now: number): string | null {
  const r = getDb().get<EditRow>(sql`SELECT * FROM mind_edits WHERE key = ${key} AND at > ${now - AGAIN_MS} ORDER BY id DESC LIMIT 1`);
  const m = r && headOf(r.map_id);
  return r && m && m.rev === r.rev ? tell(m, r.text) : null;
}

interface Ask {
  token: string;
  key: string;
  rev: number;
  at: number;
}
/** 消す前の確かめ。印が合っていれば null(消してよい)。合わなければ、数え直して、読み上げる文を返す */
function askFirst(m: MindMap, key: string, say: string, confirm: string | undefined, now: number): string | null {
  const raw = getNote("ask");
  const p = raw ? (JSON.parse(raw) as Ask) : null;
  if (confirm && p && p.token === confirm.trim() && p.key === key && p.rev === m.rev && now - p.at <= ASK_MS) return null;
  const ask: Ask = { token: newId("c", now), key, rev: m.rev, at: now };
  setNote("ask", JSON.stringify(ask));
  return `まだ何も変えていません。${confirm ? "前に確かめた後に時間が空いたか、地図か頼みが変わったので、数え直しました。" : ""}次の文を声で言い、人間の答えを待ってください:「${say}。いいですか」。人間が「はい」と言ったら、同じ ops に confirm「${ask.token}」を付けて、もう一度呼びます(5分以内)。ほかの答えなら、何もしません\n地図の id: ${m.id}`;
}

function newMap(op: Op, key: string, said: string, now: number): string {
  const t = clean(op.text);
  if (!t) throw new ValidationError("new_map は、text にまん中の言葉を書いてください");
  if (listMaps().length >= MAX_MAPS) throw new ValidationError(`地図は${MAX_MAPS}枚までです`);
  const root = newId("b", now);
  const m: MindMap = { id: newId("m", now), rev: 1, top: { name: t, root, made: now, gone: 0 }, nodes: new Map() };
  writeBranches(m, new Map([[root, { n: 1, t, p: null, o: 0, by: "ai", x: null, y: null, c: 0, d: 0, u: 0 }]]), now);
  const text = `新しい地図を作りました。まん中は1番です`;
  record(m, key, said, text, {}, {}, now);
  return tell(m, text);
}

// ---------------------------------------------------------------- 戻す・やり直す

/** 声で直した最後の1回分を、戻す(やり直す)。後から画面で直された枝は、戻さずに残す */
function turn(m: MindMap, way: "undo" | "redo", now: number): string {
  const db = getDb();
  const row = way === "undo"
    ? db.get<EditRow>(sql`SELECT * FROM mind_edits WHERE map_id = ${m.id} AND undone = 0 ORDER BY id DESC LIMIT 1`)
    : db.get<EditRow>(sql`SELECT * FROM mind_edits WHERE map_id = ${m.id} AND undone = 1 ORDER BY id LIMIT 1`);
  if (!row) throw new ValidationError(way === "undo" ? "声で直した事で、戻せる物が、もう有りません" : "やり直せる物が有りません");
  const before = JSON.parse(row.before) as Record<string, Shape>;
  const after = JSON.parse(row.after) as Record<string, Shape>;
  const ids = Object.keys(after);
  if (!ids.length) throw new ValidationError("新しい地図を作った事は、声では戻せません。要らない時は、地図のページで、しまってください");

  // 前に無かった枝は、消した枝(d:1)にして戻す
  const was = (id: string): Shape => before[id] ?? { ...after[id], d: 1 };
  const [from, to] = way === "undo" ? [(id: string) => after[id]!, was] : [was, (id: string) => after[id]!];
  const plan: Branches = new Map();
  for (const id of ids) {
    const b = m.nodes.get(id);
    // 今の中身が、声で直した時のままの枝だけを動かす
    if (b && [...FIELDS, "im"].every((f) => sameField(b, from(id) as Branch, f))) plan.set(id, { ...b, ...Object.fromEntries(FIELDS.map((f) => [f, to(id)![f]])) });
  }
  keepWhole(m, plan);
  const left = ids.length - plan.size;
  const note = left ? `。${left}本は、後から画面で直されたので、そのまま残しました` : "";
  const done = way === "undo" ? "戻しました" : "やり直しました";
  if (!plan.size) {
    db.run(sql`DELETE FROM mind_edits WHERE id = ${row.id}`);
    return tell(m, `${done.replace("ました", "た枝は有りません")}${note}`);
  }
  writeBranches(m, plan, now);
  const only = (o: Record<string, Shape>) => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([id]) => plan.has(id))));
  db.run(sql`UPDATE mind_edits SET undone = ${way === "undo" ? 1 : 0}, before = ${only(before)}, after = ${only(after)} WHERE id = ${row.id}`);
  setNote("last", m.id);
  return tell(m, `「${row.text}」を${done}${note}`);
}

/** 親をたどって、親の無い枝まで行けるか。親がもう無い・輪になる時は、行けない */
function reaches(nodes: Branches, id: string): boolean {
  const seen = new Set<string>();
  for (let i: string | null = id; i !== null; i = nodes.get(i)!.p) {
    if (seen.has(i) || !isLive(nodes.get(i))) return false;
    seen.add(i);
  }
  return true;
}

/**
 * 戻した後の木が切れる枝を、戻す物から外す。外すと別の枝が切れる事があるので、外す物が無くなるまで見る
 * - 足した枝に、後から別の枝が付いた(消すと、その枝が離れる)
 * - 戻す先の親が、もう無い・自分の下に有る
 */
function keepWhole(m: MindMap, plan: Branches) {
  for (;;) {
    const nodes: Branches = new Map([...m.nodes, ...plan]);
    const bad = [...plan].filter(([id, b]) => {
      if (!isLive(b)) return [...nodes.values()].some((k) => k.p === id && isLive(k));
      return b.p !== null && !reaches(nodes, id);
    });
    if (!bad.length) return;
    for (const [id] of bad) plan.delete(id);
  }
}

// ---------------------------------------------------------------- 入口

/** 声で頼まれた直しを当て、声で返せる文を返す。断る時は、何も変えない */
export function editMap(input: EditInput, now = Date.now()): string {
  const { ops } = input;
  if (!ops.length || ops.length > MAX_OPS) throw new ValidationError(`ops は1〜${MAX_OPS}個です`);
  const said = clean(input.said, SAID_MAX);
  const [first] = ops;
  const keyOf = (map: string) => createHash("sha256").update(JSON.stringify([map, ops])).digest("hex");
  return getDb().transaction(() => {
    if (ops.length === 1 && first.do === "new_map") {
      const key = keyOf("new");
      return again(key, now) ?? newMap(first, key, said, now);
    }
    if (ops.length === 1 && (first.do === "undo" || first.do === "redo")) {
      const last = input.map?.trim() || getNote("last");
      if (!last) throw new ValidationError("声で直した地図が、まだ有りません");
      return turn(loadMap(resolveMap(last).id)!, first.do, now);
    }
    const m = loadMap(resolveMap(input.map).id)!;
    const key = keyOf(m.id);
    const dup = again(key, now);
    if (dup) return dup;
    const draft = new Draft(m, now);
    try {
      draft.apply(ops);
    } catch (e) {
      // いくつもの頼みの途中で断った時、前の分は済んだと思わせない
      throw e instanceof ValidationError ? new ValidationError(`${e.message}。何も変えていません`) : e;
    }
    const changed = draft.changed();
    if (!changed.size) return tell(m, "もうその形です。何も変えていません");
    const { count, say } = draft.removing();
    const ask = count >= ASK_FROM ? askFirst(m, key, say, input.confirm, now) : null;
    if (ask) return ask;
    const before = Object.fromEntries([...changed.keys()].map((id) => [id, shape(m.nodes.get(id))]));
    writeBranches(m, changed, now);
    const text = sayDid(draft.did);
    record(m, key, said, text, before, Object.fromEntries([...changed.keys()].map((id) => [id, shape(m.nodes.get(id))])), now);
    return tell(m, text);
  });
}
