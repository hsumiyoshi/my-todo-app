/**
 * 計画の節目(#1776)の決まり。画面(ブラウザ)からも読むので、データベースに触れない。読み書きは lib/milestones.ts
 *
 * 人間は、毎週の目標を選ぶ・書くのに手間取っていた。候補の多くは、計画の「次の段」の題名をそのまま並べた物だった。
 * 段の題名は作業の名前で、目標の文ではない。計画を作る時に「いつまでに、何ができているか」を3つから5つ決めておき、
 * 今週に当たる物をアプリが出す。日は、計画の今までの速さから直す案を出し、人間は「よい」か「違う」を押すだけにする
 */

/** 1つの計画の節目の数。多いと段の一覧と同じになり、少ないと週に当たらない */
export const MILES_MIN = 2;
export const MILES_MAX = 5;
/** 節目の文の長さ。スマホで2行まで */
export const MILE_TEXT_MAX = 40;
/** 「違う」に添える訳の長さ */
export const MILE_NOTE_MAX = 200;
/** 残りの段がこれ以上ある計画に、節目の案を頼む。少ない計画は、計画の終わりをそのまま節目にする */
export const MILES_WORTH = 3;
/** 同じ節目の案は、この日数に1回まで */
export const ASK_REST_DAYS = 7;
/** ホームの上に出す計画の数。残りは1行にたたむ */
export const TOP_PLANS = 3;
/** 済んだ段がこれより少ない計画は、速さを決められない */
export const PACE_MIN_DONE = 2;
/** 早く済んだ時に、これより短い前倒しは聞かない */
export const EARLY_MIN_DAYS = 3;
export const MILE_NO = "①②③④⑤";

const DAY = 86_400_000;
const at = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
export const daysBetween = (from: string, to: string) => Math.round((at(to) - at(from)) / DAY);
export const shiftDay = (d: string, n: number) => new Date(at(d) + n * DAY).toISOString().slice(0, 10);
export const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
/** 年をまたぐ日は、年も書く(「はじめは 1/15」がどの年か分からないため) */
export const mdFrom = (d: string, today: string) => (Math.abs(daysBetween(today, d)) > 300 ? `${d.slice(0, 4)}/${md(d)}` : md(d));

/** 節目が見る段の欄(lib/plans.ts の PlanStep の一部) */
export interface MileStep {
  id: string;
  seq: number | null;
  title: string;
  step: number;
  status: string;
  dueDate: string | null;
  scheduledDate: string | null;
}

/** 決まっている節目(データベースの1行) */
export interface Mile {
  id: string;
  pos: number;
  text: string;
  due: string;
  /** はじめに決めた日。動かしても消さない */
  firstDue: string;
  /** 外との約束の日(役所の締切など)。アプリは動かさない */
  fixed: boolean;
  /** 担当の AI が割り当てた段 */
  taskIds: string[];
  /** 動かさない段(外との約束の締切がある段) */
  fixedIds: string[];
  /** 最後に動かした日(まだなら null) */
  movedAt: string | null;
}

/** 節目と、その中の段の今の様子 */
export interface MileState extends Mile {
  steps: MileStep[];
  total: number;
  done: number;
  finished: boolean;
}

const isDone = (s: MileStep) => s.status === "done";
const dateOf = (s: MileStep): string | null => (s.dueDate ?? s.scheduledDate)?.slice(0, 10) ?? null;

/**
 * 段を節目に割り振る。AI が割り当てた物はそのまま。後から足した段は、段の日が収まる最初の節目(日が無いか、
 * どれにも収まらなければ、最後の節目)に入れる。段が1つも残っていない節目は、済んだとも遅れたとも言えないので外す
 */
export function mileStates(miles: Mile[], steps: MileStep[]): MileState[] {
  const sorted = [...miles].sort((a, b) => a.pos - b.pos);
  const owner = new Map(sorted.flatMap((m) => m.taskIds.map((t) => [t, m.id] as const)));
  const buckets = new Map<string, MileStep[]>(sorted.map((m) => [m.id, []]));
  for (const s of steps) {
    const d = dateOf(s);
    const id = owner.get(s.id) ?? ((d && sorted.find((m) => d <= m.due)) || sorted.at(-1))?.id;
    if (id) buckets.get(id)?.push(s);
  }
  return sorted
    .map((m) => {
      const list = buckets.get(m.id)!;
      const done = list.filter(isDone).length;
      return { ...m, steps: list, total: list.length, done, finished: list.length > 0 && done === list.length };
    })
    .filter((m) => m.total > 0);
}

