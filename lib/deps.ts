import { and, asc, desc, eq, inArray, isNotNull, isNull, like, ne, or } from "drizzle-orm";
import { getDb } from "./db";
import { taskDeps, tasks, type TaskRow } from "./schema";
import type { Actor } from "./auth";
import { awaitingAiReply, isReportPending, logActivity, ValidationError } from "./tasks";
import { isWaitingOn } from "./place";
import { planLabel } from "./planLabel";

/**
 * タスクの依存関係(「#5 は #22 が終わるまで着手できない」)。
 * 前提が Done になるか Archive されたら、待ちは解ける(Archive は「やらないと決めた」なので待たせない)。
 * 書き込むのは主に業務側のAI(関係を知っている者)で、人間は図で詰まりを見る。
 */

/** 前提として待ちを解く状態 */
const RESOLVED = ["done", "archived"];

/** 完了した後のやり取りの途中(#1816)は、作業は済んでいるので、完了のままの物として見る */
const asSettled = <T extends { status: string; talk: string | null }>(t: T): T => (t.talk ? { ...t, status: "done" } : t);

/** 1つのタスクに付けられる前提の上限(図が読めなくなる前に止める) */
export const MAX_DEPS = 20;

export interface DepTask {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  /** 前提として待ちを解いているか(Done か Archive) */
  resolved: boolean;
}

const toDep = (t: Pick<TaskRow, "id" | "seq" | "title" | "status" | "talk">): DepTask => ({
  id: t.id,
  seq: t.seq,
  title: t.title,
  status: asSettled(t).status,
  resolved: RESOLVED.includes(asSettled(t).status),
});

