import { anchorOf, birthYearOf, SPAN_YEARS, stageIn, type LifePerson } from "./model";

/**
 * ライフプランのお金の見通し(#495)。今の残高から、年ごとの手取り・年金・生活費・教育費を足し引きして、残高の見通しを出す。
 * 物価の上がりと運用の増えは入れない「今のお金の価値」。計算だけで、データベースも画面も触らない
 */

/**
 * 教育費の既定額(円/年)。保護者が1年に払った学習費総額の平均で、塾・習い事などの学校外活動費を含む。
 * 文部科学省「令和5年度子供の学習費調査」(令和8年1月16日の訂正版)の表1
 */
export const SCHOOL_COST = {
  kinder: { public: 184646, private: 347338 },
  elementary: { public: 366599, private: 1741516 },
  junior: { public: 542450, private: 1560359 },
  high: { public: 596954, private: 1179261 },
} as const;

/**
 * 大学(4年制)の既定額。public は国立大学の授業料・入学料の標準額。
 * private は文部科学省「令和5年度 私立大学入学者に係る初年度学生納付金等平均額」の授業料+施設設備費(毎年)と入学料(1年目)
 */
export const UNIVERSITY_COST = {
  public: { yearly: 535800, entry: 282000 },
  private: { yearly: 959205 + 165271, entry: 240806 },
} as const;

export const EDUCATION_SOURCE =
  "文部科学省「令和5年度子供の学習費調査」(訂正版)・「令和5年度私立大学入学者に係る初年度学生納付金等平均額」、国立大学の授業料・入学料の標準額";

export const STAGES = ["kinder", "elementary", "junior", "high", "university"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = { kinder: "幼稚園", elementary: "小学校", junior: "中学校", high: "高校", university: "大学" };
export const SCHOOL_KINDS = ["public", "private", "none"] as const;
export type SchoolKind = (typeof SCHOOL_KINDS)[number];

export interface MoneySettings {
  /** 今の残高(円)。借入は引く */
  balances: { cash: number; reserves: number; investments: number; loans: number };
  /** 年間の手取り(世帯、円) */
  income: number;
  /** 年間の生活費(教育費を除く、円) */
  living: number;
  /** 軸の人(本人)がこの年齢になる年から、手取りが入らない */
  retireAge: number;
  /** 人ごとの年金(年額、円)と、受け取り始める年齢 */
  pensions: Record<string, { annual: number; startAge: number }>;
  /** 人ごと・学校の段ごとの公立・私立・行かない。書いていない段は公立 */
  schools: Record<string, Partial<Record<Stage, SchoolKind>>>;
}

export const DEFAULT_MONEY: MoneySettings = {
  balances: { cash: 0, reserves: 0, investments: 0, loans: 0 },
  income: 0,
  living: 0,
  retireAge: 65,
  pensions: {},
  schools: {},
};

/** 学年の呼び名(年少・小1…大4)から学校の段 */
export function stageOfGrade(grade: string | null): Stage | null {
  if (!grade) return null;
  if (/^年[少中長]$/.test(grade)) return "kinder";
  if (grade.startsWith("小")) return "elementary";
  if (grade.startsWith("中")) return "junior";
  if (grade.startsWith("高")) return "high";
  if (grade.startsWith("大")) return "university";
  return null;
}

/** その人のその年の教育費(円)。大学は1年目に入学料を足す。「行かない」は0 */
export function educationCost(p: LifePerson, year: number, settings: Pick<MoneySettings, "schools">): number {
  const grade = stageIn(p, year);
  const stage = stageOfGrade(grade);
  if (!stage) return 0;
  const kind = settings.schools[String(p.id)]?.[stage] ?? "public";
  if (kind === "none") return 0;
  if (stage === "university") {
    const u = UNIVERSITY_COST[kind];
    return u.yearly + (grade === "大1" ? u.entry : 0);
  }
  return SCHOOL_COST[stage][kind];
}

export interface MoneyRow {
  year: number;
  income: number;
  pension: number;
  living: number;
  education: number;
  /** 収入(手取り+年金) − 支出(生活費+教育費) */
  net: number;
  /** その年の終わりの残高の見通し */
  balance: number;
}

/**
 * 今年から、軸の人が100歳の手前になる年までの見通し。今年も1年分として数える。
 * 始まりの残高は 現金・預金 + 積立 + 運用 − 借入。
 * incomeRate は働き方の案(#496)の、その年の手取りの割合(1 = 今のまま)
 */
export function projectMoney(people: LifePerson[], settings: MoneySettings, thisYear: number, incomeRate: (year: number) => number = () => 1): MoneyRow[] {
  const anchor = anchorOf(people);
  if (!anchor) return [];
  const start = birthYearOf(anchor);
  const b = settings.balances;
  let balance = b.cash + b.reserves + b.investments - b.loans;
  const rows: MoneyRow[] = [];
  for (let year = Math.max(thisYear, start); year < start + SPAN_YEARS; year++) {
    const income = year - start < settings.retireAge ? Math.round(settings.income * incomeRate(year)) : 0;
    let pension = 0;
    let education = 0;
    for (const p of people) {
      const age = year - birthYearOf(p);
      const pen = settings.pensions[String(p.id)];
      if (pen && age >= pen.startAge) pension += pen.annual;
      education += educationCost(p, year, settings);
    }
    const net = income + pension - settings.living - education;
    balance += net;
    rows.push({ year, income, pension, living: settings.living, education, net, balance });
  }
  return rows;
}

/** 残高が一番少なくなる年(同じ額なら早い年)。見通しが無ければ null */
export function lowestYear(rows: MoneyRow[]): MoneyRow | null {
  return rows.reduce<MoneyRow | null>((low, r) => (!low || r.balance < low.balance ? r : low), null);
}