/** 今の節目(まだ済んでいない最初の物) */
export const currentMile = (list: MileState[]): MileState | null => list.find((m) => !m.finished) ?? null;

/**
 * 計画の今までの速さ(1段に何日か)。計画の始まりから、最後に段が済んだ日までを、済んだ段の数で割る。
 * 済んだ段が少ない計画は null(速さを決められない)。0.5日〜30日に収める
 */
export function paceOf(startedAt: string | null, doneAts: string[]): number | null {
  if (!startedAt || doneAts.length < PACE_MIN_DONE) return null;
  const last = [...doneAts].sort().at(-1)!;
  const days = Math.max(1, daysBetween(startedAt, last));
  return Math.min(30, Math.max(0.5, days / doneAts.length));
}
/** 「タスク1件に約3日」。1日より短い時は「1日に約2件」 */
export function paceLabel(pace: number): string {
  if (pace < 0.75) return `1日に約${Math.round(1 / pace)}件`;
  return `タスク1件に約${Math.round(pace)}日`;
}

/** 節目の新しい日 */
export interface MileMove {
  id: string;
  /** 0始まり(①②③) */
  no: number;
  from: string;
  to: string;
}
/** 日を直す案。画面に出す文は askTexts が作る */
export interface MileAsk {
  /** late=段が締切を過ぎた / over=段の予定が節目の日より後 / early=前の節目が早く済んだ */
  kind: "late" | "over" | "early";
  mileId: string;
  no: number;
  /** 過ぎた段の数と、いちばん長く過ぎた日数(early は、早く済んだ日数) */
  lateSteps: number;
  total: number;
  days: number;
  /** 節目の日の動き(今の節目が先頭)。節目の日は変えず、段の日だけ置き直す時は空 */
  moves: MileMove[];
  /** 外との約束なので動かさない節目のうち、今の速さだと間に合わない物 */
  short: { no: number; due: string; days: number }[];
  pace: number | null;
  /** 今の節目の日が外との約束で、もう過ぎている。直せる案が無いので、知らせるだけにする */
  stuck: boolean;
}

const maxDay = (a: string, b: string) => (a > b ? a : b);
const openOf = (m: MileState) => m.steps.filter((s) => !isDone(s));
const need = (pace: number, n: number) => Math.max(1, Math.ceil(pace * n));

/** 後ろの節目を、前から順に置き直す。前の節目の新しい日から、残りの段の数だけ先へ。元の日の方が後なら、元のまま */
function cascade(list: MileState[], from: number, first: string, pace: number | null, shift: number): { moves: MileMove[]; short: MileAsk["short"] } {
  const moves: MileMove[] = [];
  const short: MileAsk["short"] = [];
  let prev = first;
  for (let i = from; i < list.length; i++) {
    const m = list[i];
    if (m.finished) continue;
    const want = maxDay(m.due, pace === null ? shiftDay(m.due, shift) : shiftDay(prev, need(pace, openOf(m).length)));
    if (m.fixed) {
      if (want > m.due) short.push({ no: m.pos, due: m.due, days: daysBetween(m.due, want) });
      prev = m.due;
      continue;
    }
    if (want !== m.due) moves.push({ id: m.id, no: m.pos, from: m.due, to: want });
    prev = want;
  }
  return { moves, short };
}

/**
 * 日を直す案を1つ作る。直す所が無ければ null。
 * - 今の節目の段が1つでも締切を過ぎたら、または節目の日を過ぎたら(late)。段の予定が節目の日より後なら(over)
 * - 新しい日は、今日から「1段の日数 × 残りの段」。速さが分からない計画は、遅れた日数だけ後ろへ
 * - 節目の日に間に合うなら、節目の日は動かさず、過ぎた段の日だけを置き直す(moves が空)
 * - 前の節目が、決めた日より3日以上早く済んだら、前倒しの案(early)
 * lastAskAt は、その節目の案に人間が前に答えた日。7日のうちは出さない
 */
