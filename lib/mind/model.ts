/**
 * 枝の地図(#1923)の形と、木の計算。欄の名前は、地図のページと同じにする(ページは my-todo の外にある)。
 * データベースには触れない
 */
import { ValidationError } from "../tasks";

/** 地図の枚数・1枚の枝(消した枝も数える)・1回の送り受けの大きさ(バイト) */
export const MAX_MAPS = 100;
export const MAX_BRANCHES = 2000;
export const MAX_BYTES = 400_000;
export const TEXT_MAX = 1000;
const LINK_MAX = 2000;

/** 枝1本。ここに無い欄も、捨てずに持つ */
export interface Branch {
  /** 画面の番号。変わらない・使い回さない */
  n: number;
  /** 字と、字を変えた時刻(ミリ秒) */
  t: string;
  ut?: number;
  /** 親の id(無ければ離れた枝)と、きょうだいの中の順 */
  p: string | null;
  o: number;
  /** 離れた枝の置き場所 */
  x?: number | null;
  y?: number | null;
  /** 種類(KINDS の1字)・リンク・写真の印・畳んでいるか */
  kd?: string;
  ln?: string;
  /** リンクに付けた名前。無ければ、my-todo の中から探した名前か、住所を出す(#1932) */
  lt?: string;
  im?: unknown;
  c?: number;
  /** 1なら消した枝。行は残す */
  d?: number;
  by?: string;
  /** 最後に変えた時刻(ミリ秒)。新しい方が勝つ */
  u: number;
  [key: string]: unknown;
}
export interface Top {
  name: string;
  /** まん中の枝の id */
  root: string;
  made: number;
  /** 1ならしまった地図 */
  gone: number;
  [key: string]: unknown;
}
export type Branches = Map<string, Branch>;
export interface MindMap {
  id: string;
  rev: number;
  top: Top;
  nodes: Branches;
}

/** 地図と枝の id。「__proto__」のような名前は通さない */
export const isId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][\w-]{0,79}$/.test(v);
export const newId = (head: "b" | "m" | "c", now: number): string => `${head}${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export const clean = (t: unknown, max = TEXT_MAX): string => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, max);
/** 探す時・比べる時の形。全角と半角・大文字と小文字・空白と記号の違いを消す */
export const bare = (t: string): string => t.normalize("NFKC").toLowerCase().replace(/[\s「」『』、。,.…!?()[\]・]/g, "");
/** 声で返す時の枝の字。1行にする。字の無い枝も、呼べるようにする */
export const word = (b: Branch): string => clean(b.t, Infinity) || (b.im ? "（写真）" : "（空）");
/** 返す文の中の、枝の名前 */
export const quote = (t: string, max = 20): string => {
  const chars = Array.from(t);
  return `『${chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : t}』`;
};
export const isLive = (b: Branch | undefined): b is Branch => !!b && !b.d;

// ---------------------------------------------------------------- 種類

const KINDS: Record<string, string[]> = {
  q: ["問い", "質問", "疑問"],
  i: ["案", "アイデア", "思いつき"],
  f: ["事実"],
  d: ["決めた事", "決めたこと", "決まった事", "決まったこと", "決定"],
  t: ["やる事", "やること", "タスク"],
  w: ["気になる事", "気になること", "気になる", "心配", "不安"],
  m: ["人や物", "人・物", "人", "物"],
};
export const KIND_NAMES = Object.values(KINDS).map(([name]) => name).join("・");
export const kindName = (code: string | undefined): string => (code && KINDS[code]?.[0]) || "";
/** 種類の言葉から1字。空の字は「外す」。読めなければ断る */
export function kindCode(raw: string): string {
  const w = raw.trim();
  if (!w || w === "なし" || w === "種類なし") return "";
  const hit = Object.entries(KINDS).find(([code, names]) => code === w || names.includes(w));
  if (!hit) throw new ValidationError(`種類「${clean(w, 20)}」は有りません。使えるのは、${KIND_NAMES}です`);
  return hit[0];
}

/** リンク。空の字は「外す」。https の住所だけを通す */
export function linkOf(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  const u = URL.canParse(s) ? new URL(s) : null;
  if (!u || u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".") || u.href.length > LINK_MAX) throw new ValidationError("リンクに付けられるのは、https:// で始まる住所だけです");
  return u.href;
}
export const LINK_NAME_MAX = 100;

// ---------------------------------------------------------------- 木

export interface Tree {
  /** 親の id → 子の id(並び順)。消した枝は入らない */
  kids: Map<string, string[]>;
  /** まん中の枝を先頭に、離れた枝を並べた物 */
  roots: string[];
}

/** きょうだいの並び。順が同じなら、番号の小さい方が先 */
const bySpot = (nodes: Branches) => (a: string, b: string) => nodes.get(a)!.o - nodes.get(b)!.o || nodes.get(a)!.n - nodes.get(b)!.n;

/** 木にする。親が消えた枝と、輪になった枝も、落とさずに離れた枝として出す(ページと同じ) */
export function treeOf({ top, nodes }: Pick<MindMap, "top" | "nodes">): Tree {
  const live = [...nodes].filter(([, b]) => isLive(b)).map(([id]) => id);
  const parent = (id: string) => {
    const p = id === top.root ? null : nodes.get(id)!.p;
    return p && p !== id && isLive(nodes.get(p)) ? p : null;
  };
  const all = new Map<string, string[]>();
  for (const id of live) {
    const p = parent(id);
    if (!p) continue;
    const list = all.get(p);
    if (list) list.push(id);
    else all.set(p, [id]);
  }
  const kids = new Map<string, string[]>();
  const roots: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    seen.add(id);
    const list = (all.get(id) ?? []).filter((k) => !seen.has(k)).sort(bySpot(nodes));
    kids.set(id, list);
    list.forEach(walk);
  };
  const plant = (id: string) => {
    if (seen.has(id)) return;
    roots.push(id);
    walk(id);
  };
  if (isLive(nodes.get(top.root))) plant(top.root);
  for (const id of live) if (!parent(id)) plant(id);
  live.forEach(plant);
  return { kids, roots };
}

/** その枝の下の全部(自分は入らない) */
export function below(tree: Tree, id: string): string[] {
  const out: string[] = [];
  const go = (i: string) => {
    for (const k of tree.kids.get(i) ?? []) {
      out.push(k);
      go(k);
    }
  };
  go(id);
  return out;
}

export const nextN = (nodes: Branches): number => Math.max(0, ...[...nodes.values()].map((b) => b.n || 0)) + 1;
export const liveCount = (nodes: Branches): number => [...nodes.values()].filter(isLive).length;

/** 番号から枝。同じ番号が2本有る時は、両方の字を返して断る(番号は、地図のページが直す) */
export function branchOf(nodes: Branches, n: number): string {
  const hits = [...nodes].filter(([, b]) => isLive(b) && b.n === n);
  if (!hits.length) throw new ValidationError(`${n}番は有りません`);
  if (hits.length > 1) throw new ValidationError(`${n}番は${hits.length}本有ります(${hits.map(([, b]) => quote(word(b), 40)).join("と")})。地図のページを開くと、番号が1本ずつに直ります`);
  return hits[0][0];
}