/** 「#22」「22」・UUID のどれでもタスクを引く。無ければ null */
export function resolveTaskRef(ref: string): TaskRow | null {
  const db = getDb();
  const s = ref.trim().replace(/^#/, "");
  if (/^\d+$/.test(s)) return db.select().from(tasks).where(eq(tasks.seq, Number(s))).get() ?? null;
  return db.select().from(tasks).where(eq(tasks.id, s)).get() ?? null;
}

/** id が前提として待っているタスク(前提の側) */
export function prerequisitesOf(id: string): DepTask[] {
  const db = getDb();
  const ids = db.select({ id: taskDeps.dependsOn }).from(taskDeps).where(eq(taskDeps.taskId, id)).all().map((r) => r.id);
  if (ids.length === 0) return [];
  return db.select().from(tasks).where(inArray(tasks.id, ids)).all().map(toDep).sort(bySeq);
}

/** id を前提にしているタスク(後続の側) */
export function dependentsOf(id: string): DepTask[] {
  const db = getDb();
  const ids = db.select({ id: taskDeps.taskId }).from(taskDeps).where(eq(taskDeps.dependsOn, id)).all().map((r) => r.id);
  if (ids.length === 0) return [];
  return db.select().from(tasks).where(inArray(tasks.id, ids)).all().map(toDep).sort(bySeq);
}

function bySeq(a: DepTask, b: DepTask) {
  return (a.seq ?? Infinity) - (b.seq ?? Infinity);
}

/**
 * 終わっていない前提の番号を、タスクごとにまとめて返す(一覧の「前提待ち #22」用)。
 * 待っている側が終わっている物は入れない
 */
export function openPrerequisiteMap(): Map<string, number[]> {
  const db = getDb();
  const edges = db.select().from(taskDeps).all();
  if (edges.length === 0) return new Map();
  const ids = [...new Set(edges.flatMap((e) => [e.taskId, e.dependsOn]))];
  const rows = new Map(
    db
      .select({ id: tasks.id, seq: tasks.seq, status: tasks.status, talk: tasks.talk })
      .from(tasks)
      .where(inArray(tasks.id, ids))
      .all()
      .map((r) => [r.id, asSettled(r)])
  );
  const out = new Map<string, number[]>();
  for (const e of edges) {
    const me = rows.get(e.taskId);
    const pre = rows.get(e.dependsOn);
    if (!me || !pre || RESOLVED.includes(me.status) || RESOLVED.includes(pre.status) || pre.seq === null) continue;
    out.set(e.taskId, [...(out.get(e.taskId) ?? []), pre.seq].sort((a, b) => a - b));
  }
  return out;
}

const refOf = (t: Pick<TaskRow, "seq" | "title">) => (t.seq !== null ? `#${t.seq}` : `「${t.title}」`);

/**
 * id の前提を、refs(「#22」・番号・UUID)の並びにそろえる。足した物と外した物を履歴に1行で残す。
 * 自分自身・存在しないタスク・輪になる組み合わせは断る。
 * AIの呼び出しで前提が減る時は、replaceAll の時だけ通す(29回目)。1件足すつもりで新しい前提だけを渡すと、
 * 人間が付けた前提が黙って外れ、前提が終わる前に後続がAIへ渡った(25回目の set_reference と同じ形)
 */
export function setPrerequisites(
  id: string,
  refs: string[],
  actor: Actor,
  opts: { replaceAll?: boolean } = {}
): { added: DepTask[]; removed: DepTask[]; prerequisites: DepTask[] } {
  const db = getDb();
  const me = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!me) throw new ValidationError(`task not found: ${id}`);
  if (refs.length > MAX_DEPS) throw new ValidationError(`前提は ${MAX_DEPS} 件までです`);

  const wanted = new Map<string, TaskRow>();
  for (const ref of refs) {
    const t = resolveTaskRef(String(ref));
    if (!t) throw new ValidationError(`前提のタスクが見つかりません: ${ref}`);
    if (t.id === id) throw new ValidationError("自分自身を前提にはできません");
    wanted.set(t.id, t);
  }

  const current = db.select({ dependsOn: taskDeps.dependsOn }).from(taskDeps).where(eq(taskDeps.taskId, id)).all().map((r) => r.dependsOn);
  const toAdd = [...wanted.keys()].filter((d) => !current.includes(d));
  const toRemove = current.filter((d) => !wanted.has(d));
  if (actor.startsWith("ai:") && toRemove.length && !opts.replaceAll) {
    const gone = db.select().from(tasks).where(inArray(tasks.id, toRemove)).all().map(toDep).sort(bySeq).map(refOf).join("・");
    throw new ValidationError(
      `この並びでは、前提から ${gone} が外れます。前提を足すだけなら、今の前提も並びに入れてください。外すつもりなら replace_all: true を付けてください`
    );
  }

  // 輪の判定は、外す物を外した後の形で行う(付け替えを1回で済ませられるように)
  const remaining = db
    .select({ taskId: taskDeps.taskId, dependsOn: taskDeps.dependsOn })
    .from(taskDeps)
    .all()
    .filter((e) => !(e.taskId === id && toRemove.includes(e.dependsOn)));
  for (const d of toAdd) {
    const others = remaining.concat(toAdd.filter((x) => x !== d).map((x) => ({ taskId: id, dependsOn: x })));
    if (reachesIn(others, d, id)) {
      const t = wanted.get(d)!;
      throw new ValidationError(`${refOf(t)} は ${refOf(me)} を(間接的に)待っているため、前提にすると輪になります`);
    }
  }

  const now = new Date().toISOString();
  db.transaction((tx) => {
    if (toRemove.length) tx.delete(taskDeps).where(and(eq(taskDeps.taskId, id), inArray(taskDeps.dependsOn, toRemove))).run();
    for (const d of toAdd) tx.insert(taskDeps).values({ taskId: id, dependsOn: d, createdAt: now, createdBy: actor }).run();
  });

  const lookup = (ids: string[]) =>
    ids.length ? db.select().from(tasks).where(inArray(tasks.id, ids)).all().map(toDep).sort(bySeq) : [];
  const added = lookup(toAdd);
  const removed = lookup(toRemove);
  if (added.length || removed.length) {
    const parts = [
      added.length ? `前提に ${added.map(refOf).join("・")} を追加` : "",
      removed.length ? `前提から ${removed.map(refOf).join("・")} を外した` : "",
    ].filter(Boolean);
    logActivity(id, actor, "deps", { text: `🔗 ${parts.join("、")}`, added: toAdd, removed: toRemove });
  }
  return { added, removed, prerequisites: prerequisitesOf(id) };
}

/** 矢印の並び edges の上で、from から to に着くか */
function reachesIn(edges: { taskId: string; dependsOn: string }[], from: string, to: string): boolean {
  const next = new Map<string, string[]>();
  for (const e of edges) next.set(e.taskId, [...(next.get(e.taskId) ?? []), e.dependsOn]);
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === to) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...(next.get(cur) ?? []));
  }
  return false;
}