export function mileAsk(list: MileState[], today: string, pace: number | null, lastAskAt: Record<string, string | null> = {}, finishedAt: Record<string, string | null> = {}): MileAsk | null {
  const i = list.findIndex((m) => !m.finished);
  if (i < 0) return null;
  const cur = list[i];
  const asked = lastAskAt[cur.id];
  if (asked && daysBetween(asked, today) < ASK_REST_DAYS) return null;
  const open = openOf(cur);
  const overdue = open.map((s) => ({ s, d: dateOf(s) })).filter((x): x is { s: MileStep; d: string } => !!x.d && x.d < today);
  const mileLate = cur.due < today;
  const base = { mileId: cur.id, no: cur.pos, total: cur.total, pace };
  if (overdue.length || mileLate) {
    const days = Math.max(...overdue.map((x) => daysBetween(x.d, today)), mileLate ? daysBetween(cur.due, today) : 0);
    const lateSteps = overdue.length;
    // 速さが分からない計画は、残りの日が段の数より多ければ間に合うと見る。足りなければ、遅れた日数だけ後ろへ
    const fits = pace === null && daysBetween(today, cur.due) >= open.length;
    const want = pace !== null ? shiftDay(today, need(pace, open.length)) : fits ? cur.due : shiftDay(cur.due, days);
    const to = maxDay(want, shiftDay(today, 1));
    if (cur.fixed) {
      if (mileLate) return { ...base, kind: "late", lateSteps, days, moves: [], short: [], stuck: true };
      const short = to > cur.due ? [{ no: cur.pos, due: cur.due, days: daysBetween(cur.due, to) }] : [];
      return { ...base, kind: "late", lateSteps, days, moves: [], short, stuck: false };
    }
    if (to <= cur.due) return { ...base, kind: "late", lateSteps, days, moves: [], short: [], stuck: false };
    const rest = cascade(list, i + 1, to, pace, daysBetween(cur.due, to));
    return { ...base, kind: "late", lateSteps, days, moves: [{ id: cur.id, no: cur.pos, from: cur.due, to }, ...rest.moves], short: rest.short, stuck: false };
  }
  // 段の予定を、人間か AI が節目の日より後へ動かしていた
  const last = open.map(dateOf).filter((d): d is string => !!d).sort().at(-1);
  if (last && last > cur.due && !cur.fixed) {
    const days = daysBetween(cur.due, last);
    const later = list.slice(i + 1).filter((m) => !m.finished && !m.fixed && m.due <= last);
    const moves = [cur, ...later].map((m) => ({ id: m.id, no: m.pos, from: m.due, to: shiftDay(m.due, days) }));
    return { ...base, kind: "over", lateSteps: open.filter((s) => (dateOf(s) ?? "") > cur.due).length, days, moves, short: [], stuck: false };
  }
  // 前の節目が早く済んだ(この7日のうちの話だけ。古い話を蒸し返さない)
  const before = list.slice(0, i).at(-1);
  const fin = before ? finishedAt[before.id]?.slice(0, 10) : null;
  if (before && fin && pace !== null && !cur.fixed && daysBetween(fin, today) < ASK_REST_DAYS) {
    const early = daysBetween(fin, before.due);
    const to = shiftDay(today, need(pace, open.length));
    if (early >= EARLY_MIN_DAYS && daysBetween(to, cur.due) >= EARLY_MIN_DAYS) {
      return { ...base, kind: "early", lateSteps: 0, days: early, moves: [{ id: cur.id, no: cur.pos, from: cur.due, to }], short: [], stuck: false };
    }
  }
  return null;
}

/** 案の文。画面とテストで同じ物を使う */
export function askTexts(a: MileAsk, today: string): { late: string; question: string | null; note: string | null; yes: string } {
  const no = MILE_NO[a.no];
  const late =
    a.kind === "early"
      ? `前の節目が、${a.days}日早く済みました`
      : a.kind === "over"
        ? `タスク${a.total}件のうち${a.lateSteps}件の予定が、${no}の日より後です`
        : a.lateSteps > 0
          ? `タスク${a.total}件のうち${a.lateSteps}件が、締切を${a.days}日過ぎています`
          : `${no}の日を、${a.days}日過ぎています`;
  const shortNote = a.short.map((s) => `${MILE_NO[s.no]}の ${mdFrom(s.due, today)} は、外との約束の日なので動かしません。今の速さだと、${s.days}日足りません。`).join("");
  if (a.stuck) return { late, question: null, note: `${no}は、外との約束の日です。アプリは日を動かしません。担当の AI か相手と、どうするかを決めてください`, yes: "" };
  const [first, ...rest] = a.moves;
  if (!first) return { late, question: a.short.length ? "過ぎたタスクの日だけ、置き直しますか" : `${no}の日には、間に合いそうです。過ぎたタスクの日だけ、置き直しますか`, note: shortNote || null, yes: "よい" };
  const pace = a.kind === "over" ? "" : a.pace === null ? "済んだタスクがまだ少ないので、遅れた日数だけ後ろへ動かします。" : `この計画は、今まで${paceLabel(a.pace)}かかっています。`;
  const tail = rest.length ? `後ろも動き、${rest.map((m) => `${MILE_NO[m.no]}は ${mdFrom(m.to, today)}`).join("、")} になります。` : "";
  const verb = a.kind === "early" ? "早めますか" : "動かしますか";
  return { late, question: `${no}の日を、${mdFrom(first.from, today)} から ${mdFrom(first.to, today)} に${verb}`, note: `${pace}${tail}${shortNote}` || null, yes: "よい" };
}

