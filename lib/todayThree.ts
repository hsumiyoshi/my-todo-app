import { planLabel } from "./planLabel";
import { isWaitingOn } from "./place";
import { inSpan } from "./span";

/**
 * 今日の3つ(#730)。毎朝、アプリが出す案を押して選び、「これでいく」で1日の3つを決める。
 * 人間は「今日のはじめ・週次レビューが機能していない」と書いた。開く習慣が無い・書く欄が書きにくい・
 * 「これでいく」という気持ちにならない・長い目標と日々がつながらない、の4つ。
 * 決める場所を、いつも開くホームとAI画面の一番上に移し、書かずに押すだけにする。
 * 夜(22時〜翌4時)は「今日をしめる」に変わる。週の始め(日曜。夜も出す)に「今週の目標」、年に1回「今年の目標」を決める。
 * ここは DB を読まない(画面とサーバーの両方で使う)
 */

/** 夜の「今日をしめる」を出す時刻。人間は「仕事のあと、夜の作業を終えてから確かめるので、早くても22時」と答えた */
export const EVENING_FROM = 22;
/** 夜はこの時刻まで。0時を過ぎても、4時までは前の日をしめる */
export const NIGHT_UNTIL = 4;
/** 3つ */
export const PICKS = 3;
/** 「替える」で出す候補の数(理由の付いた物) */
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

/**
 * その日を含む、今週の目標の週の始め(日曜)。週は日曜〜土曜(#1164)。
 * 初めは月曜始まりで、月曜の朝に決める作りだった。人間は「月曜朝は時間なくて週の目標の設定をやってる暇がない。
 * 日曜〜土曜にして、日曜の夜に週の目標を書く運用に変えたい」と書いた
 */
export function goalWeekOf(date: string): string {
  return addDays(date, -dow(date));
}

/**
 * 「今週中」に送る日。その週の日曜。日曜の夜は、次の週の日曜(「来週中」)。
 * 仕分け・見渡しの「今週」と同じく、日曜で区切る(今週の目標の週とは別。#1164 で目標の週だけを日曜始まりにした)
 */
export function weekEndFor(date: string): string {
  const sunday = addDays(date, (7 - dow(date)) % 7);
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
  /** 一覧で人間が手で並べた順(#946。「ほかの Todo」を一覧と同じ順に出す) */
  sortOrder?: number | null;
  /** 完了した後のやり取り(#1816)の途中 */
  talk?: unknown;
}

