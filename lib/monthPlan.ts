import { FILL_DEFAULT_MIN, FILL_SNAP_MIN } from "./fillGaps";
import { bandsOn, type FrameSettings } from "./frameRules";
import { rankTurns } from "./turnRank";
import { EVENING_FROM_MIN, EVENING_UNTIL_MIN } from "./evening/rules";

/**
 * 1か月の下書き(#1228)。開いているタスクを、テーマの枠(#640)の空き時間へ、約1か月先まで並べる。
 * 人間は「秘書のように時間を割り振ってほしい」と書き、AI でなくアプリが決まりで組む案を選んだ。
 * 決まりは4つ(人間が決めた)。
 * 1. 日付や時刻が決まっている物は動かさない(先の時刻の予定は、空きから引く)
 * 2. 予定日だけある物は、その日の空きに入れる
 * 3. 期限のある物は、期限より前のどこかに入れる
 * 4. ほかは、計画にそって入れる(今週の目標 → 今年の目標 → 依存図のやる順)
 * 今日の夜(20:00〜23:45)は、秘書が付けた今夜の順番(#1759)があれば、その順で先に入れる(決まりの 1 だけは変えない)
 * 下書きはタスクを変えない。人間が日ごとに確定した時に、時刻を書く(#346 の placeBlocks)。
 * ここは台帳を読まない(画面・サーバー・テストから使う)
 */

/** 組む日数(今日を含む) */
export const PLAN_DAYS = 30;
/** 受け口で受ける日数の上限 */
export const PLAN_MAX_DAYS = 31;

/** 組むのに使う項目 */
export interface PlanTask {
  id: string;
  seq: number | null;
  title: string;
  status: "todo" | "doing";
  dueDate: string | null;
  scheduledDate: string | null;
  priority: number | null;
  /** これが終わるのを待っている、終わっていないタスクの数(やる順に使う) */
  waiting: number;
  estimateMin: number | null;
  /** テーマ(categoryOf の結果)。null は、どのテーマにも入らない */
  categoryId: string | null;
  /** 今週の目標・今年の目標につながるか */
  goal: "week" | "year" | null;
  /** 今日にだけ入れる物。担当が AI で、次に人間の手が要る物(#1759)。先の日に置くと、AI の作業中が解ける */
  todayOnly?: boolean;
}

/** 埋まっている時間。date の 0時からの分 */
export interface PlanBusy {
  date: string;
  startMin: number;
  endMin: number;
}

/** なぜその日に入れたか。evening=今夜の順番(#1759)、scheduled=予定日、due=期限の前、goal=目標、plan=やる順 */
export type PlanWhy = "evening" | "scheduled" | "due" | "goal" | "plan";

export interface PlanDraft {
  taskId: string;
  date: string;
  startMin: number;
  endMin: number;
  why: PlanWhy;
}

/** 入らなかった訳。waiting_other と reply_ai は、組む前に外した物(#1759) */
export type UnplacedReason = "date_full" | "before_due" | "month_full" | "too_long" | "no_slot" | "today_full" | "waiting_other" | "reply_ai";

export interface PlanUnplaced {
  taskId: string;
  reason: UnplacedReason;
}

export interface PlanInput {
  tasks: PlanTask[];
  busy: PlanBusy[];
  settings: FrameSettings;
  /** 今夜の順番(#1759)の、手を動かす物。やる順 */
  tonight?: { id: string; minutes: number }[];
  /** 見ている人の今日(YYYY-MM-DD) */
  today: string;
  /** 今の時刻(0時からの分)。今日は、これより前に置かない */
  nowMin: number;
  /** 組む日数。既定は PLAN_DAYS */
  days?: number;
}

export interface PlanResult {
  drafts: PlanDraft[];
  unplaced: PlanUnplaced[];
}

/** 画面と受付に出すための、タスクの項目(GET /api/plan が添える) */
export interface PlanTaskInfo {
  seq: number | null;
  title: string;
  categoryId: string | null;
  dueDate: string | null;
  scheduledDate: string | null;
  goal: "week" | "year" | null;
}
export type MonthPlanDraft = PlanDraft & PlanTaskInfo;
export type MonthPlanUnplaced = PlanUnplaced & PlanTaskInfo;

/** GET /api/plan の返事 */
export interface MonthPlan {
  today: string;
  days: number;
  drafts: MonthPlanDraft[];
  unplaced: MonthPlanUnplaced[];
}