/** 手を付けている置き場。依存図で「着手可」と分けて「着手中」と出す */
const IN_HAND = ["doing", "waiting"];

export interface GraphNode {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  project: string | null;
  assigneeType: string;
  assigneeId: string | null;
  dueDate: string | null;
  /** 予定日と優先度(#637)。あなたの番の一覧を、やる順に並べるために添える(lib/turnRank.ts) */
  scheduledDate: string | null;
  priority: number | null;
  /** 終わっていない前提がある */
  blocked: boolean;
  /** 前提は終わっていて、もう手を付けている(Doing・判断待ち) */
  doing: boolean;
  /** 前提は終わっているが、誰か(何か)を待っている Todo(他者待ち) */
  held: boolean;
  /** 終わっておらず、終わっていない前提も無く、まだ手を付けておらず、待ってもいない(今すぐ着手できる) */
  ready: boolean;
  /** これが終わるのを(間接も含めて)待っている、終わっていないタスクの数。詰まりの大きさ */
  waiting: number;
  /** 人間の番(#632)。図を開いた人間が、どのカードを開けばよいかを、開く前に分かるようにする */
  mine: boolean;
}

/** 単発のタスク(矢印の無いタスク)として図の下に出す置き場。Inbox・Backlog は、まだ手を付けると決めていないので出さない */
const SINGLE_STATUSES = ["todo", "doing", "waiting"];
/** 単発のタスクを出す数の上限(画面を埋めない) */
export const MAX_SINGLES = 200;

/**
 * 人間の番か(#632)。終わっていないタスクで、次のどれかの時。
 * - AIの質問に答える番(判断待ち)か、AIの報告を選ぶ番(報告待ち)。前提が終わっていなくても、答えるのは人間
 * - 担当が人間で、前提が終わっていて、誰か(何か)を待っていない
 * 報告にコメントで返し、AIの返事を待っている間は、人間の番にしない(#714。AIが返すと戻る)
 */
function humanTurn(t: TaskRow, blocked: boolean): boolean {
  if (RESOLVED.includes(t.status)) return false;
  if (t.status === "waiting") return true;
  // 報告待ちは数件なので、1件ずつ見る
  if (isReportPending(t)) return !awaitingAiReply([t.id]).has(t.id);
  return !blocked && t.assigneeType === "human" && !isWaitingOn(t);
}

function toNode(t: TaskRow, blocked: boolean, waiting: number): GraphNode {
  const open = !RESOLVED.includes(t.status);
  return {
    id: t.id,
    seq: t.seq,
    title: t.title,
    status: t.status,
    project: t.project,
    assigneeType: t.assigneeType,
    assigneeId: t.assigneeId,
    dueDate: t.dueDate,
    scheduledDate: t.scheduledDate,
    priority: t.priority,
    blocked,
    doing: open && !blocked && IN_HAND.includes(t.status),
    held: open && !blocked && isWaitingOn(t),
    ready: open && !blocked && !IN_HAND.includes(t.status) && !isWaitingOn(t),
    waiting,
    mine: humanTurn(t, blocked),
  };
}

/** 矢印のどちらかの端にあるタスク */
function linkedIds(): Set<string> {
  return new Set(
    getDb().select({ taskId: taskDeps.taskId, dependsOn: taskDeps.dependsOn }).from(taskDeps).all().flatMap((e) => [e.taskId, e.dependsOn])
  );
}

/** 矢印の無い、同じ計画のタスクの枠(#638) */
export interface PlanGroup {
  /** 画面のキー。親子は "parent:<親のID>"、題名の【名前】は "label:<名前>" */
  key: string;
  kind: "parent" | "label";
  /** 計画名。親子は親の題名、【名前】はその名前 */
  title: string;
  /** 親子の時の親タスク(枠の題名を押すと開く) */
  parentId: string | null;
  parentSeq: number | null;
  /** 矢印の無い段の数(Archive を除く)と、そのうち済んだ数 */
  total: number;
  done: number;
  /** 枠に出すカード(作った順)。済んだ段は includeDone の時だけ入れる */
  nodes: GraphNode[];
}

