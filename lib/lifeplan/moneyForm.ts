import { DEFAULT_MONEY, STAGES, type MoneySettings, type SchoolKind, type Stage } from "./money";
import type { LifePerson } from "./model";

/**
 * お金の見通しの入力欄(#495)。画面では万円で書き、データベースには円で残す。
 * 計算だけで、画面もデータベースも触らない
 */
export interface MoneyForm {
  cash: string;
  reserves: string;
  investments: string;
  loans: string;
  income: string;
  living: string;
  retireAge: string;
  pensions: Record<string, { annual: string; startAge: string }>;
  schools: Record<string, Partial<Record<Stage, SchoolKind>>>;
}

/** 「1,234.5」万円 → 円。空は0、読めなければ null */
export function manToYen(s: string): number | null {
  const t = s.replace(/[,\s万円]/g, "");
  if (t === "") return 0;
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return Math.round(Number(t) * 10000);
}

/** 円 → 万円の文字(小数1桁まで、末尾の .0 は落とす) */
export function yenToMan(n: number): string {
  if (!n) return "";
  return String(Math.round(n / 1000) / 10);
}

/** 画面の見出し用: 円 → 「1,234万円」(1万円未満は切り捨てず四捨五入) */
export function manLabel(n: number): string {
  const v = Math.round(n / 10000);
  return `${v < 0 ? "−" : ""}${Math.abs(v).toLocaleString("ja-JP")}万円`;
}

/** 年金を書く人(本人と配偶者)と、学校を選ぶ人(子) */
export const pensionPeople = (people: LifePerson[]) => people.filter((p) => p.relation === "本人" || p.relation === "配偶者");
export const schoolPeople = (people: LifePerson[]) => people.filter((p) => p.relation === "子");

export function formOf(s: MoneySettings | null, people: LifePerson[]): MoneyForm {
  const m = s ?? DEFAULT_MONEY;
  const pensions: MoneyForm["pensions"] = {};
  for (const p of pensionPeople(people)) {
    const v = m.pensions[String(p.id)];
    pensions[String(p.id)] = { annual: v ? yenToMan(v.annual) : "", startAge: String(v?.startAge ?? 65) };
  }
  const schools: MoneyForm["schools"] = {};
  for (const p of schoolPeople(people)) schools[String(p.id)] = { ...(m.schools[String(p.id)] ?? {}) };
  return {
    cash: yenToMan(m.balances.cash),
    reserves: yenToMan(m.balances.reserves),
    investments: yenToMan(m.balances.investments),
    loans: yenToMan(m.balances.loans),
    income: yenToMan(m.income),
    living: yenToMan(m.living),
    retireAge: String(m.retireAge),
    pensions,
    schools,
  };
}

/**
 * 入力欄を設定にする。読めない欄は0(年齢は既定)として見通しを出し、errors に欄の名前を返す。
 * 残す時はサーバーがもう一度確かめる(lib/lifeplan/store.ts の cleanMoney)
 */
export function settingsOf(f: MoneyForm): { settings: MoneySettings; errors: string[] } {
  const errors: string[] = [];
  const yen = (s: string, name: string) => {
    const v = manToYen(s);
    if (v === null) errors.push(name);
    return v ?? 0;
  };
  const age = (s: string, name: string, min: number, max: number, def: number) => {
    const n = Number(s);
    if (s.trim() === "" || !Number.isInteger(n) || n < min || n > max) {
      errors.push(name);
      return def;
    }
    return n;
  };
  const pensions: MoneySettings["pensions"] = {};
  for (const [id, v] of Object.entries(f.pensions)) {
    const annual = yen(v.annual, "年金の年額");
    if (annual > 0) pensions[id] = { annual, startAge: age(v.startAge, "年金を受け取り始める年齢", 60, 75, 65) };
  }
  const schools: MoneySettings["schools"] = {};
  for (const [id, v] of Object.entries(f.schools)) {
    const kept: Partial<Record<Stage, SchoolKind>> = {};
    for (const st of STAGES) if (v[st] && v[st] !== "public") kept[st] = v[st];
    if (Object.keys(kept).length) schools[id] = kept;
  }
  const settings: MoneySettings = {
    balances: { cash: yen(f.cash, "現金・預金"), reserves: yen(f.reserves, "積立"), investments: yen(f.investments, "運用"), loans: yen(f.loans, "借入") },
    income: yen(f.income, "年間の手取り"),
    living: yen(f.living, "年間の生活費"),
    retireAge: age(f.retireAge, "手取りが止まる年齢", 40, 90, 65),
    pensions,
    schools,
  };
  return { settings, errors: [...new Set(errors)] };
}