/** 入らなかった訳を、人間に見せる言葉にする */
export const UNPLACED_LABELS: Record<UnplacedReason, string> = {
  date_full: "その日の枠に空きが無い",
  before_due: "期限までに空きが無い",
  month_full: "1か月の枠に入らない",
  too_long: "長すぎて枠に入らない",
  no_slot: "テーマの枠が無い",
  today_full: "今日の枠に空きが無い",
  waiting_other: "相手の返事を待っている",
  reply_ai: "AI に答えると進む",
};

const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** 下書きの訳を、短い札にする(今夜の順番 / 予定日 / 期限 12/12 / 今週の目標 / 今年の目標 / 計画) */
export function whyLabel(why: PlanWhy, task: { dueDate: string | null; goal?: "week" | "year" | null }): string {
  if (why === "evening") return "今夜の順番";
  if (why === "scheduled") return "予定日";
  if (why === "due") return task.dueDate ? `期限 ${md(task.dueDate)}` : "期限";
  if (why === "goal") return task.goal === "year" ? "今年の目標" : "今週の目標";
  return "計画";
}

/** 日付を n 日ずらす(時刻帯によらないよう、UTC で数える) */
export function planAddDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const snapUp = (m: number) => Math.ceil(m / FILL_SNAP_MIN) * FILL_SNAP_MIN;
const lengthOf = (t: PlanTask) => (t.estimateMin && t.estimateMin > 0 ? t.estimateMin : FILL_DEFAULT_MIN);
const pr = (t: PlanTask) => t.priority ?? 9;
const sq = (t: PlanTask) => t.seq ?? Number.MAX_SAFE_INTEGER;

type Span = [number, number];

/** 重なる・接する時間をまとめる(同じテーマの枠が続いていれば、長い物も入れられるように) */
function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** spans から、埋まっている時間を引いた残り */
function subtract(spans: Span[], taken: Span[]): Span[] {
  let gaps = spans;
  for (const [bs, be] of taken) {
    gaps = gaps.flatMap(([gs, ge]): Span[] =>
      be <= gs || bs >= ge ? [[gs, ge]] : ([[gs, Math.min(bs, ge)], [Math.max(be, gs), ge]] as Span[]).filter(([s, e]) => e > s)
    );
  }
  return gaps.sort((a, b) => a[0] - b[0]);
}

/**
 * 1か月の下書きを組む。同じ入力からは、いつも同じ下書きを返す。
 * - 使える時間は、テーマの枠だけ。タスクは、自分のテーマの枠に入れる。
 *   テーマが無いか、そのテーマに枠が1つも無ければ、「その他」(restId)の枠に入れる。それも無ければ入れない
 * - 空き = 枠 − 埋まっている時間 − 先に入れた下書き。始まりは15分刻みに切り上げる。今日は今より前に置かない
 * - 長さは見積もり(無ければ60分)。そのテーマのどの枠より長い物は入れない
 * - 入れる順: 予定日のある物 → 期限のある物(期限の早い順) → ほか(今週の目標 → 今年の目標 → やる順)
 * - 今夜の順番(tonight)は、いちばん先に、今日の 20:00〜23:45 へ、枠によらず上から入れる。入らない物は、下の決まりで入れ直す
 * - 作業中は今日にだけ入れる。先の日に時刻を置くと、作業中が解けるため(#275)
 * - 予定日が組む日より先の物は、まだ組まない(入らない物にも数えない)
 */
