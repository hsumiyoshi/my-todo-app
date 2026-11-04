import { BIRTHS, BIRTHS_PROVISIONAL, LIFE_TABLE_F, LIFE_TABLE_M } from "./stats";
import { EVENTS, PERIODS } from "./events";

/**
 * ライフプランの年表(#493)。本人と家族の生年月から、年ごとの年齢・学年・節目と、その年の世の中を並べる。
 * 計算だけで、データベースも画面も触らない(画面とテストの両方から使う)
 */

export const RELATIONS = ["本人", "配偶者", "子", "親", "その他"] as const;
export type Relation = (typeof RELATIONS)[number];
export type Sex = "m" | "f";

export interface LifePerson {
  id: number;
  name: string;
  relation: Relation;
  /** 生年月 YYYY-MM */
  birthYm: string;
  /** 生まれた日。学年(4月1日生まれ)と年齢に使う。分からなければ null */
  birthDay: number | null;
  /** 余命に使う。分からなければ null(余命を出さない) */
  sex: Sex | null;
  sort: number;
}

export const birthYearOf = (p: Pick<LifePerson, "birthYm">) => Number(p.birthYm.slice(0, 4));

/** 和暦。その年の12月31日の元号で呼ぶ(1989年は平成元年、2019年は令和元年) */
export function eraLabel(year: number): string {
  const eras: [number, string][] = [
    [2019, "令和"],
    [1989, "平成"],
    [1926, "昭和"],
    [1912, "大正"],
    [1868, "明治"],
  ];
  for (const [start, name] of eras) {
    if (year < start) continue;
    const n = year - start + 1;
    return `${name}${n === 1 ? "元" : n}年`;
  }
  return "";
}

/**
 * 小学校に入る年(その年の4月)。4月2日〜翌年4月1日生まれが同じ学年になる。
 * 1〜3月生まれと4月1日生まれ(早生まれ)は6歳になる年、ほかは7歳になる年に入る。4月生まれで日が分からない時は2日以降とみなす
 */
export function schoolEntryYear(p: Pick<LifePerson, "birthYm" | "birthDay">): number {
  const y = birthYearOf(p);
  const m = Number(p.birthYm.slice(5, 7));
  const early = m < 4 || (m === 4 && p.birthDay === 1);
  return early ? y + 6 : y + 7;
}

/** その年の4月から始まる学年。幼稚園の3年(年少〜年長)から、4年制の大学まで。ほかの年は null */
export function stageIn(p: Pick<LifePerson, "birthYm" | "birthDay">, year: number): string | null {
  const k = year - schoolEntryYear(p);
  if (k >= -3 && k <= -1) return ["年少", "年中", "年長"][k + 3];
  if (k >= 0 && k <= 5) return `小${k + 1}`;
  if (k >= 6 && k <= 8) return `中${k - 5}`;
  if (k >= 9 && k <= 11) return `高${k - 8}`;
  if (k >= 12 && k <= 15) return `大${k - 11}`;
  return null;
}

/**
 * 成人になる年。2022年4月1日に成年年齢が20歳から18歳になった。
 * 2001年以前の生まれは20歳になる年、2002〜2004年生まれは2022年、2005年以降の生まれは18歳になる年
 */
export function adultYear(p: Pick<LifePerson, "birthYm">): number {
  const y = birthYearOf(p);
  return y <= 2001 ? y + 20 : Math.max(2022, y + 18);
}

export type MilestoneKind = "school" | "age";
export interface Milestone {
  label: string;
  /** school は4月(入学・卒業)、age は誕生月の節目 */
  kind: MilestoneKind;
}

/** その年の節目。学校は4年制の大学まで進む場合で数える */
export function milestonesIn(p: Pick<LifePerson, "birthYm" | "birthDay">, year: number): Milestone[] {
  const by = birthYearOf(p);
  const entry = schoolEntryYear(p);
  const out: Milestone[] = [];
  if (year === by) out.push({ label: "誕生", kind: "age" });
  const school: [number, string][] = [
    [entry, "小学校入学"],
    [entry + 6, "中学校入学"],
    [entry + 9, "高校入学"],
    [entry + 12, "大学入学"],
    [entry + 16, "大学卒業"],
  ];
  for (const [y, label] of school) if (y === year) out.push({ label, kind: "school" });
  if (year === adultYear(p)) out.push({ label: "成人", kind: "age" });
  const ages: [number, string][] = [
    [60, "還暦(60歳)"],
    [65, "年金の始まり(65歳)"],
    [70, "古希(70歳)"],
    [77, "喜寿(77歳)"],
    [88, "米寿(88歳)"],
  ];
  for (const [a, label] of ages) if (by + a === year) out.push({ label, kind: "age" });
  return out;
}

/** 節目の日(タスクの締切の下書き)。学校は4月1日、年齢の節目は誕生月の1日(日が分かればその日) */
export function milestoneDate(p: Pick<LifePerson, "birthYm" | "birthDay">, year: number, kind: MilestoneKind): string {
  if (kind === "school") return `${year}-04-01`;
  const month = p.birthYm.slice(5, 7);
  const day = p.birthDay ? String(Math.min(p.birthDay, daysIn(year, Number(month)))).padStart(2, "0") : "01";
  return `${year}-${month}-${day}`;
}

