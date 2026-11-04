import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { RELATIONS, SPAN_YEARS, type LifePerson, type Relation, type Sex } from "./model";
import { DEFAULT_MONEY, SCHOOL_KINDS, STAGES, type MoneySettings, type SchoolKind, type Stage } from "./money";

/** ライフプラン(#493)の家族と、10年ごとのメモの読み書き。人間の画面の口(app/api/lifeplan)だけが使う */

export class LifeplanInputError extends Error {}

const NAME_MAX = 40;
const NOTE_MAX = 4000;
const PEOPLE_MAX = 20;

type PersonRow = { id: number; name: string; relation: string; birth_ym: string; birth_day: number | null; sex: string | null; sort: number };
const toPerson = (r: PersonRow): LifePerson => ({
  id: r.id,
  name: r.name,
  relation: r.relation as Relation,
  birthYm: r.birth_ym,
  birthDay: r.birth_day,
  sex: r.sex === "m" || r.sex === "f" ? r.sex : null,
  sort: r.sort,
});

export interface PersonInput {
  name?: string;
  relation?: Relation;
  birthYm?: string;
  birthDay?: number | null;
  sex?: Sex | null;
  sort?: number;
}

/** 渡された欄だけを確かめる(足す時は呼び名・続柄・生年月が要る) */
export function cleanPerson(raw: unknown, adding: boolean, thisYear: number): PersonInput {
  if (!raw || typeof raw !== "object") throw new LifeplanInputError("中身が読めません");
  const r = raw as Record<string, unknown>;
  const out: PersonInput = {};
  if (adding || r.name !== undefined) {
    const name = typeof r.name === "string" ? r.name.replace(/\s+/g, " ").trim() : "";
    if (!name) throw new LifeplanInputError("呼び名を書いてください");
    if (name.length > NAME_MAX) throw new LifeplanInputError(`呼び名は${NAME_MAX}文字までにしてください`);
    out.name = name;
  }
  if (adding || r.relation !== undefined) {
    if (!(RELATIONS as readonly unknown[]).includes(r.relation)) throw new LifeplanInputError(`続柄は ${RELATIONS.join("・")} から選んでください`);
    out.relation = r.relation as Relation;
  }
  if (adding || r.birthYm !== undefined) {
    const v = typeof r.birthYm === "string" ? r.birthYm : "";
    const m = v.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
    // 年表は100年分なので、今年より100年以上前と、今年より先の生まれは断る
    if (!m || Number(m[1]) < thisYear - SPAN_YEARS - 10 || Number(m[1]) > thisYear) throw new LifeplanInputError("生年月は YYYY-MM で書いてください(今年まで)");
    out.birthYm = v;
  }
  if (r.birthDay !== undefined) {
    if (r.birthDay === null || r.birthDay === "") out.birthDay = null;
    else {
      const n = Number(r.birthDay);
      if (!Number.isInteger(n) || n < 1 || n > 31) throw new LifeplanInputError("生まれた日は 1〜31 で書いてください(分からなければ空)");
      out.birthDay = n;
    }
  }
  if (r.sex !== undefined) {
    if (r.sex === null || r.sex === "") out.sex = null;
    else if (r.sex === "m" || r.sex === "f") out.sex = r.sex;
    else throw new LifeplanInputError("性別は 男・女 か、空にしてください");
  }
  if (r.sort !== undefined) {
    const n = Number(r.sort);
    if (!Number.isInteger(n)) throw new LifeplanInputError("並び順は整数で書いてください");
    out.sort = n;
  }
  return out;
}

/** 並び: 並び順 → 生年月の早い順 */
export function listPeople(): LifePerson[] {
  return getDb()
    .all<PersonRow>(sql`SELECT * FROM life_people ORDER BY sort, birth_ym, id`)
    .map(toPerson);
}

