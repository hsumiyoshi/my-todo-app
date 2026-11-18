import { planLabel } from "./planLabel";
import { isWaitingOn } from "./place";
import { inSpan } from "./span";

/**
 * 今日の3つ(#730)。毎朝、アプリが出す案を押して選び、「これでいく」で1日の3つを決める。
 * 人間は「今日のはじめ・週次レビューが機能していない」と書いた。開く習慣が無い・書く欄が書きにくい・
 * 「これでいく」という気持ちにならない・長い目標と日々がつながらない、の4つ。
 * 決める場所を、いつも開くホームとAI画面の一番上に移し、書かずに押すだけにする。
 * 夜(22時〜翌4時)は「今日をしめる」に変わる。月曜は「今週の目標」、年に1回「今年の目標」を決める。
 * ここは DB を読まない(画面とサーバーの両方で使う)
 */

/** 夜の「今日をしめる」を出す時刻。人間は「仕事のあと、夜の作業を終えてから確かめるので、早くても22時」と答えた */
export const EVENING_FROM = 22;
/** 夜はこの時刻まで。0時を過ぎても、4時までは前の日をしめる */
export const NIGHT_UNTIL = 4;
/** 3つ */
export const PICKS = 3;
/** 「替える」で出す候補の数 */
export const MORE = 9;

const ymd = (d: Date) => d.toLocaleDateString("sv-SE");
export const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return ymd(d);
};
const dow = (date: string) => new Date(`${date}T00:00:00`).getDay();

/** 今の日付と、夜かどうか。4時より前は前の日として扱う(夜ふかしの0時過ぎに、その日をしめられるように) */
export function dayOf(now: Date): { date: string; evening: boolean } {
  const h = now.getHours();
  if (h < NIGHT_UNTIL) return { date: addDays(ymd(now), -1), evening: true };
  return { date: ymd(now), evening: h >= EVENING_FROM };
}

/** その日を含む週の月曜(今週の目標の区切り。月曜の朝に決めるため、月曜始まり) */
export function weekOf(date: string): string {
  return addDays(date, -((dow(date) + 6) % 7));
}

/** 「今週中」に送る日。その週の日曜。日曜の夜は、次の週の日曜(「来週中」) */
export function weekEndFor(date: string): string {
  const sunday = addDays(weekOf(date), 6);
  return sunday === date ? addDays(date, 7) : sunday;
}

/** 案に使う項目だけ(サーバーの Task と画面の ApiTask の両方が渡せる) */
export interface ThreeTask {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  assigneeType: string;
  waitingFor: string | null;
  dueDate: string | null;
  scheduledDate: string | null;
  timeBlockStart: string | null;
  priority: number | null;
  createdAt: string;
  reportedAt?: string | null;
  /** 期間の印(#737) */
  span?: boolean | null;
}

/** 今週・今年の目標。テーマ(時間の枠の設定のテーマ)ごとに1つ */
export interface Goal {
  kind: "week" | "year";
  /** 週は月曜の日付、年は "2026" */
  period: string;
  category: string;
  text: string;
  /** 元にしたタスク(あれば)。その計画の段も、目標につながる物と見る */
  taskId: string | null;
  plan: string | null;
}

/** 3つの1つ。タスクか、夜に書き出した1行(選ぶとタスクになる) */
export interface ThreePick {
  taskId: string | null;
  title: string;
  /** なぜ案に入ったか(「締切 11/20」「昨日の残り」など) */
  reason: string;
  category: string | null;
  /** 今週の目標につながる */
  goal: boolean;
}

/** 自分が動く物だけ。AIの担当・他者待ち・AIの報告待ちは、ほかの所で扱う */
const mine = (t: ThreeTask) =>
  t.assigneeType !== "ai" && !isWaitingOn(t) && !(t.status === "doing" && t.reportedAt) && (t.status === "todo" || t.status === "doing");

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** 目標につながるか。元にしたタスクそのもの、か、同じ計画(題名の頭の【】)の段 */
export function linksGoal(t: Pick<ThreeTask, "id" | "title">, goals: Goal[]): Goal | null {
  const plan = planLabel(t.title);
  return goals.find((g) => g.taskId === t.id || (g.plan !== null && plan !== null && g.plan === plan)) ?? null;
}

/**
 * 案に入れる理由と順位。小さいほど先。案に入れない物は null。
 * 提案の順: 締切が近い物 → 今日の予定 → 昨日の残り → 今週の目標につながる物 → 作業中 → 優先度の高い物
 */
