import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { RELATIONS, SPAN_YEARS, type LifePerson, type Relation, type Sex } from "./model";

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

export function deletePerson(id: number): boolean {
  return getDb().run(sql`DELETE FROM life_people WHERE id = ${id}`).changes > 0;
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
