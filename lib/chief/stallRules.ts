/**
 * 止まったタスクの報告(#1754)の決まり。画面とサーバーの両方が使う(データベースに触らない)。
 *
 * 人間は、止まった物を秘書が見つけ、担当の AI と相談して、進め方を報告する仕組みを頼んだ。
 * 前(#1348)は、人間が計画の詰まりを決めるまで、何も動かなかった。今は、秘書が自分で見つけ、訳の見立てと案を付けて、朝7時に多くて3件だけ聞く。決めるのは人間のまま
 */

/** 案の種類。1件に1つだけ付ける */
export const STALL_PLANS = ["go", "split", "merge", "rest", "drop"] as const;
export type StallPlan = (typeof STALL_PLANS)[number];
export const STALL_PLAN_LABEL: Record<StallPlan, string> = {
  go: "進める",
  split: "分ける",
  merge: "合流する",
  rest: "寝かせる",
  drop: "やめる",
};
export const isStallPlan = (v: unknown): v is StallPlan => (STALL_PLANS as readonly unknown[]).includes(v);

/** 朝の報告に載せる数 */
export const STALL_SHOWN = 3;
/** 秘書の回に渡す候補の数。この中から多くて3件を選ぶ */
export const STALL_CANDIDATES = 8;

/** 拾う線(人間が見本で認めた物): 予定日を動かした回数・後ろで待つ数・動いていない日数 */
export const STALL_MOVES_MIN = 3;
export const STALL_BEHIND_MIN = 2;
export const STALL_IDLE_DAYS = 2;
/** 予定日を動かした回数を数える日数。古い延期をいつまでも数えない */
export const STALL_MOVES_DAYS = 30;

/** 答えの無いまま続けて載せたのがこの回数になったら、少し休む(同じ物を毎朝聞き続けない) */
export const STALL_ASKS_MAX = 3;
export const STALL_REST_DAYS = 3;
/** 「この案で進める」「書いて返す」の後、同じタスクをもう一度聞くまでの日数 */
export const STALL_ANSWERED_DAYS = 2;

/** 報告を作り始める時刻と、人間の画面に出す時刻(夜の決まり #1748 の終わりと同じ) */
export const STALL_MAKE_HOUR = 5;
export const STALL_SHOW_HOUR = 7;
/** 担当の AI に聞き始める時刻。夕方に聞くと、その日の動きが入り、朝までに答える時間がある */
export const CONSULT_HOUR = 17;

/** 文の長さの上限(字)。スマホで1件が1画面に収まる長さ */
export const STALL_WHY_MAX = 80;
export const STALL_STEP_MAX = 60;
export const STALL_AI_PART_MAX = 80;
export const STALL_REPLY_MAX = 1000;
export const CONSULT_QUESTION_MAX = 120;
export const CONSULT_ANSWER_MAX = 400;

/** 担当の AI に聞くのは2回まで(1回目は決まった問い、2回目は秘書の追いかけの問い) */
export const CONSULT_ROUNDS = 2;
/** 1日に聞く数・同じタスクを聞き直すまでの日数・答えを待つ時間 */
export const CONSULTS_PER_DAY = 3;
export const CONSULT_SPACING_DAYS = 3;
export const CONSULT_WAIT_MS = 36 * 3_600_000;

/** 止まっている印。due = 予定日か締切を過ぎた、behind = 後ろが待っていて動いていない、moves = 予定日を何度も動かした */
export type StallSignal = "due" | "behind" | "moves";

/** 印を見る材料。日付は YYYY-MM-DD */
export interface StallFacts {
  dueDate: string | null;
  scheduledDate: string | null;
  /** 後ろで待つ、開いているタスクの数 */
  behind: number;
  /** 中身が最後に進んでからの日数 */
  idleDays: number;
  /** この30日に予定日を動かした回数 */
  moves: number;
  /** 中身が最後に進んだ後に、予定日を動かしたか */
  movedSince: boolean;
}

