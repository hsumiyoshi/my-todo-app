/**
 * 頭の地図(#1744)。やりたい事(テーマ)の下に、話のまとまり(計画)を並べ、まとまりごとに、思い出すための3行を出す。
 * 全体を見渡すと文脈がすぐ戻る画面を人間が求め、2つの見本から「一覧の形」を選んだ。
 *
 * - 3行の中身は lib/gist.ts(番号の小さな窓と同じ)。人間に手入れをさせない
 * - 並びは、まとまりの最初の段の番号順で固定する。日によって場所が変わると、頭の中の地図と合わない
 * - どの計画にも入っていないタスクは、件数だけ出す(中身はテーマのページで見る)。あなたの答えを待つ物の数は、添える
 * - 片付けた(Archive の)段は、並ばないが、決まった事・目的・場所を決める時には数える。片付けるほど手がかりが減るのを防ぐ
 * - 夜に預かった物(#1748)は、朝まで中身を出さない
 */
import { and, eq, inArray, like, or } from "drizzle-orm";
import { activeRowsOfPlan } from "./chief/bottleneck";
import { getDb } from "./db";
import type { FrameSettings } from "./frameRules";
import { decidedOf, maybeOld, nextOf } from "./gist";
import { nightView } from "./night";
import type { PathLink } from "./pathRules";
import { allPaths, pathsWith, type Path } from "./paths";
import { planLabel, withoutPlanLabel } from "./planLabel";
import { planDisplayName } from "./planNoteFields";
import { waitingOnOf } from "./plans";
import { purposeLines } from "./purpose";
import { HELD_STATE, refState, type RefState } from "./refState";
import { tasks, type TaskRow } from "./schema";
import { todayStr } from "./tasks";
import { themeOverview, type ThemePlan } from "./themes";
import { linkLines } from "./topicLinks";
import { openPrerequisiteMap } from "./deps";

export interface MapLeaf extends RefState {
  id: string;
  seq: number | null;
  title: string;
}

export interface MapBranch {
  key: string;
  name: string;
  /** 誰の番か。decide = あなたが決めると進む */
  who: RefState & { decide: boolean };
  /** 今の詰まり(lib/chief/bottleneck.ts)。無ければ null */
  stuck: { id: string; seq: number | null; title: string } | null;
  purpose: string | null;
  /** old は、あなたの最後の言葉の方が新しい印 */
  decided: { text: string; at: string; seq: number | null; old: boolean } | null;
  next: { text: string; id: string; seq: number | null } | null;
  /** まだ済んでいないタスク */
  leaves: MapLeaf[];
  done: number;
  /** 分かれた話・合流した話の文 */
  links: string[];
  /** なぜ今これをやっているかの話(#1757)。段のタスクが出てくる物 */
  paths: PathLink[];
}

export interface MapTheme {
  id: string | null;
  name: string;
  done: number;
  total: number;
  /** 計画に入っていないタスクの数 */
  singles: number;
  /** そのうち、あなたの答えを待つ物(報告・質問) */
  singlesYours: number;
  branches: MapBranch[];
}

const CLOSED = ["done", "archived"];
const ids = (p: ThemePlan) => [...(p.parentId ? [p.parentId] : []), ...p.steps.map((s) => s.id)];

interface Ctx {
  rows: ReadonlyMap<string, TaskRow>;
  /** 計画ごとの、片付けた段 */
  filed: ReadonlyMap<string, TaskRow[]>;
  links: ReadonlyMap<string, string[]>;
  paths: readonly Path[];
  /** 済んでいない前提があるタスク */
  waits: ReadonlyMap<string, number[]>;
  /** 夜に預かった物と、その始まり(昼なら空と null) */
  held: ReadonlySet<string>;
  nightFrom: string | null;
  today: string;
}

