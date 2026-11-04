import { anchorOf, birthYearOf, type LifePerson } from "./model";
import { lowestYear, projectMoney, type MoneyRow, type MoneySettings } from "./money";

/**
 * 働き方の案(#496)。案ごとに「何年から何年まで、今の手取りの何%」の区切りを持ち、お金の見通しを並べて比べる。
 * 人間は #496 で「割合で入れる」を選んだ。手取りの額はお金の見通しの1か所だけにあり、直すとすべての案に効く。
 * 計算だけで、データベースも画面も触らない
 */

export interface WorkPeriod {
  from: number;
  /** 終わりの年(その年を含む)。null はずっと */
  to: number | null;
  /** 今の手取りの何%か(0〜200) */
  pct: number;
}

export interface WorkPlan {
  id: number;
  name: string;
  periods: WorkPeriod[];
}

/** 比べる時に必ず先頭に置く「今のまま」(id 0。区切りなし = 100%) */
export const BASE_PLAN: WorkPlan = { id: 0, name: "今のまま", periods: [] };
/** グラフの線の数(今のまま + 4案)に合わせた上限 */
export const PLANS_MAX = 4;
export const PERIODS_MAX = 10;
export const PLAN_NAME_MAX = 20;
export const PCT_MAX = 200;

/** その年の手取りの割合。区切りが重なる時は、後に書いた区切りを使う。どの区切りにも入らない年は100% */
export function incomeRateOf(plan: WorkPlan, year: number): number {
  let rate = 1;
  for (const p of plan.periods) if (year >= p.from && (p.to === null || year <= p.to)) rate = p.pct / 100;
  return rate;
}

/** 案を足す時のひな形。「年に1か月休む」は 11/12 ≒ 92% */
export function presets(thisYear: number): Omit<WorkPlan, "id">[] {
  return [
    { name: "週4日にする", periods: [{ from: thisYear + 1, to: null, pct: 80 }] },
    { name: "年に1か月休む", periods: [{ from: thisYear + 1, to: null, pct: 92 }] },
    { name: "数か月休む", periods: [{ from: thisYear + 3, to: thisYear + 3, pct: 50 }] },
  ];
}

export interface PlanResult {
  plan: WorkPlan;
  rows: MoneyRow[];
  /** 残高が一番少ない年 */
  lowest: MoneyRow | null;
  /** 軸の人が65歳・90歳の年の残高。見通しの外なら null */
  at65: number | null;
  at90: number | null;
}

/** 今のままと各案の見通しを並べる。先頭は今のまま */
export function comparePlans(people: LifePerson[], settings: MoneySettings, plans: WorkPlan[], thisYear: number): PlanResult[] {
  const anchor = anchorOf(people);
  const birth = anchor ? birthYearOf(anchor) : null;
  return [BASE_PLAN, ...plans].map((plan) => {
    const rows = projectMoney(people, settings, thisYear, (y) => incomeRateOf(plan, y));
    const at = (age: number) => (birth === null ? null : (rows.find((r) => r.year === birth + age)?.balance ?? null));
    return { plan, rows, lowest: lowestYear(rows), at65: at(65), at90: at(90) };
  });
}

/** グラフの縦の目盛り(万円)。0 を含み、きりのよい刻みで4〜6本 */
export function niceTicks(min: number, max: number): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  // ずっと0の時(金額を入れていない)も、縦の幅を作るために2本にする
  if (hi === lo) return [0, 1];
  const span = hi - lo;
  const raw = span / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= 5) ?? 10 * mag;
  const ticks: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  if (ticks[ticks.length - 1] < hi) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}