/**
 * 矢印の無いタスクを、計画ごとの枠にまとめる(#638)。
 * 順序の無い計画(例: 練習の5件)は前提を持たないので、図に出なかった。単発の並びに出しても、ほかのタスクに混ざった。
 * 計画の見分け方は、ホームの「走っている計画」(lib/plans.ts)と同じにする。
 * - 親子: 終わっていない親タスクの子
 * - 題名の頭の【名前】: 同じ【名前】で始まるタスク(親子に入らない物)
 * 繰り返しのタスクと Archive は数えない。矢印の無い段が2件以上あり、終わっていない段が1件以上ある計画だけを枠にする。
 * 連なりの図が置き場を問わず計画ごと出すのに合わせ、Inbox・Backlog の段も出す。
 * 並びは、人間の番の段がある枠を先に、その中は新しい計画を先にする
 */
interface PlanBucket {
  kind: "parent" | "label";
  title: string;
  parent: TaskRow | null;
  rows: TaskRow[];
}

/** 矢印の無いタスクを、計画(親子・【名前】)ごとに束ねる。枠(planGroups)と、連なりの領域(chainRegions)の材料 */
function planBuckets(opts: { project?: string }): Map<string, PlanBucket> {
  const db = getDb();
  const linked = linkedIds();
  const rows = db
    .select()
    .from(tasks)
    .where(
      and(
        ne(tasks.status, "archived"),
        isNull(tasks.recur),
        isNull(tasks.recurFrom),
        or(isNotNull(tasks.parentId), like(tasks.title, "【%")),
        opts.project ? eq(tasks.project, opts.project) : undefined
      )
    )
    .orderBy(asc(tasks.createdAt), asc(tasks.seq))
    .all()
    .map(asSettled)
    .filter((t) => !linked.has(t.id));
  const parentIds = [...new Set(rows.map((r) => r.parentId).filter((id): id is string => !!id))];
  const parents = new Map(
    (parentIds.length ? db.select().from(tasks).where(inArray(tasks.id, parentIds)).all() : [])
      .filter((p) => !RESOLVED.includes(asSettled(p).status))
      .map((p) => [p.id, p])
  );
  const byKey = new Map<string, PlanBucket>();
  for (const r of rows) {
    const parent = r.parentId ? parents.get(r.parentId) ?? null : null;
    const label = parent ? null : planLabel(r.title);
    if (!parent && !label) continue;
    const key = parent ? `parent:${parent.id}` : `label:${label}`;
    const g = byKey.get(key) ?? { kind: parent ? ("parent" as const) : ("label" as const), title: parent ? parent.title : label!, parent, rows: [] };
    g.rows.push(r);
    byKey.set(key, g);
  }
  return byKey;
}

/** 束ねた物のうち、枠にする物(2件以上で、終わっていない段がある)。連なりの領域が取り込んだ束は、byKey から抜いてある */
function planGroups(byKey: Map<string, PlanBucket>, opts: { includeDone?: boolean }): PlanGroup[] {
  const groups: PlanGroup[] = [];
  for (const [key, g] of byKey) {
    const open = g.rows.filter((r) => r.status !== "done");
    if (g.rows.length < 2 || open.length === 0) continue;
    groups.push({
      key,
      kind: g.kind,
      title: g.title,
      parentId: g.parent?.id ?? null,
      parentSeq: g.parent?.seq ?? null,
      total: g.rows.length,
      done: g.rows.length - open.length,
      nodes: (opts.includeDone ? g.rows : open).map((t) => toNode(t, false, 0)),
    });
  }
  const newest = (g: PlanGroup) => Math.max(...g.nodes.map((n) => n.seq ?? 0));
  return groups.sort((a, b) => Number(b.nodes.some((n) => n.mine)) - Number(a.nodes.some((n) => n.mine)) || newest(b) - newest(a));
}

/**
 * 矢印でつながった連なりの領域(#638 の続き)。連なりを、計画の名前を付けた領域として見せる。
 * 同じ【名前】の連なりは、矢印でつながっていなくても、1つの領域にまとめる(#649)
 */
export interface ChainRegion {
  /** 画面のキー。"chain:<領域の、いちばん小さい番号>" */
  key: string;
  /** 計画名。段の【名前】のうち、いちばん多い物。【名前】が無ければ、最後に来る段の題名 */
  title: string;
  /** 名前が【名前】から来たか。false は、最後に来る段の題名 */
  labeled: boolean;
  /** 領域に入る連なりのカード(番号の小さい順)。同じ【名前】の連なりが2本あれば、両方が入る */
  nodeIds: string[];
  /** 同じ【名前】で、矢印の無い段。領域の下の段に出す。済んだ段は includeDone の時だけ入れる */
  rest: GraphNode[];
  /** 領域の段の数(連なり + 矢印の無い段。Archive した矢印の無い段は数えない)と、そのうち片付いた数 */
  total: number;
  done: number;
}