function branch(p: ThemePlan, c: Ctx): MapBranch {
  const { rows, held } = c;
  const stateOf = (r: TaskRow): RefState => (held.has(r.id) ? HELD_STATE : refState(r, c.today, c.waits.has(r.id)));
  const parent = p.parentId ? rows.get(p.parentId) : undefined;
  const yours = (r: TaskRow | undefined) => !!r && !held.has(r.id) && ["report", "question"].includes(waitingOnOf(r) ?? "");
  const open = p.steps.flatMap((s) => (CLOSED.includes(s.status) ? [] : (rows.get(s.id) ?? [])));
  // 親のタスクに報告や質問が出ている時も、あなたの番。段だけを見ると「AIの番」と出た(36回目のレビュー)
  const mine = [...(yours(parent) ? [parent!] : []), ...p.stuck.flatMap((s) => (yours(rows.get(s.id)) ? [rows.get(s.id)!] : []))];
  const mark = activeRowsOfPlan(p)[0];
  const stuck = open.find((r) => r.id === mark?.taskId) ?? null;
  const next = open.find((r) => r.id === p.next?.id);
  // いま動ける段。先の予定日・いつか・返事待ち・前提待ちの段の前に出す
  const canMove = (r: TaskRow | undefined) => !!r && stateOf(r).tone !== "rest";
  // 話が進むために、次に見る1件: 人間の答えを待つ物 → 今の詰まり → 動ける段(次の段が先) → 残りの最初
  const row = mine[0] ?? stuck ?? (canMove(next) ? next : (open.find(canMove) ?? next)) ?? open[0] ?? null;
  const state = row ? stateOf(row) : null;
  const filed = c.filed.get(p.key) ?? [];
  const all = [...ids(p), ...filed.map((r) => r.id)];
  const decided = [...decidedOf(all, c.nightFrom)].sort((a, b) => b[1].at.localeCompare(a[1].at))[0];
  const rowOf = (id: string) => rows.get(id) ?? filed.find((r) => r.id === id);
  // 計画の名前は見出しに出ているので、題名の頭の【名前】は繰り返さない
  const bare = (title: string) => (p.kind === "label" ? withoutPlanLabel(title, p.title) : title);
  // 目的は、済んだ段と片付けた段も含めて、番号の若い物から採る。開いている段だけを見ると、段が済むたびに消えるか替わった
  const written = [...p.steps.flatMap((s) => rows.get(s.id) ?? []), ...filed].sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity)).find((r) => r.purpose)?.purpose;
  return {
    key: p.key,
    name: planDisplayName(p, p.note, false),
    who: {
      label: mine.length ? "あなたが決める" : (state?.label ?? "済み"),
      tone: state?.tone ?? "done",
      decide: mine.length > 0,
    },
    stuck: stuck && { id: stuck.id, seq: stuck.seq, title: bare(stuck.title) },
    purpose: p.note?.purpose || (parent ? purposeLines([parent]).get(parent.id) : undefined) || written || null,
    decided: decided
      ? { ...decided[1], seq: rowOf(decided[0])?.seq ?? null, old: maybeOld(all.filter((id) => rowOf(id)?.assigneeType === "ai"), decided[1].at) }
      : null,
    next: row ? { text: nextOf(row, c.nightFrom) ?? bare(row.title), id: row.id, seq: row.seq } : null,
    leaves: [...(yours(parent) ? [parent!] : []), ...open].map((r) => ({ id: r.id, seq: r.seq, title: bare(r.title), ...stateOf(r) })),
    done: p.done,
    links: c.links.get(p.key) ?? [],
    paths: pathsWith(all.flatMap((id) => rowOf(id)?.seq ?? []), c.paths),
  };
}

/** 計画ごとの、片付けた段(親子の子と、題名の頭が同じ【名前】の物) */
function filedOf(plans: readonly ThemePlan[]): Map<string, TaskRow[]> {
  const out = new Map<string, TaskRow[]>();
  const parents = new Map(plans.flatMap((p) => (p.parentId ? [[p.parentId, p.key] as const] : [])));
  const labels = new Map(plans.flatMap((p) => (p.kind === "label" ? [[p.title, p.key] as const] : [])));
  if (parents.size + labels.size === 0) return out;
  const found = getDb()
    .select()
    .from(tasks)
    .where(and(eq(tasks.status, "archived"), or(parents.size ? inArray(tasks.parentId, [...parents.keys()]) : undefined, labels.size ? like(tasks.title, "【%") : undefined)))
    .all();
  for (const r of found) {
    const key = (r.parentId && parents.get(r.parentId)) || labels.get(planLabel(r.title) ?? "");
    if (key) out.set(key, [...(out.get(key) ?? []), r]);
  }
  return out;
}

export function mindMap(settings?: FrameSettings): MapTheme[] {
  const themes = themeOverview(settings);
  const plans = themes.flatMap((t) => t.plans);
  const want = [...new Set([...plans.flatMap(ids), ...themes.flatMap((t) => t.singles.map((s) => s.id))])];
  const rows = new Map((want.length ? getDb().select().from(tasks).where(inArray(tasks.id, want)).all() : []).map((r) => [r.id, r]));
  const filed = filedOf(plans);
  const night = nightView();
  const ctx: Ctx = {
    rows,
    filed,
    links: linkLines(new Map(plans.map((p) => [p.key, new Set(ids(p))]))),
    paths: allPaths(),
    waits: openPrerequisiteMap(),
    held: night.held,
    nightFrom: night.from,
    today: todayStr(),
  };
  // 並びの場所は、片付けた段も数えて決める。最初の段を片付けても、動かない
  const place = (p: ThemePlan) => Math.min(...p.steps.map((s) => s.seq ?? Infinity), ...(filed.get(p.key) ?? []).map((r) => r.seq ?? Infinity));
  const yours = (id: string) => {
    const r = rows.get(id);
    return !!r && !ctx.held.has(id) && ["report", "question"].includes(waitingOnOf(r) ?? "");
  };
  return themes.map((t) => ({
    id: t.id,
    name: t.name,
    done: t.done,
    total: t.total,
    singles: t.singles.length,
    singlesYours: t.singles.filter((s) => yours(s.id)).length,
    branches: [...t.plans].sort((a, b) => place(a) - place(b)).map((p) => branch(p, ctx)),
  }));
}
