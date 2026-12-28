import type { StallItemView } from "./chief/stallRules";

/**
 * 今日やるの候補(#1781)の決まり。画面とサーバーの両方が使う(データベースは触らない)。
 *
 * 人間は、ホームの上に欄がたくさん並び、どれを見ればよいか分からないと書いた。見本から、見る所を「今日やる」の1つにする形を選んだ。
 * アプリが気づいた物は、別の欄でなく「候補」として、今日やるの中に3件まで出す。
 * - 候補は3つの訳に分ける: 前に決めて、残った物 / 締切が今日か、過ぎた物 / 止まっている物(朝の報告の物と、待ちが長くて締切が近い物)
 * - アプリは旗を立てない。人間が「⚑ 今日やる」を押した時だけ、決めた物に移る
 * - AI の質問と報告は入れない。数が多く、決めた物が埋もれるため(朝の報告に載った物だけは、止まっている物として出す)
 * 集めるのは lib/todayCands.ts
 */

/** 1度に出す数 */
export const CAND_SHOWN = 3;
/** 決めた物(済んでいない物)がこの数になったら、候補を1行にたたむ */
export const CAND_FOLD_AT = 5;
/** 前に決めて残った物を、何日前の分まで出すか。古い旗をいつまでも出し続けない */
export const CARRY_DAYS = 14;
/** 待ちが長いと見る日数(停滞の数え方と同じ8日)と、締切が近いと見る日数 */
export const LONG_WAIT_DAYS = 8;
export const WAIT_DUE_DAYS = 7;
/** 候補を出す時間。20時からは「今夜の順番」(#1759)が同じ場所に出るので、朝4時まで出さない */
export const CAND_FROM_HOUR = 4;
export const CAND_UNTIL_HOUR = 20;

export const CAND_KINDS = ["carried", "due", "stuck"] as const;
export type CandKind = (typeof CAND_KINDS)[number];

export interface TodayCand {
  id: string;
  seq: number | null;
  title: string;
  kind: CandKind;
  /** 出した訳の1行 */
  why: string;
  /** 秘書の朝の報告(#1754)に載った物。訳と案を開いて読め、その場で答えられる */
  stall: StallItemView | null;
}

export interface TodayCands {
  /** 今出す物。多くて CAND_SHOWN 件 */
  items: TodayCand[];
  total: number;
  /** 朝の報告のうち、今日答えた物。後で元に戻せるように残す */
  answered: StallItemView[];
  /** 秘書が見立てを作れなかった朝の、その訳 */
  note: string | null;
}

export const candHours = (now: Date): boolean => now.getHours() >= CAND_FROM_HOUR && now.getHours() < CAND_UNTIL_HOUR;

/** 訳ごとの先頭を1件ずつ取り、空きがあれば、訳の順に続きで埋める */
export function pickCands<T>(byKind: T[][], n = CAND_SHOWN): T[] {
  const first = byKind.flatMap((k) => k.slice(0, 1));
  return [...first, ...byKind.flatMap((k) => k.slice(1))].slice(0, n);
}

export const daysFrom = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const lateLine = (due: string, today: string) => (due < today ? `締切を${daysFrom(due, today)}日過ぎています` : due === today ? "締切は今日です" : `締切は ${md(due)} です`);

export const carriedWhy = (day: string): string => `${md(day)} に決めて、残っています`;
export const dueWhy = (due: string, today: string): string => lateLine(due, today);
export const waitWhy = (days: number, due: string, today: string): string => `相手を待って${days}日。${lateLine(due, today)}`;

/** 待ちの物を候補に出すか。締切を過ぎたか今日の物と、長く待っていて締切が近い物 */
export function waitIsNear(days: number, due: string | null, today: string): boolean {
  if (!due) return false;
  const left = daysFrom(today, due);
  return left <= 0 || (days >= LONG_WAIT_DAYS && left <= WAIT_DUE_DAYS);
}
