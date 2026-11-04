import type { LifePerson } from "./model";

/**
 * 棚卸し(#494)の、データベースを触らない部分。画面(components/LifeplanReview.tsx)とサーバー(lib/lifeplan/review.ts)の両方が使う
 */

/** 1週間の時間の使い方の分け方(時間/週) */
export const TIME_KEYS = ["work", "house", "childcare", "sleep", "commute", "self", "people", "other"] as const;
export type TimeKey = (typeof TIME_KEYS)[number];
export const TIME_LABEL: Record<TimeKey, string> = {
  work: "仕事",
  house: "家事",
  childcare: "育児",
  sleep: "睡眠",
  commute: "移動",
  self: "自分の時間",
  people: "人と過ごす時間",
  other: "その他",
};
export const WEEK_HOURS = 168;
export type TimeUse = Partial<Record<TimeKey, number>>;

export interface ReviewQuestion {
  id: number;
  text: string;
  /** 外した問い。前の答えを読めるように残す */
  retired: boolean;
}

/** 棚卸しに答える人(本人と配偶者)。配偶者の分は、人間が代わりに入れる */
export const reviewPeople = (people: LifePerson[]) => people.filter((p) => p.relation === "本人" || p.relation === "配偶者");

/** 時間の合計と、1週間の168時間との差(プラスは多すぎ) */
export function timeTotal(t: TimeUse): { total: number; diff: number } {
  const total = Math.round(TIME_KEYS.reduce((a, k) => a + (t[k] ?? 0), 0) * 10) / 10;
  return { total, diff: Math.round((total - WEEK_HOURS) * 10) / 10 };
}

/** ある年の棚卸し。前の年の答えと時間を並べるために一緒に返す */
export interface ReviewYear {
  year: number;
  /** 今の問いと、その年か前の年に答えのある外した問い */
  questions: ReviewQuestion[];
  /** 人の番号 → 問いの番号 → 答え */
  answers: Record<string, Record<string, string>>;
  /** 前の年の答え */
  prev: Record<string, Record<string, string>>;
  time: Record<string, TimeUse>;
  prevTime: Record<string, TimeUse>;
}