/** 「よい」の後の、段1つの新しい日 */
export interface StepMove {
  id: string;
  dueDate?: string;
  scheduledDate?: string;
}

/**
 * 「よい」を押した時の、段の新しい日。
 * - 今の節目の段: 過ぎた段を、今日の次の日から節目の新しい日までに、締切の順に並べ直す。まだ過ぎていない段は、節目の日を超える分だけ直す
 * - 後ろの節目の段: 節目と同じ日数だけ動かす
 * - 日の無い段・済んだ段・外との約束の段は動かさない
 * - 作業中の段と、報告や返事を待つ段は、締切だけを動かす。予定日を先へ動かすと、作業中が解けてしまう
 */
export function stepMoves(list: MileState[], ask: MileAsk, today: string): StepMove[] {
  const out: StepMove[] = [];
  const movesOf = new Map(ask.moves.map((m) => [m.id, m]));
  for (const m of list) {
    if (m.finished) continue;
    const mv = movesOf.get(m.id);
    const isCur = m.id === ask.mileId;
    if (!isCur && !mv) continue;
    const open = openOf(m).filter((s) => dateOf(s) && !m.fixedIds.includes(s.id));
    if (isCur && ask.kind !== "early") {
      const end = maxDay(mv?.to ?? m.due, shiftDay(today, 1));
      const late = open.filter((s) => dateOf(s)! < today).sort((a, b) => dateOf(a)!.localeCompare(dateOf(b)!) || a.step - b.step);
      const span = daysBetween(today, end);
      late.forEach((s, k) => out.push(put(s, shiftDay(today, Math.max(1, Math.round((span * (k + 1)) / late.length))), today)));
      continue;
    }
    const shift = mv ? daysBetween(mv.from, mv.to) : 0;
    if (shift === 0) continue;
    for (const s of open) out.push(put(s, maxDay(shiftDay(dateOf(s)!, shift), today), today));
  }
  return out;
}
/** 段の締切を to にし、予定日も同じ日数だけ動かす(今日より前には置かない)。締切の無い段は、予定日だけ */
function put(s: MileStep, to: string, today: string): StepMove {
  const out: StepMove = { id: s.id };
  if (s.dueDate) out.dueDate = to;
  if (s.scheduledDate && (s.status === "todo" || s.status === "backlog" || s.status === "inbox")) {
    const gap = s.dueDate ? Math.max(0, daysBetween(s.scheduledDate, s.dueDate)) : 0;
    out.scheduledDate = maxDay(shiftDay(to, -gap), today);
  }
  return out;
}

// ---- ホームの「今週の目標」 ----

/** カードに出す計画1つ */
export interface WeekPlan {
  key: string;
  name: string;
  /** 計画のテーマ(#1483)。どのテーマにも入らなければ null */
  theme: string | null;
  /** mile=節目 / steps=節目がまだ無いので、今週の段から仮に出す / end=残りが少ないので、計画の終わりを出す */
  kind: "mile" | "steps" | "end";
  mile: { id: string; no: number; text: string; due: string; total: number; done: number } | null;
  /** その次の節目(2つまで) */
  after: { no: number; due: string }[];
  /** 仮に出す、今週の段(予定日か締切が今週までの物) */
  steps: { id: string; title: string; date: string }[];
  end: { text: string; due: string | null; left: number } | null;
  ask: MileAsk | null;
  /** 人間の答えを待つ節目の案がある */
  draft: boolean;
  /** この計画の日程を開けるか(節目が決まっている) */
  schedule: boolean;
  /** 今週に当たるか。hit=節目の日(か、仮の段)が今週まで / moves=今週の日付の段がある / none=動かない */
  week: "hit" | "moves" | "none";
  /** 今週に当たる物が無い計画の、次の日付 */
  nextDate: string | null;
  /** あなたの答えを待つ段がある(報告・質問) */
  yours: boolean;
}