export function planMonth(input: PlanInput): PlanResult {
  const { settings, today, nowMin } = input;
  const count = Math.max(1, Math.floor(input.days ?? PLAN_DAYS));
  const days = Array.from({ length: count }, (_, i) => planAddDays(today, i));
  const last = days[days.length - 1];

  // テーマごと・曜日ごとの枠(まとめた物)
  const windows = new Map<string, Span[][]>();
  const windowsOf = (cat: string): Span[][] => {
    let w = windows.get(cat);
    if (!w) {
      w = Array.from({ length: 7 }, (_, wd) =>
        merge(bandsOn(settings, wd).filter((b) => b.categoryId === cat).map((b) => [b.startMin, b.endMin] as Span))
      );
      windows.set(cat, w);
    }
    return w;
  };
  const hasSlot = (cat: string | null): cat is string => cat !== null && windowsOf(cat).some((d) => d.length > 0);
  const longest = (cat: string) => Math.max(0, ...windowsOf(cat).flat().map(([s, e]) => e - s));
  const slotCategory = (t: PlanTask): string | null => (hasSlot(t.categoryId) ? t.categoryId : hasSlot(settings.restId) ? settings.restId : null);

  // 埋まっている時間(組む日の物だけ)。入れた下書きも、ここへ足す
  const taken = new Map<string, Span[]>(days.map((d) => [d, []]));
  for (const b of input.busy) {
    if (b.endMin > b.startMin) taken.get(b.date)?.push([b.startMin, b.endMin]);
  }

  /** その日の、そのテーマの空きの、いちばん早い始まり。入らなければ null */
  const fitOn = (date: string, cat: string, dur: number): number | null => {
    const start = date === today ? nowMin : 0;
    const free = subtract(
      windowsOf(cat)[weekdayOf(date)].map(([s, e]) => [Math.max(s, start), e] as Span).filter(([s, e]) => e > s),
      taken.get(date) ?? []
    );
    for (const [gs, ge] of free) {
      const s = snapUp(gs);
      if (s + dur <= ge) return s;
    }
    return null;
  };

  const drafts: PlanDraft[] = [];
  const unplaced: PlanUnplaced[] = [];
  /** 候補の日の中で、いちばん早い空きに入れる。入らなければ、訳を残す */
  const place = (t: PlanTask, dates: string[], why: PlanWhy, miss: UnplacedReason) => {
    const cat = slotCategory(t);
    if (cat === null) return void unplaced.push({ taskId: t.id, reason: "no_slot" });
    const dur = lengthOf(t);
    if (dur > longest(cat)) return void unplaced.push({ taskId: t.id, reason: "too_long" });
    // 作業中は今日だけ
    for (const date of t.status === "doing" || t.todayOnly ? dates.filter((d) => d === today) : dates) {
      const s = fitOn(date, cat, dur);
      if (s === null) continue;
      drafts.push({ taskId: t.id, date, startMin: s, endMin: s + dur, why });
      taken.get(date)!.push([s, s + dur]);
      return;
    }
    unplaced.push({ taskId: t.id, reason: t.todayOnly ? "today_full" : miss });
  };

  // 0. 今夜の順番(#1759)。1つ前の物の後ろにだけ置く(順番が入れ替わらないように)
  const byId = new Map(input.tasks.map((t) => [t.id, t]));
  const placed = new Set<string>();
  let from = Math.max(nowMin, EVENING_FROM_MIN);
  for (const { id, minutes } of input.tonight ?? []) {
    if (!byId.has(id) || placed.has(id)) continue;
    const gap = subtract([[from, EVENING_UNTIL_MIN]], taken.get(today)!).find(([s, e]) => snapUp(s) + minutes <= e);
    if (!gap) continue;
    const s = snapUp(gap[0]);
    drafts.push({ taskId: id, date: today, startMin: s, endMin: s + minutes, why: "evening" });
    taken.get(today)!.push([s, s + minutes]);
    placed.add(id);
    from = s + minutes;
  }

  // 入力の並びに左右されないよう、番号の順にそろえてから分ける
  const all = input.tasks.filter((t) => !placed.has(t.id)).sort((a, b) => sq(a) - sq(b) || a.id.localeCompare(b.id));

  // 1. 予定日のある物。過ぎた予定日(やり残し)は今日にする。その日だけに入れる
  const scheduled = all
    .filter((t) => !!t.scheduledDate)
    .map((t) => ({ t, day: t.scheduledDate!.slice(0, 10) < today ? today : t.scheduledDate!.slice(0, 10) }))
    .filter(({ day }) => day <= last)
    .sort((a, b) => a.day.localeCompare(b.day) || pr(a.t) - pr(b.t) || sq(a.t) - sq(b.t));
  for (const { t, day } of scheduled) place(t, [day], "scheduled", "date_full");

  // 2. 期限のある物(予定日の無い物)。期限の早い順に、今日から期限までの、いちばん早い空きへ。期限を過ぎた物は今日だけ
  const dated = all
    .filter((t) => !t.scheduledDate && !!t.dueDate)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!) || pr(a) - pr(b) || sq(a) - sq(b));
  for (const t of dated) {
    const due = t.dueDate!.slice(0, 10);
    place(t, due < today ? [today] : days.filter((d) => d <= due), "due", due > last ? "month_full" : "before_due");
  }

  // 3. ほか。今週の目標 → 今年の目標 → 依存図のやる順(#637)
  const rest = all.filter((t) => !t.scheduledDate && !t.dueDate);
  const turn = new Map(rankTurns(rest, today).map(({ node }, i) => [node.id, i]));
  const goalRank = (t: PlanTask) => (t.goal === "week" ? 0 : t.goal === "year" ? 1 : 2);
  const ordered = [...rest].sort((a, b) => goalRank(a) - goalRank(b) || turn.get(a.id)! - turn.get(b.id)! || sq(a) - sq(b));
  for (const t of ordered) place(t, days, t.goal ? "goal" : "plan", "month_full");

  drafts.sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin);
  return { drafts, unplaced };
}
