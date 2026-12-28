/**
 * 止まったタスクの報告(#1754)の決まり。画面とサーバーの両方が使う(データベースに触らない)。
 *
 * 人間は、止まった物を秘書が見つけ、担当の AI と相談して、進め方を報告する仕組みを頼んだ。
 * 前(#1348)は、人間が計画の詰まりを決めるまで、何も動かなかった。今は、秘書が自分で見つけ、訳の見立てと案を付けて、朝7時に多くて3件だけ聞く。決めるのは人間のまま
 */

/** 案の種類。1件に1つだけ付ける */
export const STALL_PLANS = ["go", "split", "nudge", "merge", "rest", "drop"] as const;
export type StallPlan = (typeof STALL_PLANS)[number];
/** AI に渡す文の中の短い名前。人間の画面には、一語で出さず stallPlanLine の文で出す(#1775) */
export const STALL_PLAN_LABEL: Record<StallPlan, string> = {
  go: "進める",
  split: "AI の分を切り出す",
  nudge: "AI に返事を頼む",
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
/** 案のボタン・「返事を書く」の後、同じタスクをもう一度聞くまでの日数 */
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

/** 言葉を作る材料。題名や日付は使わない(文が長くなり、案が読み取れなくなるため) */
type StallWords = Pick<StallItemView, "plan" | "into" | "aiPart" | "aiName" | "waits">;

const aiOf = (it: Pick<StallItemView, "aiName">) => it.aiName ?? "AI";
const intoOf = (it: Pick<StallItemView, "into">) => (it.into?.seq ? `#${it.into.seq}` : "そのタスク");

/** AI の質問・報告を待つ物は、開いて答えれば動く。案が「進める」なら、答えるのが一歩そのもの */
export function stallAnswerOnly(it: Pick<StallItemView, "waits" | "plan">): boolean {
  return !!it.waits && (it.plan === null || it.plan === "go");
}

/**
 * 案を、1つの文で書く(#1775)。前は「分ける」「進める」の一語だけで、何をどう分けるのかが読み取れなかった。
 * 誰が何をするかは、下の「◯◯の分」「あなたの分」に書く
 */
export function stallPlanLine(it: StallWords): string | null {
  const ai = aiOf(it);
  if (stallAnswerOnly(it) && it.plan) return it.waits === "question" ? "あなたが質問に答える。答えれば、AI が続きをする" : "あなたが報告を読んで選ぶ。選べば、先に進む";
  switch (it.plan) {
    case "go":
      return it.aiPart ? `きょう始める。${ai}にも手伝いを頼む` : "きょう始める。まず、5分で出来る事だけ";
    case "split":
      return `${ai}に、先に一部をやってもらう`;
    case "nudge":
      return `${ai}に、返事を頼む`;
    case "merge":
      return "同じ話のタスクと、1つにまとめる";
    case "rest":
      return "今はやらない。「いつか」に移しておく";
    case "drop":
      return "もうやらない事にする";
    default:
      return null;
  }
}

/** 案の下に並べる行。誰の分かを名前にし、先に動く人を上に出す */
export function stallRows(it: StallWords & Pick<StallItemView, "step">): { key: "ai" | "me"; label: string; text: string }[] {
  const me = it.step ? [{ key: "me" as const, label: stallStepLabel(it), text: it.step }] : [];
  const ai = it.aiPart ? [{ key: "ai" as const, label: `${aiOf(it)}の分`, text: it.aiPart }] : [];
  return it.plan === "split" || it.plan === "nudge" ? [...ai, ...me] : [...me, ...ai];
}

/** あなたの分の欄の名前。やらない案では、それでも続けたい時の一歩を出す */
export function stallStepLabel(it: Pick<StallItemView, "plan" | "into">): string {
  if (it.plan === "merge") return `${intoOf(it)} に書き足す事`;
  return it.plan === "rest" || it.plan === "drop" ? "それでも続けるなら" : "あなたの分";
}

/** 案のボタンが、今日やるに入れるだけか(#1781)。候補の行の「⚑ 今日やる」と同じなので、開いた中には出さない */
export function stallSameAsFlag(it: Pick<StallItemView, "waits" | "plan" | "aiPart">): boolean {
  return !it.waits && (it.plan === null || (it.plan === "go" && !it.aiPart));
}

/** 案ごとの、押すボタンの言葉 */
export function stallActLabel(it: StallWords): string {
  switch (it.plan) {
    case "split":
      return `${aiOf(it)}に任せる`;
    case "nudge":
      return `${aiOf(it)}に返事を頼む`;
    case "merge":
      return `${intoOf(it)} にまとめる`;
    case "rest":
      return "「いつか」に移す";
    case "drop":
      return "取り下げる";
    case "go":
      return it.aiPart ? `きょう始めて、${aiOf(it)}にも頼む` : "きょう始める";
    default:
      // 見立ての無い朝。案が無いので、今日やるに入れるだけ
      return "「今日やる」に入れる";
  }
}

/** ボタンの下に書く、押すと何が起きるか(#1775) */
export function stallPressLine(it: StallWords): string {
  const ai = aiOf(it);
  if (stallAnswerOnly(it)) return `押すと、タスクが開きます。${it.waits === "question" ? "質問" : "報告"}は、そこで読めます`;
  switch (it.plan) {
    case "split":
      return `押すと、上の「${ai}の分」だけが新しいタスクになって届きます。あなたの分は、このタスクに残ります`;
    case "nudge":
      return `押すと、「返事をください」というコメントが${ai}に届きます。担当と予定日は変わりません`;
    case "merge":
      return `押すと、残りを ${intoOf(it)} に書き写し、このタスクは完了になります。後で元に戻せます`;
    case "rest":
      return "押すと、このタスクは「いつか」(Backlog)に移り、予定日が消えます。後で元に戻せます";
    case "drop":
      return "押すと、このタスクは取り下げになり、一覧から消えます。後で元に戻せます";
    case "go":
      return `押すと、このタスクがホームの「今日やる」に入ります${it.aiPart ? `。${ai}には、手伝いの頼みが届きます` : ""}`;
    default:
      return "押すと、このタスクがホームの「今日やる」に入ります";
  }
}
