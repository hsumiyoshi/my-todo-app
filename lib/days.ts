import { and, eq, gte, lte, or, sql } from "drizzle-orm";
import { getDb } from "./db";
import { dayNotes } from "./schema";
import type { Actor } from "./auth";
import { holidayName } from "./holidays";
import { ValidationError } from "./tasks";
import { recordAiChange } from "./aiChangeLog";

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
  /** 期間の注記(旅行など)の何日目か。帯のように並べて出すのに使う */
  span?: { start: string; end: string; index: number; total: number };
}

/** 期間の注記の長さの上限(旅行・出張・帰省を想定) */
export const DAY_SPAN_MAX = 31;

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
    // 期間の注記は、期間が少しでも重なる物を読む
    .where(
      or(
        and(lte(dayNotes.date, to), gte(sql`coalesce(${dayNotes.endDate}, ${dayNotes.date})`, from)),
        eq(dayNotes.yearly, 1)
      )
    )
    .orderBy(dayNotes.id)
    .all();
  const out: DayLabel[] = [];
  for (const date of days) {
    const h = holidayName(date);
    if (h) out.push({ date, label: h, kind: "holiday" });
    for (const r of rows) {
      if (r.endDate && !r.yearly) {
        if (date < r.date || date > r.endDate) continue;
        const index = daysBetween(r.date, date).length;
        const total = daysBetween(r.date, r.endDate).length;
        out.push({
          date,
          label: r.numbered ? `${r.label} ${index}日目` : r.label,
          kind: "note",
          id: r.id,
          span: { start: r.date, end: r.endDate, index, total },
        });
        continue;
      }
      const hit = r.yearly ? r.date.slice(5) === date.slice(5) && r.date <= date : r.date === date;
      if (hit && monthDays.has(date.slice(5))) out.push({ date, label: r.label, kind: "note", id: r.id, yearly: !!r.yearly });
    }
  }
  return out;
}

/**
 * 注記を付ける。yearly なら毎年の同じ月日にも出す。
 * endDate を渡すと date〜endDate の各日に出す(旅行・出張など。1回で入れられるように)。numbered なら「n日目」を付ける
 */
export function addDayNote(
  date: string,
  label: string,
  actor: Actor,
  yearly = false,
  opts: { endDate?: string; numbered?: boolean } = {}
): DayLabel {
  assertDate(date);
  const text = label.trim();
  if (!text) throw new ValidationError("注記が空です");
  if (text.length > DAY_LABEL_MAX) throw new ValidationError(`注記は${DAY_LABEL_MAX}文字までです`);
  const endDate = opts.endDate && opts.endDate !== date ? opts.endDate : undefined;
  if (endDate) {
    assertDate(endDate, "endDate");
    if (endDate < date) throw new ValidationError("終わりの日は始まりの日より後にしてください");
    if (daysBetween(date, endDate).length > DAY_SPAN_MAX) throw new ValidationError(`期間は${DAY_SPAN_MAX}日までです`);
    if (yearly) throw new ValidationError("期間の注記は毎年にできません(毎年の物は1日ずつ付けてください)");
  }
  const db = getDb();
  // 同じ日に同じ注記を二重に付けない(AIの再送・二度押し)
  const same = db
    .select()
    .from(dayNotes)
    .where(and(eq(dayNotes.date, date), eq(dayNotes.label, text)))
    .get();
  if (same && (same.endDate ?? undefined) === endDate) {
    return { date, label: same.label, kind: "note", id: same.id, yearly: !!same.yearly };
  }
  const row = db
    .insert(dayNotes)
    .values({
      date,
      label: text,
      yearly: yearly ? 1 : 0,
      endDate: endDate ?? null,
      numbered: endDate && opts.numbered ? 1 : 0,
      createdAt: new Date().toISOString(),
      createdBy: actor,
    })
    .returning()
    .get();
  // AI が日の注記を足した記録(#1227)。同じ注記の二重の付け直し(上で返した物)は残さない
  recordAiChange({
    kind: "note_add",
    actor,
    noteId: row.id,
    date,
    title: row.label,
    after: { label: row.label, ...(endDate ? { endDate } : {}), ...(row.yearly ? { yearly: true } : {}) },
  });
  return {
    date,
    label: row.label,
    kind: "note",
    id: row.id,
    yearly: !!row.yearly,
    ...(endDate ? { span: { start: date, end: endDate, index: 1, total: daysBetween(date, endDate).length } } : {}),
  };
}

/**
 * 注記を消す。無ければ false。
 * actor は記録のためだけに受ける(#1227)。AI が消した時は、日付と注記の文を残す(注記はもう無い)
 */
export function deleteDayNote(id: number, actor?: Actor): boolean {
  const db = getDb();
  const row = actor?.startsWith("ai:") ? db.select().from(dayNotes).where(eq(dayNotes.id, id)).get() : undefined;
  const res = db.delete(dayNotes).where(eq(dayNotes.id, id)).run();
  if (res.changes > 0 && row && actor) {
    recordAiChange({
      kind: "note_delete",
      actor,
      noteId: id,
      date: row.date,
      title: row.label,
      before: { label: row.label, ...(row.endDate ? { endDate: row.endDate } : {}), ...(row.yearly ? { yearly: true } : {}) },
    });
  }
  return res.changes > 0;
}

/** 全部の注記(バックアップ用) */
export function allDayNotes() {
  return getDb().select().from(dayNotes).orderBy(sql`${dayNotes.date}`).all();
}
