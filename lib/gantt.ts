/**
 * ガント(/gantt)の並べ方。タスクを「いつからいつまで」の帯にし、見ている期間に切り取る。
 * 画面に依らない計算だけを置き、テストで固定する(クライアントからも読む。DB には触れない)。
 *
 * 帯の決め方(終わっていないタスク。今日 = T):
 * - 予定日と締切がある: 予定日〜締切を実線。締切が T より前なら、その先〜T を赤で足す
 * - 締切だけ: T〜締切を点線(締切までの残り)。締切が T より前なら、締切〜T を赤
 * - 予定日だけ: 予定日に点。予定日が T より前なら、予定日〜T を橙(持ち越し)
 * - 予定日が無く時間枠だけある時は、時間枠の日を予定日として扱う
 * 終わったタスクは、予定日(無ければ完了日)〜完了日を灰色で引く
 */

export interface GanttInput {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  project: string | null;
  scheduledDate: string | null;
  dueDate: string | null;
  timeBlockStart: string | null;
  /** 完了日(端末の日付)。画面の側で completedAt から作って渡す */
  doneDate?: string | null;
  /** 終わっていない前提の番号 */
  blockedBy?: number[];
}

/** plan=予定日〜締切 lead=締切までの残り late=締切超過 carry=予定日を過ぎた持ち越し done=完了 */
export type Tone = "plan" | "lead" | "late" | "carry" | "done";

/** 期間の中の日の番号(0 が期間の初日)で持つ。clipL・clipR は期間の外へ続く印 */
export interface Segment {
  from: number;
  to: number;
  tone: Tone;
  clipL: boolean;
  clipR: boolean;
}

export interface Mark {
  at: number;
  kind: "sched" | "due" | "done";
}

export interface GanttRow<T extends GanttInput> {
  task: T;
  segments: Segment[];
  marks: Mark[];
  /** 締切を過ぎて終わっていない */
  late: boolean;
  /** 予定日を過ぎて持ち越している(締切超過ではない) */
  carried: boolean;
  /** 並べ替えの鍵。帯の左端の日付 */
  start: string;
}

export interface GanttGroup<T extends GanttInput> {
  key: string;
  label: string;
  rows: GanttRow<T>[];
}

export interface GanttPlan<T extends GanttInput> {
  days: string[];
  groups: GanttGroup<T>[];
  /** 日付の無い、終わっていないタスクの数(帯にできない) */
  undated: number;
  /** 帯が期間より後にしか無い数(次へ進むと出る) */
  later: number;
  /** 帯が期間より前にしか無い数 */
  earlier: number;
}

export type GanttGrouping = "project" | "none";

const DAY_MS = 86_400_000;
const dayNum = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY_MS);
const fromNum = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
export const addDaysUtc = (d: string, n: number) => fromNum(dayNum(d) + n);

/** その週の月曜(日曜は前の月曜) */
export function mondayOf(d: string): string {
  const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
  return addDaysUtc(d, -((wd + 6) % 7));
}

const isDone = (t: GanttInput) => t.status === "done" || t.status === "archived";
const minS = (a: string, b: string) => (a < b ? a : b);
const maxS = (a: string, b: string) => (a > b ? a : b);

interface RawSeg {
  from: string;
  to: string;
  tone: Tone;
}

/** 1件のタスクの帯と印を、期間に切る前の日付で作る。描けない(日付が無い)時は null */
function rawBar(t: GanttInput, today: string): { segs: RawSeg[]; marks: { date: string; kind: Mark["kind"] }[]; late: boolean; carried: boolean } | null {
  const s = t.scheduledDate ?? t.timeBlockStart?.slice(0, 10) ?? null;
  const d = t.dueDate;
  if (isDone(t)) {
    const c = t.doneDate ?? null;
    const end = c ?? d ?? s;
    if (!end) return null;
    const start = s ?? end;
    return {
      segs: [{ from: minS(start, end), to: maxS(start, end), tone: "done" }],
      marks: c ? [{ date: c, kind: "done" }] : [],
      late: false,
      carried: false,
    };
  }
  const marks: { date: string; kind: Mark["kind"] }[] = [];
  if (s) marks.push({ date: s, kind: "sched" });
  if (d) marks.push({ date: d, kind: "due" });
  const segs: RawSeg[] = [];
  if (s && d) {
    const lo = minS(s, d);
    const hi = maxS(s, d);
    segs.push({ from: lo, to: hi, tone: "plan" });
    if (d < today) {
      if (hi < today) segs.push({ from: addDaysUtc(hi, 1), to: today, tone: "late" });
      return { segs, marks, late: true, carried: false };
    }
    return { segs, marks, late: false, carried: false };
  }
  if (d) {
    if (d < today) return { segs: [{ from: d, to: today, tone: "late" }], marks, late: true, carried: false };
    return { segs: [{ from: today, to: d, tone: "lead" }], marks, late: false, carried: false };
  }
  if (s) {
    if (s < today) return { segs: [{ from: s, to: today, tone: "carry" }], marks, late: false, carried: true };
    return { segs: [{ from: s, to: s, tone: "plan" }], marks, late: false, carried: false };
  }
  return null;
}