/**
 * 連なりごとの領域を作る(#638 の続き。利用者:「依存関係のあるタスクも、領域を切ると見やすい」)。
 * 連なりは余白で分かれるだけで、どの計画かは、カードの【名前】を読まないと分からなかった。
 * - 名前: 段の【名前】のうち、いちばん多い物(同じ数なら、番号の小さい段の物)。
 *   【名前】が1つも無ければ、ほかの段の前提になっていない段(最後に来る段)の題名。ホームの「走っている計画」と同じ決め方
 * - 同じ【名前】の連なりは、矢印でつながっていなくても、1つの領域にまとめる(#649。利用者:「同じ計画のタスクが、領域が分かれて表示されてる」)。
 *   どちらからでも進められる計画は、連なりが2本になる。本当の前提が無いのに、矢印を足して1本にはしない
 * - 同じ【名前】で、矢印の無い段は、その領域に取り込む(1件でも)。同じ計画が、連なりと枠の2か所に分かれないようにする。
 *   取り込んだ束は、buckets から抜く(枠と単発に重ねて出さない)。題名から名前を付けた領域には、取り込まない
 */
function chainRegions(nodes: GraphNode[], edges: GraphEdge[], rows: Map<string, TaskRow>, buckets: Map<string, PlanBucket>, includeDone: boolean): ChainRegion[] {
  const root = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (root.has(r) && root.get(r) !== r) r = root.get(r)!;
    root.set(x, r);
    return r;
  };
  for (const e of edges) root.set(find(e.to), find(e.from));
  const comps = new Map<string, GraphNode[]>();
  for (const n of nodes) comps.set(find(n.id), [...(comps.get(find(n.id)) ?? []), n]);
  const isPrereq = new Set(edges.map((e) => e.from));
  const bySeq = (a: GraphNode, b: GraphNode) => (a.seq ?? Infinity) - (b.seq ?? Infinity);
  // 連なりを、いちばん小さい番号の順に並べる。矢印の表は作った順に読めないので、並べないと、領域の順とキーが読むたびに変わる
  const ordered = [...comps.values()].map((members) => [...members].sort(bySeq)).sort((a, b) => bySeq(a[0], b[0]));
  const perChain: ChainRegion[] = ordered.map((members) => {
    const counts = new Map<string, number>();
    for (const n of members) {
      const label = planLabel(n.title);
      if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    // Map は入れた順(番号の小さい段の【名前】が先)に並ぶ。同じ数なら、先の物が残る
    const top = [...counts].sort((a, b) => b[1] - a[1])[0];
    const byCreated = [...members].sort((a, b) => (rows.get(a.id)?.createdAt ?? "").localeCompare(rows.get(b.id)?.createdAt ?? "") || (a.seq ?? 0) - (b.seq ?? 0));
    const goal = byCreated.filter((n) => !isPrereq.has(n.id)).at(-1) ?? byCreated.at(-1)!;
    return {
      key: `chain:${members[0].seq ?? members[0].id}`,
      title: top ? top[0] : goal.title,
      labeled: !!top,
      nodeIds: members.map((n) => n.id),
      rest: [],
      total: members.length,
      done: members.filter((n) => RESOLVED.includes(n.status)).length,
    };
  });
  // 同じ【名前】の連なりを、1つの領域にまとめる(#649)。題名から名前を付けた連なりは、まとめない。
  // 番号の小さい連なりが先に来るので、まとめ先のキー(いちばん小さい番号)は、そのままでよい
  const seqOf = new Map(nodes.map((n) => [n.id, n.seq ?? Infinity]));
  const regions: ChainRegion[] = [];
  const byLabel = new Map<string, ChainRegion>();
  for (const r of perChain) {
    const home = r.labeled ? byLabel.get(r.title) : undefined;
    if (!home) {
      regions.push(r);
      if (r.labeled) byLabel.set(r.title, r);
      continue;
    }
    home.nodeIds = [...home.nodeIds, ...r.nodeIds].sort((a, b) => seqOf.get(a)! - seqOf.get(b)!);
    home.total += r.total;
    home.done += r.done;
  }
  for (const [key, b] of [...buckets]) {
    if (b.kind !== "label") continue;
    const home = byLabel.get(b.title);
    if (!home) continue;
    const open = b.rows.filter((r) => r.status !== "done");
    home.rest = (includeDone ? b.rows : open).map((t) => toNode(t, false, 0));
    home.total += b.rows.length;
    home.done += b.rows.length - open.length;
    buckets.delete(key);
  }
  return regions;
}