const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * 節目から起こすタスクの置き場。締切の1年前が今日より先なら Backlog に置き、その日に浮上させる(遠い先のタスクで Inbox を埋めない)。
 * それより近ければ Inbox。2月29日の1年前は2月28日にする
 */
export function placementOf(due: string, today: string): { status: "inbox" | "backlog"; scheduledDate?: string } {
  const y = Number(due.slice(0, 4)) - 1;
  const md = due.slice(5) === "02-29" ? "02-28" : due.slice(5);
  const yearBefore = `${y}-${md}`;
  return yearBefore > today ? { status: "backlog", scheduledDate: yearBefore } : { status: "inbox" };
}

/** 今日(YYYY-MM-DD)の満年齢。日が分からない時は、誕生月に入ったら1つ上がるとみなす */
export function ageOn(p: Pick<LifePerson, "birthYm" | "birthDay">, today: string): number {
  const by = birthYearOf(p);
  const bm = Number(p.birthYm.slice(5, 7));
  const [ty, tm, td] = today.split("-").map(Number);
  const before = tm < bm || (tm === bm && p.birthDay !== null && td < p.birthDay);
  return ty - by - (before ? 1 : 0);
}

export interface LifeOutlook {
  /** 平均余命(年) */
  remaining: number;
  /** 今の年齢 + 平均余命 */
  expectedAge: number;
  /** その年齢まで生きる割合(0〜1)。今の年齢より上の 80・90・100歳 */
  survive: { age: number; rate: number }[];
}

/** 簡易生命表から、今の年齢の平均余命と、80・90・100歳まで生きる割合。表に無い年齢(106歳以上)は null */
export function lifeOutlook(sex: Sex, age: number): LifeOutlook | null {
  const table = sex === "m" ? LIFE_TABLE_M : LIFE_TABLE_F;
  const row = table.find((r) => r[0] === age);
  if (!row || age < 0) return null;
  const survive = [80, 90, 100]
    .filter((a) => a > age)
    .map((a) => ({ age: a, rate: (table.find((r) => r[0] === a)?.[1] ?? 0) / row[1] }));
  return { remaining: row[2], expectedAge: Math.round((age + row[2]) * 10) / 10, survive };
}

/** その年の出生数。統計の無い年は null */
export function birthsIn(year: number): { count: number; provisional: boolean } | null {
  const count = BIRTHS[year];
  return count === undefined ? null : { count, provisional: BIRTHS_PROVISIONAL.includes(year) };
}

export interface YearPerson {
  id: number;
  /** その年になる年齢。生まれる前の年は null */
  age: number | null;
  stage: string | null;
  milestones: Milestone[];
}

export interface YearRow {
  year: number;
  era: string;
  people: YearPerson[];
  births: { count: number; provisional: boolean } | null;
  events: string[];
  periods: string[];
}

export interface Decade {
  /** 軸の人(本人)の年齢の区切り。0・10・20… */
  decade: number;
  label: string;
  from: number;
  to: number;
  /** 今年から先の区切りは開いて出す */
  open: boolean;
  rows: YearRow[];
}

/** 年表の軸の人。本人がいれば本人、いなければ並びの最初の人 */
export function anchorOf(people: LifePerson[]): LifePerson | null {
  return people.find((p) => p.relation === "本人") ?? people[0] ?? null;
}

/** 年表は、軸の人の0歳から100歳の手前までの100年 */
export const SPAN_YEARS = 100;

/**
 * 年表を作る。軸の人の年齢で10年ごとに区切り、年ごとに各人の年齢・学年・節目と世の中を並べる。
 * 年齢は「その年になる年齢」(誕生日を迎えた後の年齢)。106歳を超えた年は年齢を出さない
 */
export function buildRoadmap(people: LifePerson[], thisYear: number): Decade[] {
  const anchor = anchorOf(people);
  if (!anchor) return [];
  const start = birthYearOf(anchor);
  const decades: Decade[] = [];
  for (let d = 0; d < SPAN_YEARS; d += 10) {
    const from = start + d;
    const to = from + 9;
    const rows: YearRow[] = [];
    for (let year = from; year <= to; year++) {
      rows.push({
        year,
        era: eraLabel(year),
        people: people.map((p) => {
          const age = year - birthYearOf(p);
          const alive = age >= 0 && age <= 105;
          return { id: p.id, age: alive ? age : null, stage: alive ? stageIn(p, year) : null, milestones: alive ? milestonesIn(p, year) : [] };
        }),
        births: birthsIn(year),
        events: EVENTS.filter((e) => e.year === year).map((e) => e.text),
        periods: PERIODS.filter((p) => p.from <= year && year <= p.to).map((p) => p.label),
      });
    }
    decades.push({ decade: d, label: d === 0 ? `0〜9歳(${from}〜${to})` : `${d}代(${from}〜${to})`, from, to, open: to >= thisYear, rows });
  }
  return decades;
}