/** 上に出す計画の順。節目が今週に当たる物 → 案がある物 → あなたの番がある物 → 今週に段がある物 → 日の近い物 */
export function weekOrder(plans: WeekPlan[]): { top: WeekPlan[]; moving: WeekPlan[]; still: WeekPlan[] } {
  const rank = (p: WeekPlan) => (p.week === "hit" ? (p.kind === "mile" ? 0 : 1) : p.ask ? 1 : p.yours ? 2 : p.week === "moves" ? 3 : 9);
  const day = (p: WeekPlan) => p.mile?.due ?? p.steps[0]?.date ?? p.end?.due ?? p.nextDate ?? "9999";
  const sorted = [...plans].sort((a, b) => rank(a) - rank(b) || day(a).localeCompare(day(b)) || a.name.localeCompare(b.name));
  const live = sorted.filter((p) => rank(p) < 9);
  return { top: live.slice(0, TOP_PLANS), moving: live.slice(TOP_PLANS), still: sorted.filter((p) => rank(p) === 9) };
}

/** 今週に当たる節目(仮の段と、計画の終わりは入れない) */
const hitMiles = (plans: WeekPlan[]) => plans.flatMap((p) => (p.week === "hit" && p.kind === "mile" && p.mile ? [{ text: p.mile.text, due: p.mile.due }] : []));

/** ほかの画面の上の1行に出す文。今週に当たる節目が無い週は空(行を出さない) */
export const weekLine = (plans: WeekPlan[]): string => hitMiles(plans).map((m) => `${m.text}(${md(m.due)})`).join(" ・ ");

/** 1行にたたんだカードの文。節目が無い間は、仮に出している段の数を書く */
export function weekSummary(plans: WeekPlan[]): string {
  const line = weekLine(plans);
  if (line) return `今週: ${line}`;
  const steps = plans.reduce((n, p) => n + (p.kind === "steps" ? p.steps.length : 0), 0);
  return steps ? `今週のタスク${steps}件` : "今週に当たる節目はありません";
}

/** 人間の答えを待つ案がある計画(節目の案と、日を直す案)。たたんだ1行に、数を札で出す */
export const asksOf = (plans: WeekPlan[]): WeekPlan[] => plans.filter((p) => p.draft || (p.ask && !p.ask.stuck));

/** たたんだ計画の、名前の下の1行 */
export function smallLine(p: WeekPlan): string {
  if (p.kind === "mile" && p.mile) return `${MILE_NO[p.mile.no]} ${p.mile.text}(${md(p.mile.due)} まで)`;
  if (p.week === "none") return p.nextDate ? `次は ${md(p.nextDate)}` : "日付の付いたタスクはありません";
  if (p.kind === "end" && p.end) return `${p.end.text}${p.end.due ? `(${md(p.end.due)} まで)` : ""}`;
  if (p.steps.length) return `${p.steps[0].title}(${md(p.steps[0].date)})${p.steps.length > 1 ? ` ほか${p.steps.length - 1}つ` : ""}`;
  return "AI が作業中";
}

// ---- 計画の日程 ----

/** 日付の目盛り。始まりの日と、月の1日。隣の目盛りと近すぎる物(全体の12%より近い)は出さない */
export function monthTicks(start: string, end: string): string[] {
  const gap = daysBetween(start, end) * 0.12;
  const out = [start];
  let y = Number(start.slice(0, 4));
  let m = Number(start.slice(5, 7));
  for (;;) {
    if (++m > 12) {
      m = 1;
      y++;
    }
    const d = `${y}-${String(m).padStart(2, "0")}-01`;
    if (d > end) return out;
    if (daysBetween(out.at(-1)!, d) >= gap) out.push(d);
  }
}

/** 節目の棒の始まりと終わり。前の節目の日(済んでいれば、済んだ日)から、この節目の日まで */
export function segOf(miles: { due: string; finished: boolean; doneOn: string | null }[], i: number, start: string): { from: string; to: string } {
  const endOf = (m: (typeof miles)[number]) => (m.finished && m.doneOn ? m.doneOn : m.due);
  const to = endOf(miles[i]);
  const from = i === 0 ? start : endOf(miles[i - 1]);
  return { from: from < to ? from : to, to };
}
