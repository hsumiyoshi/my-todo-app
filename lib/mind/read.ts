/** 枝の地図を声で読む(#1923)。短い文で返す。番号は、画面の番号と同じ */
import { bare, below, type Branch, branchOf, isLive, kindCode, kindName, liveCount, type MindMap, quote, treeOf, word } from "./model";
import { attached } from "./places";
import { listMaps, loadMap, NO_MAPS, onScreen, resolveMap } from "./store";

const LIST_MAPS = 10;
const DEPTH = 2;
const LIMIT = 30;
export const LIMIT_MAX = 200;
/** 一覧の中の、枝の字の長さ */
const WORD_MAX = 80;

export interface ReadInput {
  map?: string;
  under?: number;
  depth?: number;
  find?: string;
  kind?: string;
  limit?: number;
}

/** 画面で選んでいる枝。その地図を開いていない時と、もう無い枝の時は出さない */
function selected(m: MindMap): string {
  const { cur, sel } = onScreen();
  const b = cur === m.id && sel !== null ? [...m.nodes.values()].find((x) => x.n === sel && isLive(x)) : undefined;
  return b ? `${sel}番${quote(word(b))}を選んでいる` : "";
}

export function listMindMaps(): string {
  const open = listMaps().filter((m) => !m.top.gone);
  if (!open.length) return NO_MAPS;
  const { cur } = onScreen();
  const rows = [...open.filter((m) => m.id === cur), ...open.filter((m) => m.id !== cur)].slice(0, LIST_MAPS).map((h, i) => {
    const m = loadMap(h.id)!;
    const sel = selected(m);
    return `${i + 1}. ${quote(h.top.name, 40)}${liveCount(m.nodes)}本${h.id === cur ? "・いま画面で開いている" : ""}${sel && `・${sel}`}(id: ${h.id})`;
  });
  return [...rows, ...(open.length > LIST_MAPS ? [`ほかに${open.length - LIST_MAPS}枚`] : [])].join("\n");
}

/** 1本の枝の行。字の長い枝は、途中で切る(full の時は全文)。tail は、付いているタスクとリンクの名前 */
function row(b: Branch, tail: string, full = false): string {
  const t = word(b);
  const chars = Array.from(t);
  const kind = kindName(b.kd);
  return `${b.n} ${!full && chars.length > WORD_MAX ? `${chars.slice(0, WORD_MAX - 1).join("")}…` : t}${b.t && b.im ? "（写真）" : ""}${kind && `［${kind}］`}${tail}${b.c ? "（畳んである）" : ""}`;
}

export function readMap(input: ReadInput): string {
  const m = loadMap(resolveMap(input.map).id)!;
  const tree = treeOf(m);
  const from = input.under === undefined ? null : branchOf(m.nodes, input.under);
  const limit = Math.min(LIMIT_MAX, Math.max(1, input.limit ?? LIMIT));
  const sel = selected(m);
  const top = `${quote(m.top.name, 40)}${liveCount(m.nodes)}本${sel && `・画面で${sel}`}`;
  const foot = `地図の id: ${m.id}`;
  const scope = from ? [from, ...below(tree, from)] : tree.roots.flatMap((r) => [r, ...below(tree, r)]);

  if (input.find?.trim() || input.kind?.trim()) {
    const want = bare(input.find ?? "");
    const kind = input.kind?.trim() ? kindCode(input.kind) : null;
    const hits = scope.filter((id) => {
      const b = m.nodes.get(id)!;
      return bare(word(b)).includes(want) && (kind === null || (b.kd ?? "") === kind);
    });
    const parent = (b: Branch) => {
      const p = b.p ? m.nodes.get(b.p) : undefined;
      return isLive(p) ? `(${p.n}番${quote(word(p))}の下)` : "";
    };
    const list = hits.slice(0, limit).map((id) => m.nodes.get(id)!);
    const names = attached(list);
    const rows = list.map((b) => row(b, names.get(b)!) + parent(b));
    return [`${top}・当たった枝は${hits.length}本`, ...rows, ...(hits.length > limit ? [`ほかに${hits.length - limit}本`] : []), foot].join("\n");
  }

  // 上の枝から順に、行の数だけ選ぶ。出し切れない下の枝は、本数だけ書く
  const depth = Math.max(0, input.depth ?? DEPTH);
  const shown = new Set<string>();
  let level = from ? [from] : tree.roots;
  for (let d = 0; d <= depth && level.length && shown.size < limit; d++) {
    for (const id of level.slice(0, limit - shown.size)) shown.add(id);
    level = level.filter((id) => shown.has(id)).flatMap((id) => tree.kids.get(id) ?? []);
  }
  const names = attached([...shown].map((id) => m.nodes.get(id)!));
  const rows: string[] = [];
  const show = (id: string, d: number) => {
    const kids = tree.kids.get(id) ?? [];
    const hidden = kids.filter((k) => !shown.has(k)).reduce((a, k) => a + 1 + below(tree, k).length, 0);
    const b = m.nodes.get(id)!;
    rows.push(`${"  ".repeat(d)}${row(b, names.get(b)!, id === from)}${hidden ? `（${hidden === below(tree, id).length ? "下に" : "下に、ほかに"}${hidden}本）` : ""}`);
    for (const k of kids) if (shown.has(k)) show(k, d + 1);
  };
  const roots = (from ? [from] : tree.roots).filter((id) => shown.has(id));
  const loose = from ? [] : roots.filter((id) => id !== m.top.root);
  for (const id of roots.filter((r) => !loose.includes(r))) show(id, 0);
  if (loose.length) rows.push("（どこにもつながらない枝）");
  for (const id of loose) show(id, 0);
  const cut = from ? 0 : tree.roots.length - roots.length;
  return [top, ...rows, ...(cut > 0 ? [`離れた枝が、ほかに${cut}本`] : []), foot].join("\n");
}