export function stallSignals(f: StallFacts, today: string): StallSignal[] {
  const out: StallSignal[] = [];
  if ((f.dueDate && f.dueDate < today) || (f.scheduledDate && f.scheduledDate < today)) out.push("due");
  if (f.behind >= STALL_BEHIND_MIN && f.idleDays >= STALL_IDLE_DAYS) out.push("behind");
  if (f.moves >= STALL_MOVES_MIN && f.movedSince) out.push("moves");
  return out;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * 聞く順の点。締切が過ぎた・今日の物 → 後ろで待つ数 → 予定日を動かした回数 → 予定日が過ぎた日数 の重さで足す。
 * 予定日を1日過ぎただけの物は毎朝たくさん出るので、いちばん軽くする
 */
export function stallScore(f: StallFacts, today: string): number {
  let n = 0;
  if (f.dueDate) {
    const over = daysBetween(f.dueDate, today);
    if (over >= 0) n += 40 + Math.min(over, 10);
    else if (over === -1) n += 20;
  }
  if (f.idleDays >= STALL_IDLE_DAYS) n += Math.min(f.behind, 10) * 5;
  n += Math.min(f.moves, 10) * 4;
  if (f.scheduledDate && f.scheduledDate < today) n += Math.min(daysBetween(f.scheduledDate, today), 10);
  return n;
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** 数えて分かる訳の1行(見立てとは別。「後ろで8件が待つ・予定日を5回動かした・6日動いていない」) */
export function stallFactLine(f: StallFacts, today: string): string {
  const out: string[] = [];
  if (f.dueDate && f.dueDate <= today) out.push(f.dueDate === today ? "締切が今日" : `締切 ${md(f.dueDate)} を過ぎた`);
  else if (f.scheduledDate && f.scheduledDate < today) out.push(`予定日 ${md(f.scheduledDate)} を過ぎた`);
  if (f.behind > 0) out.push(`後ろで${f.behind}件が待つ`);
  if (f.moves >= STALL_MOVES_MIN) out.push(`予定日を${f.moves}回動かした`);
  if (f.idleDays >= STALL_IDLE_DAYS) out.push(`${f.idleDays}日 進んでいない`);
  return out.join("・");
}

/** 人間が押す前の、案の1件(GET /api/stall) */
export interface StallItemView {
  id: number;
  taskId: string;
  seq: number | null;
  title: string;
  /** 数えて分かる訳 */
  facts: string;
  /** 後ろで待つタスク(多くて3件の題名) */
  behind: { id: string; seq: number | null; title: string }[];
  /** 止まっている訳の見立て。作れなかった朝は null */
  why: string | null;
  plan: StallPlan | null;
  /** 合流する先 */
  into: { id: string; seq: number | null; title: string } | null;
  /** 5分の一歩 */
  step: string | null;
  /** AI がする事と、頼む AI の呼び名 */
  aiPart: string | null;
  aiName: string | null;
  /** 担当の AI に聞いて作ったか(false なら、記録だけから) */
  asked: boolean;
  /**
   * 人間を待っている物。question = AI の質問(コメントで返しても AI に届かないので、タスクを開いて答える)、report = AI の報告。
   * ほかの物は null
   */
  waits: "question" | "report" | null;
  /** 人間の答え。closed は、答える前にタスクが済んだ・片付いた物 */
  outcome: "used" | "replied" | "wrong" | "closed" | null;
  /** 答えた後に何が起きたかの1行 */
  done: string | null;
  /** 元に戻せるか */
  canUndo: boolean;
}

export interface StallReportView {
  day: string;
  items: StallItemView[];
  /** AI だけで進む物・前の段が済めば動く物(数だけ) */
  aiOnly: number;
  waiting: number;
  /** 見立てを作れなかった時の訳 */
  note: string | null;
}

/** 案ごとの、押すボタンの言葉。何が起きるかが、押す前に分かるように書く */
export function stallActLabel(it: Pick<StallItemView, "plan" | "into">): string {
  switch (it.plan) {
    case "split":
      return "分けて、AI に渡す";
    case "merge":
      return it.into?.seq ? `#${it.into.seq} に合流する` : "合流する";
    case "rest":
      return "いつか(Backlog)へ下げる";
    case "drop":
      return "やめる(取り下げる)";
    case "go":
      return "この案で進める";
    default:
      // 見立ての無い朝。案が無いので、今日やるに上げるだけ
      return "今日やるに上げる";
  }
}

/** 一歩の欄の名前。寝かせる・やめる案では、それでも進めたい時の一歩を出す */
export function stallStepLabel(plan: StallPlan | null): string {
  if (plan === "merge") return "合流先に残す事";
  return plan === "rest" || plan === "drop" ? "進めるなら、5分の一歩" : "5分の一歩";
}