export function rankOf(t: ThreeTask, date: string, leftover: Set<string>, goals: Goal[]): { rank: number; reason: string } | null {
  if (t.dueDate && t.dueDate <= addDays(date, 3)) {
    return { rank: 0, reason: t.dueDate < date ? `締切超過 ${md(t.dueDate)}` : t.dueDate === date ? "締切 今日" : `締切 ${md(t.dueDate)}` };
  }
  if (t.timeBlockStart?.startsWith(date)) return { rank: 1, reason: `今日 ${t.timeBlockStart.slice(11, 16).replace(/^0/, "")}` };
  // 期間の印(#737)のある物は、期間の間は「今日の予定」にしない(毎朝の案を埋めないように)
  if (inSpan(t, date)) return { rank: 6, reason: `期間中 〜${md(t.dueDate!)}` };
  if (t.scheduledDate && t.scheduledDate <= date) return { rank: 1, reason: t.scheduledDate === date ? "今日の予定" : `予定 ${md(t.scheduledDate)} から` };
  if (leftover.has(t.id)) return { rank: 2, reason: "昨日の残り" };
  if (linksGoal(t, goals)) return { rank: 3, reason: "今週の目標" };
  if (t.status === "doing") return { rank: 4, reason: "作業中" };
  if (t.priority !== null && t.priority <= 1) return { rank: 5, reason: `優先度 P${t.priority}` };
  if (t.dueDate && t.dueDate <= addDays(date, 7)) return { rank: 6, reason: `締切 ${md(t.dueDate)}` };
  return null;
}

/**
 * 朝の案。上の3つが案で、残りは「替える」の候補(タスクは9件まで)。夜に書き出した行は、タスクの後に、全部を候補として足す。
 * 同じ順位の中は、締切の近い順 → 優先度 → 古い順
 */
export function suggest(
  tasks: ThreeTask[],
  ctx: { date: string; leftover: string[]; weekGoals: Goal[]; dumps: string[]; categoryOf: (t: ThreeTask) => string | null }
): { picks: ThreePick[]; more: ThreePick[] } {
  const leftover = new Set(ctx.leftover);
  const ranked = tasks
    .filter(mine)
    .map((t) => ({ t, r: rankOf(t, ctx.date, leftover, ctx.weekGoals) }))
    .filter((x): x is { t: ThreeTask; r: { rank: number; reason: string } } => x.r !== null)
    .sort(
      (a, b) =>
        a.r.rank - b.r.rank ||
        (a.t.dueDate ?? "9999").localeCompare(b.t.dueDate ?? "9999") ||
        (a.t.priority ?? 9) - (b.t.priority ?? 9) ||
        a.t.createdAt.localeCompare(b.t.createdAt)
    )
    .map(
      ({ t, r }): ThreePick => ({ taskId: t.id, title: t.title, reason: r.reason, category: ctx.categoryOf(t), goal: !!linksGoal(t, ctx.weekGoals) })
    );
  const dumps = ctx.dumps
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d): ThreePick => ({ taskId: null, title: d, reason: "夜に書き出した", category: null, goal: false }));
  const all = [...ranked, ...dumps];
  // 書き出した行は、タスクが多くても候補から落とさない(夜に書いた物が、次の朝に見えるように)
  const rest = all.slice(PICKS);
  return { picks: all.slice(0, PICKS), more: [...rest.filter((p) => p.taskId).slice(0, MORE), ...rest.filter((p) => !p.taskId)] };
}

/** 夜に残った物の行き先 */
export type Move = "tomorrow" | "week" | "drop";

/** 行き先ごとの変え方。やめる物は Backlog(いつか)へ戻し、日付を外す(消さない) */
export function movePatch(to: Move, date: string): { scheduledDate?: string | null; status?: string } {
  if (to === "tomorrow") return { scheduledDate: addDays(date, 1) };
  if (to === "week") return { scheduledDate: weekEndFor(date) };
  return { status: "backlog", scheduledDate: null };
}

/** 「今週中」の札の言葉。日曜の夜は来週になる */
export const weekLabel = (date: string) => (dow(date) === 0 ? "来週中" : "今週中");

/** 1日の記録(1日1件) */
export interface DayPlan {
  date: string;
  picks: ThreePick[];
  decidedAt: string | null;
  closedAt: string | null;
  /** 夜に書き出した行(次の朝の案に入る)。夜の気分は、記録庫の気分(#497)に残す */
  dumps: string[];
}

/** 先週の結果(月曜のカードに出す)。決めた日数・3つのうち終えた数・テーマごとに終えた数・目標につながる物を入れた日数 */
export interface WeekResult {
  days: number;
  picked: number;
  done: number;
  goalDays: number;
  byCategory: Record<string, number>;
}

export function weekResult(plans: DayPlan[], doneIds: Set<string>): WeekResult {
  const out: WeekResult = { days: 0, picked: 0, done: 0, goalDays: 0, byCategory: {} };
  for (const p of plans) {
    if (!p.decidedAt) continue;
    out.days++;
    if (p.picks.some((x) => x.goal)) out.goalDays++;
    for (const x of p.picks) {
      out.picked++;
      if (x.taskId && doneIds.has(x.taskId)) {
        out.done++;
        if (x.category) out.byCategory[x.category] = (out.byCategory[x.category] ?? 0) + 1;
      }
    }
  }
  return out;
}