export function addPerson(raw: unknown, now: string, thisYear: number): LifePerson {
  const v = cleanPerson(raw, true, thisYear);
  const db = getDb();
  if (db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM life_people`)!.n >= PEOPLE_MAX) throw new LifeplanInputError(`家族は${PEOPLE_MAX}人までです`);
  db.run(sql`INSERT INTO life_people (name, relation, birth_ym, birth_day, sex, sort, created_at, updated_at)
    VALUES (${v.name!}, ${v.relation!}, ${v.birthYm!}, ${v.birthDay ?? null}, ${v.sex ?? null}, ${v.sort ?? 0}, ${now}, ${now})`);
  const id = db.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
  return getPerson(id)!;
}

export function getPerson(id: number): LifePerson | null {
  const r = getDb().get<PersonRow>(sql`SELECT * FROM life_people WHERE id = ${id}`);
  return r ? toPerson(r) : null;
}

export function updatePerson(id: number, raw: unknown, now: string, thisYear: number): LifePerson | null {
  const cur = getPerson(id);
  if (!cur) return null;
  const v = cleanPerson(raw, false, thisYear);
  const next = { ...cur, ...v };
  getDb().run(sql`UPDATE life_people SET name = ${next.name}, relation = ${next.relation}, birth_ym = ${next.birthYm}, birth_day = ${next.birthDay},
    sex = ${next.sex}, sort = ${next.sort}, updated_at = ${now} WHERE id = ${id}`);
  return getPerson(id);
}

/** 家族を外す。棚卸し(#494)のその人の答えと時間も消す */
export function deletePerson(id: number): boolean {
  const db = getDb();
  return db.transaction(() => {
    db.run(sql`DELETE FROM life_review_answers WHERE person_id = ${id}`);
    db.run(sql`DELETE FROM life_time_use WHERE person_id = ${id}`);
    return db.run(sql`DELETE FROM life_people WHERE id = ${id}`).changes > 0;
  });
}

/** 10年ごとのメモ(軸の人の年齢の区切り 0・10・20… → 文) */
export function listNotes(): Record<number, string> {
  const out: Record<number, string> = {};
  for (const r of getDb().all<{ decade: number; note: string }>(sql`SELECT decade, note FROM life_notes`)) out[r.decade] = r.note;
  return out;
}

/** メモを書く。空にすると消す */
export function setNote(decade: unknown, note: unknown, now: string): void {
  const d = Number(decade);
  if (!Number.isInteger(d) || d < 0 || d >= SPAN_YEARS || d % 10 !== 0) throw new LifeplanInputError("区切りは 0・10・20… の年齢で指定してください");
  if (typeof note !== "string") throw new LifeplanInputError("メモが読めません");
  const text = note.trim();
  if (text.length > NOTE_MAX) throw new LifeplanInputError(`メモは${NOTE_MAX}文字までにしてください`);
  if (!text) getDb().run(sql`DELETE FROM life_notes WHERE decade = ${d}`);
  else getDb().run(sql`INSERT INTO life_notes (decade, note, updated_at) VALUES (${d}, ${text}, ${now}) ON CONFLICT(decade) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at`);
}

/** 金額の上限(1000億円)。打ち間違いで桁が飛んだ値を断る */
const YEN_MAX = 100_000_000_000;

function yen(v: unknown, name: string): number {
  const n = typeof v === "string" ? Number(v.replace(/[,\s円]/g, "")) : Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > YEN_MAX) throw new LifeplanInputError(`${name}は0以上の円の整数で書いてください`);
  return n;
}

function age(v: unknown, name: string, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new LifeplanInputError(`${name}は${min}〜${max}歳で書いてください`);
  return n;
}

const PERSON_KEY = /^\d{1,12}$/;

/** お金の見通しの設定を確かめる。書いていない欄は既定(0円・65歳・公立)にする */
export function cleanMoney(raw: unknown): MoneySettings {
  if (!raw || typeof raw !== "object") throw new LifeplanInputError("中身が読めません");
  const r = raw as Record<string, unknown>;
  const b = (r.balances ?? {}) as Record<string, unknown>;
  const out: MoneySettings = {
    balances: {
      cash: yen(b.cash ?? 0, "現金・預金"),
      reserves: yen(b.reserves ?? 0, "積立"),
      investments: yen(b.investments ?? 0, "運用"),
      loans: yen(b.loans ?? 0, "借入"),
    },
    income: yen(r.income ?? 0, "年間の手取り"),
    living: yen(r.living ?? 0, "年間の生活費"),
    retireAge: age(r.retireAge ?? DEFAULT_MONEY.retireAge, "手取りが止まる年齢", 40, 90),
    pensions: {},
    schools: {},
  };
  const pensions = (r.pensions ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(pensions)) {
    if (!PERSON_KEY.test(k) || !v || typeof v !== "object") throw new LifeplanInputError("年金の人の指定が読めません");
    const pv = v as Record<string, unknown>;
    out.pensions[k] = { annual: yen(pv.annual ?? 0, "年金の年額"), startAge: age(pv.startAge ?? 65, "年金を受け取り始める年齢", 60, 75) };
  }
  const schools = (r.schools ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(schools)) {
    if (!PERSON_KEY.test(k) || !v || typeof v !== "object") throw new LifeplanInputError("学校の人の指定が読めません");
    const sv: Partial<Record<Stage, SchoolKind>> = {};
    for (const [stage, kind] of Object.entries(v as Record<string, unknown>)) {
      if (!(STAGES as readonly string[]).includes(stage) || !(SCHOOL_KINDS as readonly unknown[]).includes(kind)) throw new LifeplanInputError("学校の段は 公立・私立・行かない から選んでください");
      sv[stage as Stage] = kind as SchoolKind;
    }
    out.schools[k] = sv;
  }
  return out;
}

/** お金の見通しの設定。まだ無ければ null(画面は「まだ入れていない」と出す) */
export function getMoney(): MoneySettings | null {
  const r = getDb().get<{ value: string }>(sql`SELECT value FROM life_money WHERE key = 'settings'`);
  if (!r) return null;
  try {
    return cleanMoney(JSON.parse(r.value));
  } catch {
    return null;
  }
}

export function setMoney(raw: unknown, now: string): MoneySettings {
  const v = cleanMoney(raw);
  getDb().run(sql`INSERT INTO life_money (key, value, updated_at) VALUES ('settings', ${JSON.stringify(v)}, ${now})
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  return v;
}