/**
 * from から weeks 週ぶんの期間で、タスクを帯にして並べる。
 * 並び: 帯の左端が早い順(締切超過・持ち越しが上に来る)→ 締切 → 番号。
 * 同じまとまりの中では、前提を後続より上に置く(前提待ちの物が、待っている相手より上に出ない)
 */
export function buildGantt<T extends GanttInput>(
  tasks: T[],
  opts: { from: string; days: number; today: string; grouping: GanttGrouping }
): GanttPlan<T> {
  const { from, days: n, today, grouping } = opts;
  const days = Array.from({ length: n }, (_, i) => addDaysUtc(from, i));
  const last = days[n - 1];
  const base = dayNum(from);
  let undated = 0;
  let later = 0;
  let earlier = 0;
  const rows: GanttRow<T>[] = [];
  for (const t of tasks) {
    const bar = rawBar(t, today);
    if (!bar) {
      if (!isDone(t)) undated++;
      continue;
    }
    // 締切だけの物は、締切が期間に入った時に出す(先の締切の点線が、どの期間でも全幅を占めてしまう)
    const leadOnly = bar.segs.length === 1 && bar.segs[0].tone === "lead";
    if (leadOnly && bar.segs[0].to > last) {
      later++;
      continue;
    }
    const segments: Segment[] = [];
    for (const g of bar.segs) {
      if (g.to < from || g.from > last) continue;
      const a = dayNum(g.from) - base;
      const b = dayNum(g.to) - base;
      segments.push({ from: Math.max(0, a), to: Math.min(n - 1, b), tone: g.tone, clipL: a < 0, clipR: b > n - 1 });
    }
    if (!segments.length) {
      if (bar.segs.every((g) => g.from > last)) later++;
      else earlier++;
      continue;
    }
    const marks = bar.marks
      .filter((m) => m.date >= from && m.date <= last)
      .map((m) => ({ at: dayNum(m.date) - base, kind: m.kind }));
    const start = bar.segs.reduce((a, g) => minS(a, g.from), bar.segs[0].from);
    rows.push({ task: t, segments, marks, late: bar.late, carried: bar.carried, start });
  }

  const byKey = (a: GanttRow<T>, b: GanttRow<T>) =>
    a.start.localeCompare(b.start) ||
    (a.task.dueDate ?? "9999").localeCompare(b.task.dueDate ?? "9999") ||
    (a.task.seq ?? Infinity) - (b.task.seq ?? Infinity);

  const groupKey = (t: T) => (grouping === "project" ? t.project ?? "" : "");
  const map = new Map<string, GanttRow<T>[]>();
  for (const r of rows) map.set(groupKey(r.task), [...(map.get(groupKey(r.task)) ?? []), r]);
  const groups: GanttGroup<T>[] = [...map].map(([key, list]) => ({
    key,
    label: grouping === "none" ? "" : key || "プロジェクトなし",
    rows: prereqFirst(list.sort(byKey)),
  }));
  // まとまりは、最初の帯が早い順。プロジェクトなしは最後
  groups.sort((a, b) => Number(a.key === "") - Number(b.key === "") || a.rows[0].start.localeCompare(b.rows[0].start) || a.label.localeCompare(b.label));
  return { days, groups, undated, later, earlier };
}

/** 並びを保ったまま、前提を後続の直前に引き上げる(前提が同じまとまりにある時だけ) */
function prereqFirst<T extends GanttInput>(sorted: GanttRow<T>[]): GanttRow<T>[] {
  const bySeq = new Map<number, GanttRow<T>>();
  for (const r of sorted) if (r.task.seq != null) bySeq.set(r.task.seq, r);
  const out: GanttRow<T>[] = [];
  const placed = new Set<GanttRow<T>>();
  const visiting = new Set<GanttRow<T>>();
  const visit = (r: GanttRow<T>) => {
    if (placed.has(r) || visiting.has(r)) return;
    visiting.add(r);
    for (const seq of r.task.blockedBy ?? []) {
      const pre = bySeq.get(seq);
      if (pre) visit(pre);
    }
    visiting.delete(r);
    placed.add(r);
    out.push(r);
  };
  for (const r of sorted) visit(r);
  return out;
}
