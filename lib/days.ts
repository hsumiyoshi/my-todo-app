import { and, eq, gte, lte, or, sql } from "drizzle-orm";
import { getDb } from "./db";
import { dayNotes } from "./schema";
import type { Actor } from "./auth";
import { holidayName } from "./holidays";
import { ValidationError } from "./tasks";

/**
 * その日がどういう日か(祝日と、人間・AIが付けた注記)。
 * 祝日は計算で出し、注記はデータベースに持つ。毎年の注記(誕生日など)は月日で出す
 */

export const DAY_LABEL_MAX = 40;
/** 一度に読む期間の上限(月表示の6週より少し長く) */
const MAX_RANGE_DAYS = 62;

export interface DayLabel {
  date: string;
  label: string;
  kind: "holiday" | "note";
  /** 注記の番号(消す時に使う)。祝日には無い */
  id?: number;
  yearly?: boolean;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function assertDate(date: string, field = "date") {
  const ok = DATE.test(date) && new Date(`${date}T00:00:00`).toLocaleDateString("sv-SE") === date;
  if (!ok) throw new ValidationError(`invalid ${field}: ${date} (YYYY-MM-DD)`);
}

function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  while (d <= end && out.length <= MAX_RANGE_DAYS) {
    out.push(d.toLocaleDateString("sv-SE"));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/** from〜to の日ごとの祝日と注記。祝日を先に、注記は付けた順 */
export function listDays(from: string, to: string): DayLabel[] {
  assertDate(from, "from");
  assertDate(to, "to");
  if (from > to) throw new ValidationError("from は to 以前にしてください");
  const days = daysBetween(from, to);
  if (days.length > MAX_RANGE_DAYS) throw new ValidationError(`期間は ${MAX_RANGE_DAYS} 日までです`);
  const monthDays = new Set(days.map((d) => d.slice(5)));
  const rows = getDb()
    .select()
    .from(dayNotes)
    .where(or(and(gte(dayNotes.date, from), lte(dayNotes.date, to)), eq(dayNotes.yearly, 1)))
    .orderBy(dayNotes.id)
    .all();
  const out: DayLabel[] = [];
  for (const date of days) {
    const h = holidayName(date);
    if (h) out.push({ date, label: h, kind: "holiday" });
    for (const r of rows) {
      const hit = r.yearly ? r.date.slice(5) === date.slice(5) && r.date <= date : r.date === date;
      if (hit && monthDays.has(date.slice(5))) out.push({ date, label: r.label, kind: "note", id: r.id, yearly: !!r.yearly });
    }
  }
  return out;
}

/** 注記を付ける。yearly なら毎年の同じ月日にも出す */
export function addDayNote(date: string, label: string, actor: Actor, yearly = false): DayLabel {
  assertDate(date);
  const text = label.trim();
  if (!text) throw new ValidationError("注記が空です");
  if (text.length > DAY_LABEL_MAX) throw new ValidationError(`注記は${DAY_LABEL_MAX}文字までです`);
  const db = getDb();
  // 同じ日に同じ注記を二重に付けない(AIの再送・二度押し)
  const same = db
    .select()
    .from(dayNotes)
    .where(and(eq(dayNotes.date, date), eq(dayNotes.label, text)))
    .get();
  if (same) return { date, label: same.label, kind: "note", id: same.id, yearly: !!same.yearly };
  const row = db
    .insert(dayNotes)
    .values({ date, label: text, yearly: yearly ? 1 : 0, createdAt: new Date().toISOString(), createdBy: actor })
    .returning()
    .get();
  return { date, label: row.label, kind: "note", id: row.id, yearly: !!row.yearly };
}

/** 注記を消す。無ければ false */
export function deleteDayNote(id: number): boolean {
  const res = getDb().delete(dayNotes).where(eq(dayNotes.id, id)).run();
  return res.changes > 0;
}

/** 全部の注記(バックアップ用) */
export function allDayNotes() {
  return getDb().select().from(dayNotes).orderBy(sql`${dayNotes.date}`).all();
}