/**
 * 単発のタスク(#632): 手を付ける置き場にあり、矢印がどちら向きにも付いていないタスク。
 * 依存図の画面で、連なりのタスクと同じ手順(開く→読む→書く→AIに渡す)で進められるようにする。
 * 人間の番の物を先に、その中は新しい順に並べる
 */
function singleTasks(project?: string, grouped: Set<string> = new Set()): GraphNode[] {
  const db = getDb();
  const linked = linkedIds();
  const rows = db
    .select()
    .from(tasks)
    .where(project ? and(inArray(tasks.status, SINGLE_STATUSES), eq(tasks.project, project)) : inArray(tasks.status, SINGLE_STATUSES))
    .orderBy(desc(tasks.seq))
    .all()
    // 計画の枠に入れた物は、単発の並びに重ねて出さない(#638)
    .filter((t) => !linked.has(t.id) && !grouped.has(t.id) && !t.talk);
  const nodes = rows.map((t) => toNode(t, false, 0));
  return [...nodes.filter((n) => n.mine), ...nodes.filter((n) => !n.mine)].slice(0, MAX_SINGLES);
}

export interface GraphEdge {
  /** 前提 */
  from: string;
  /** 前提を待っているタスク */
  to: string;
}

/**
 * 依存図。つながった塊(計画)の中に終わっていない物が1つでもあれば、塊ごと出す。
 * 塊がまるごと片付いたら図から外す(#286。矢印ごとに外していたので、動いている計画から終わった段が抜けた)。
 * project を渡すと、その project のタスクが端にある矢印だけにする
 */
export function dependencyGraph(opts: { project?: string; includeDone?: boolean; singles?: boolean; groups?: boolean } = {}): {
  nodes: GraphNode[];
  edges: GraphEdge[];
  singles?: GraphNode[];
  groups?: PlanGroup[];
  chains?: ChainRegion[];
} {
  const db = getDb();
  const buckets = opts.groups ? planBuckets(opts) : null;
  /** 枠(groups)・連なりの領域(chains)・単発(singles)を添えて返す。groups と chains は、groups を頼んだ時だけ付ける */
  const finish = (nodes: GraphNode[], edges: GraphEdge[], rows: Map<string, TaskRow>) => {
    // 領域が先に、同じ【名前】の矢印の無い段を取り込む。残りを枠にする
    const chains = buckets ? chainRegions(nodes, edges, rows, buckets, !!opts.includeDone) : null;
    const groups = buckets ? planGroups(buckets, opts) : null;
    // 枠と領域に入れた段は、単発の並びから外す。済んだ段は、出していなくても単発ではない(置き場で外れる)
    const grouped = new Set([...(groups ?? []).flatMap((g) => g.nodes.map((n) => n.id)), ...(chains ?? []).flatMap((c) => c.rest.map((n) => n.id))]);
    return {
      nodes,
      edges,
      ...(opts.singles ? { singles: singleTasks(opts.project, grouped) } : {}),
      ...(groups ? { groups } : {}),
      ...(chains ? { chains } : {}),
    };
  };
  const all = db.select({ taskId: taskDeps.taskId, dependsOn: taskDeps.dependsOn }).from(taskDeps).all();
  if (all.length === 0) return finish([], [], new Map());
  const ids = [...new Set(all.flatMap((e) => [e.taskId, e.dependsOn]))];
  const rows = new Map(db.select().from(tasks).where(inArray(tasks.id, ids)).all().map((r) => [r.id, asSettled(r)]));
  const inScope = all.filter((e) => {
    const a = rows.get(e.dependsOn);
    const b = rows.get(e.taskId);
    if (!a || !b) return false;
    if (opts.project && a.project !== opts.project && b.project !== opts.project) return false;
    return true;
  });
  // 矢印でつながった塊を求め、終わっていない物を含む塊だけを残す
  const root = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (root.has(r) && root.get(r) !== r) r = root.get(r)!;
    root.set(x, r);
    return r;
  };
  for (const e of inScope) root.set(find(e.taskId), find(e.dependsOn));
  const liveRoots = new Set(
    inScope.flatMap((e) => [e.taskId, e.dependsOn]).filter((id) => !RESOLVED.includes(rows.get(id)!.status)).map(find)
  );
  const edges = opts.includeDone ? inScope : inScope.filter((e) => liveRoots.has(find(e.taskId)));
  const used = new Set(edges.flatMap((e) => [e.taskId, e.dependsOn]));
  const nodes: GraphNode[] = [...used].map((id) => {
    const t = rows.get(id)!;
    const pres = all.filter((e) => e.taskId === id).map((e) => rows.get(e.dependsOn)).filter((p): p is TaskRow => !!p);
    const open = !RESOLVED.includes(t.status);
    const blocked = open && pres.some((p) => !RESOLVED.includes(p.status));
    // 後続をたどり、終わっていない物を数える(図に出ている矢印の上で)
    const seen = new Set<string>();
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const e of edges) {
        if (e.dependsOn === cur && !seen.has(e.taskId)) {
          seen.add(e.taskId);
          stack.push(e.taskId);
        }
      }
    }
    const waiting = open ? [...seen].filter((d) => !RESOLVED.includes(rows.get(d)?.status ?? "done")).length : 0;
    return toNode(t, blocked, waiting);
  });
  return finish(nodes, edges.map((e) => ({ from: e.dependsOn, to: e.taskId })), rows);
}