/** 今週・今年の目標。テーマ(時間の枠の設定のテーマ)ごとに1つ */
export interface Goal {
  kind: "week" | "year";
  /** 週は日曜の日付(#1164)、年は "2026" */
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
  t.assigneeType !== "ai" && !isWaitingOn(t) && !t.talk && !(t.status === "doing" && t.reportedAt) && (t.status === "todo" || t.status === "doing");

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** 目標につながるか。元にしたタスクそのもの、か、同じ計画(題名の頭の【】)の段 */
export function linksGoal(t: Pick<ThreeTask, "id" | "title">, goals: Goal[]): Goal | null {
  const plan = planLabel(t.title);
  return goals.find((g) => g.taskId === t.id || (g.plan !== null && plan !== null && g.plan === plan)) ?? null;
}

/** 計画の次の段の理由(#878)。走っている計画の次の段で、前提が済み、自分が今すぐ始められる物 */
export const PLAN_NEXT_REASON = "計画の次のタスク";
/** 今の詰まり(#1348)の理由。人間が計画ごとに決めた、先に解く段。案のいちばん先に置く */
export const BOTTLENECK_REASON = "今の詰まり";

/**
 * 案に入れる理由と順位。小さいほど先。案に入れない物は null。
 * 提案の順: 今の詰まり(#1348) → 締切が近い物 → 今日の予定 → 昨日の残り → 今週の目標につながる物 → 計画の次の段(#878) → 作業中 → 優先度の高い物。
 * bottlenecks は、今の詰まりのタスクと、その理由の文(つついた時は「今の詰まり・止まって 3日・資料が無い」)
 */
export function rankOf(
  t: ThreeTask,
  date: string,
  leftover: Set<string>,
  goals: Goal[],
  planNext: Set<string> = new Set(),
  bottlenecks: Map<string, string> = new Map()
): { rank: number; reason: string } | null {
  const neck = bottlenecks.get(t.id);
  if (neck) return { rank: -1, reason: neck };
  if (t.dueDate && t.dueDate <= addDays(date, 3)) {
    return { rank: 0, reason: t.dueDate < date ? `締切超過 ${md(t.dueDate)}` : t.dueDate === date ? "締切 今日" : `締切 ${md(t.dueDate)}` };
  }
  if (t.timeBlockStart?.startsWith(date)) return { rank: 1, reason: `今日 ${t.timeBlockStart.slice(11, 16).replace(/^0/, "")}` };
  // 期間の印(#737)のある物は、期間の間は「今日の予定」にしない(毎朝の案を埋めないように)
  if (inSpan(t, date)) return { rank: 6, reason: `期間中 〜${md(t.dueDate!)}` };
  if (t.scheduledDate && t.scheduledDate <= date) return { rank: 1, reason: t.scheduledDate === date ? "今日の予定" : `予定 ${md(t.scheduledDate)} から` };
  if (leftover.has(t.id)) return { rank: 2, reason: "昨日の残り" };
  if (linksGoal(t, goals)) return { rank: 3, reason: "今週の目標" };
  // 日付の無い計画の段は、ほかの理由では案に出なかった。少し先を見ながら選べるよう、候補に入れる(#878)
  if (planNext.has(t.id)) return { rank: 3.5, reason: PLAN_NEXT_REASON };
  if (t.status === "doing") return { rank: 4, reason: "作業中" };
  if (t.priority !== null && t.priority <= 1) return { rank: 5, reason: `優先度 P${t.priority}` };
  if (t.dueDate && t.dueDate <= addDays(date, 7)) return { rank: 6, reason: `締切 ${md(t.dueDate)}` };
  return null;
}

/**
 * 朝の案。上の3つが案で、残りは「替える」の候補(タスクは9件まで)。夜に書き出した行(まだ選んでいない物)は、タスクの後に、全部を候補として足す。
 * 同じ順位の中は、締切の近い順 → 優先度 → 古い順。
 * rest は「ほかのタスク」(#946)。人間は「替える候補が少ない、他にもタスク登録されてると思う」と書いた。
 * 前は理由の付く物(締切・予定・作業中・優先度など)の9件までしか出さず、日付も優先度も無い Todo は、どこにも出なかった。
 * 9件から溢れた理由の付く物と、済んでいないほかのタスクを全部入れる。案の3つには使わない。
 * 差し戻しで人間は「先の日に予定したもの・Backlog・AIの担当・AIの報告待ち・Inbox も出してほしい。
 * 一覧上でも状況がわかると選びやすい・思い出しやすい」と書いた。そこで、どれも状況の札(stateOf)を付けて出す。
 * 並びは2回目の差し戻しで決めた(進んでいる途中の物 → Todo → AIの担当 → 先の予定 → Backlog → Inbox)。
 * 他者待ちは、書かれていないので入れない(ほかの人の返事が来るまで、今日は動けない)
 */
export function suggest(
  tasks: ThreeTask[],
  ctx: {
    date: string;
    leftover: string[];
    weekGoals: Goal[];
    dumps: (string | OpenDump)[];
    categoryOf: (t: ThreeTask) => string | null;
    /** 走っている計画の次の段で、自分が今すぐ始められる物(#878) */
    planNext?: string[];
    /** 今の詰まり(#1348)のタスクと、理由の文。案のいちばん先に置く */
    bottlenecks?: Record<string, string>;
  }
): { picks: ThreePick[]; more: ThreePick[]; rest: ThreePick[] } {
  const leftover = new Set(ctx.leftover);
  const planNext = new Set(ctx.planNext ?? []);
  const necks = new Map(Object.entries(ctx.bottlenecks ?? {}));
  const scored = tasks.filter(mine).map((t) => ({ t, r: rankOf(t, ctx.date, leftover, ctx.weekGoals, planNext, necks) }));
  const toPick = (t: ThreeTask, reason: string): ThreePick => ({
    taskId: t.id,
    title: t.title,
    reason,
    category: ctx.categoryOf(t),
    goal: !!linksGoal(t, ctx.weekGoals),
  });
  const ranked = scored
    .filter((x): x is { t: ThreeTask; r: { rank: number; reason: string } } => x.r !== null)
    .sort(
      (a, b) =>
        a.r.rank - b.r.rank ||
        (a.t.dueDate ?? "9999").localeCompare(b.t.dueDate ?? "9999") ||
        (a.t.priority ?? 9) - (b.t.priority ?? 9) ||
        a.t.createdAt.localeCompare(b.t.createdAt)
    )
    .map(({ t, r }) => toPick(t, r.reason));
  const rankedIds = new Set(ranked.map((p) => p.taskId));
  const others = tasks
    .filter((t) => !rankedIds.has(t.id) && !isWaitingOn(t) && t.status !== "done" && t.status !== "archived")
    .map((t) => ({ t, s: stateOf(t, ctx.date) }))
    // 状況ごとに固める(進んでいる途中の物を上に。stateOf)。同じ状況の中は、タスクの一覧と同じ順(手で並べた順 → 新しい順)
    .sort(
      (a, b) =>
        a.s.order - b.s.order ||
        (a.t.sortOrder ?? Infinity) - (b.t.sortOrder ?? Infinity) ||
        b.t.createdAt.localeCompare(a.t.createdAt)
    )
    .map(({ t, s }) => toPick(t, t.dueDate ? `${s.label}・締切 ${md(t.dueDate)}` : s.label));
  const yesterday = addDays(ctx.date, -1);
  const dumps = ctx.dumps
    .map((d) => (typeof d === "string" ? { title: d.trim(), from: yesterday } : { ...d, title: d.title.trim() }))
    .filter((d) => d.title)
    .map((d): ThreePick => ({ taskId: null, title: d.title, reason: dumpReason(d.from, yesterday), category: null, goal: false }));
  const all = [...ranked, ...dumps];
  // 書き出した行は、タスクが多くても候補から落とさない(夜に書いた物が、次の朝に見えるように)
  const after = all.slice(PICKS);
  const tasksAfter = after.filter((p) => p.taskId);
  return {
    picks: all.slice(0, PICKS),
    more: [...tasksAfter.slice(0, MORE), ...after.filter((p) => !p.taskId)],
    rest: [...tasksAfter.slice(MORE), ...others],
  };
}

/**
 * 「ほかのタスク」の状況の札と並び(#946)。小さい order ほど上。人間が差し戻しで決めた順:
 * 進んでいる途中の物(AIが作業中・AIの報告待ち・判断待ち)→ Todo → AIの担当 → 先の予定 → Backlog → Inbox。
 * 人間は「AI作業中・報告待ち・判断待ちは in progress のタスクだから、上に来ると思う」と書いた。
 * 進んでいる途中の3つは1つの塊にする(中は、タスクの一覧と同じ順)
 */
export function stateOf(t: ThreeTask, date: string): { order: number; label: string } {
  if (t.status === "doing" && t.reportedAt) return { order: 0, label: "AIの報告待ち" };
  if (t.status === "waiting") return { order: 0, label: "判断待ち" };
  if (t.assigneeType === "ai") return t.status === "doing" ? { order: 0, label: "AIが作業中" } : { order: 2, label: "AIの担当" };
  if (t.status === "inbox") return { order: 5, label: "Inbox" };
  if (t.status === "backlog") return { order: 4, label: "Backlog" };
  if (t.scheduledDate && t.scheduledDate > date) return { order: 3, label: `予定 ${md(t.scheduledDate)} から` };
  // 自分の作業中は、いつも理由(「作業中」)が付き、ここには来ない
  return { order: 1, label: "Todo" };
}

/** 夜の書き出しを、選ぶまで朝の案に残す日数(31回目)。前は次の朝だけで、選ばないと黙って消えていた */
export const DUMP_KEEP_DAYS = 30;

/** まだ選んでいない夜の書き出し。from は書き出した日(しめた日) */
export interface OpenDump {
  title: string;
  from: string;
}

const sameLine = (s: string) => s.replace(/\s+/g, " ").trim();
const dumpReason = (from: string, yesterday: string) => (from === yesterday ? "夜に書き出した" : `${md(from)} の夜に書き出した`);

/**
 * 朝の案に入れる、まだ選んでいない夜の書き出し(31回目)。
 * 前は前の夜の書き出しだけを入れていた。次の朝に選ばないと、その次の日からは二度と出ず、Inbox にも入らなかった。
 * DUMP_KEEP_DAYS 日のうちにしめた夜の書き出しを、新しい順に集める。
 * 書いた日より後の日(その日を含む)に、同じ文の物を3つに選んでいれば、選んだ(タスクにした)として外す。
 * 決め直した日の3つ(タスクにした書き出し)も、ここで外す。外さないと、選び直した時に同じタスクがもう1件できた。
 * plans は date を含む前の日々の記録で、並びは問わない
 */
export function openDumps(plans: DayPlan[], date: string): OpenDump[] {
  const from = addDays(date, -DUMP_KEEP_DAYS);
  const recent = plans.filter((p) => p.date >= from && p.date <= date).sort((a, b) => b.date.localeCompare(a.date));
  const out: OpenDump[] = [];
  const seen = new Set<string>();
  for (const p of recent) {
    if (p.date >= date || !p.closedAt) continue;
    const picked = new Set(recent.filter((q) => q.date > p.date).flatMap((q) => q.picks.map((x) => sameLine(x.title))));
    for (const d of p.dumps) {
      const key = sameLine(d);
      if (!key || seen.has(key) || picked.has(key)) continue;
      seen.add(key);
      out.push({ title: d, from: p.date });
    }
  }
  return out;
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
  /** 夜に書き出した行(選ぶまで、DUMP_KEEP_DAYS 日は朝の案に入る)。夜の気分は、記録庫の気分(#497)に残す */
  dumps: string[];
}

/** 先週の結果(週の始めのカードに出す)。決めた日数・3つのうち終えた数・テーマごとに終えた数・目標につながる物を入れた日数 */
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