/** 依存関係のどこかに id が出てくるか(削除の後始末の確認用) */
export function hasDeps(id: string): boolean {
  return !!getDb()
    .select({ t: taskDeps.taskId })
    .from(taskDeps)
    .where(or(eq(taskDeps.taskId, id), eq(taskDeps.dependsOn, id)))
    .get();
}


/**
 * 終わっていないタスクごとに、その終わりを待っている、終わっていないタスクの数(矢印を先までたどって数える)。
 * 依存図の「◯件が待つ」と同じ数え方。待たれていない物は入れない
 */
export function waitingCountMap(): Map<string, number> {
  const db = getDb();
  const edges = db.select().from(taskDeps).all();
  if (edges.length === 0) return new Map();
  const ids = [...new Set(edges.flatMap((e) => [e.taskId, e.dependsOn]))];
  const status = new Map(
    db
      .select({ id: tasks.id, status: tasks.status, talk: tasks.talk })
      .from(tasks)
      .where(inArray(tasks.id, ids))
      .all()
      .map((r) => [r.id, asSettled(r).status])
  );
  const open = (id: string) => status.has(id) && !RESOLVED.includes(status.get(id)!);
  const next = new Map<string, string[]>();
  for (const e of edges) next.set(e.dependsOn, [...(next.get(e.dependsOn) ?? []), e.taskId]);
  const out = new Map<string, number>();
  for (const id of next.keys()) {
    if (!open(id)) continue;
    const seen = new Set<string>();
    const stack = [id];
    while (stack.length) {
      for (const d of next.get(stack.pop()!) ?? []) {
        if (seen.has(d)) continue;
        seen.add(d);
        stack.push(d);
      }
    }
    const n = [...seen].filter(open).length;
    if (n > 0) out.set(id, n);
  }
  return out;
}

/** 一覧のタスクに、待たせている件数(waiting)を添える(#644。「タスク一覧」のやる順に使う)。待たせていない物には付けない */
export function withWaiting<T extends { id: string }>(list: T[]): (T & { waiting?: number })[] {
  const map = waitingCountMap();
  if (map.size === 0) return list;
  return list.map((t) => (map.has(t.id) ? { ...t, waiting: map.get(t.id) } : t));
}

/** 一覧のタスクに、終わっていない前提の番号(blockedBy)を添える。前提の無い物には付けない */
export function withBlockedBy<T extends { id: string }>(list: T[]): (T & { blockedBy?: number[] })[] {
  const map = openPrerequisiteMap();
  if (map.size === 0) return list;
  return list.map((t) => (map.has(t.id) ? { ...t, blockedBy: map.get(t.id) } : t));
}
