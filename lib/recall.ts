import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { ValidationError } from "./tasks";
import { dayDigestOf } from "./voice/store";

/**
 * きのうの会話を思い出す札と、自分だけの日記(#1215)。
 * 人間は「会話を定期的に思い出すと、日記のように脳の体力が付きそう」と書き、「毎日・まとめを読むだけ・書いた文は自分だけの日記に残す」を選んだ。
 *
 * - ホームに1日1枚だけ出す。中身は、聞き取りAIが毎朝書く「1日のまとめ」をそのまま使う(AI の費用は増えない)
 * - 1度見た後は1行にたたむ。閉じたら、その日の分はもう出さない。見なかった日の分は溜めない
 * - 書いた文は、人間の画面だけが読み書きする。AI の鍵・MCP・書き出し・秘書の道具からは読めない
 */

/** 一言の長さの上限 */
export const NOTE_MAX = 1000;

export interface RecallCard {
  /** 会話のあった日(きのう) */
  day: string;
  /** その日の会話のまとめ */
  text: string;
  /** 自分で書いた一言。無ければ空 */
  note: string;
  /** もう1度見たか(見た後は1行にたたんで出す) */
  seen: boolean;
}
export interface DayNote {
  day: string;
  note: string;
  updatedAt: string;
}

type Row = { day: string; note: string; seen_at: string | null; closed_at: string | null; updated_at: string };
const rowOf = (day: string) => getDb().get<Row | undefined>(sql`SELECT day, note, seen_at, closed_at, updated_at FROM day_recalls WHERE day = ${day}`);

/** 日付に日数を足す(YYYY-MM-DD) */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 今日出す札。まとめがまだ無い時・会話の無い日・もう閉じた時は null */
export function recallCard(today: string): RecallCard | null {
  const day = addDays(today, -1);
  const text = dayDigestOf(day);
  if (!text) return null;
  const row = rowOf(day);
  if (row?.closed_at) return null;
  return { day, text, note: row?.note ?? "", seen: !!row?.seen_at };
}

/** 送られた日を確かめる。実在する日付で、今日まで(先の日の日記は書けない) */
export function recallDay(raw: unknown, today: string): string {
  const ok = typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) && addDays(raw, 0) === raw;
  if (!ok) throw new ValidationError("日付は YYYY-MM-DD で送ってください");
  if (raw > today) throw new ValidationError("先の日の分は書けません");
  return raw;
}

/** 札を見た・閉じた印を付ける。最初の時刻を残す */
export function markRecall(day: string, what: "seen" | "closed", now = new Date()): void {
  const at = now.toISOString();
  const seen = at;
  const closed = what === "closed" ? at : null;
  getDb().run(sql`INSERT INTO day_recalls (day, note, seen_at, closed_at, created_at, updated_at) VALUES (${day}, '', ${seen}, ${closed}, ${at}, ${at})
    ON CONFLICT(day) DO UPDATE SET seen_at = COALESCE(seen_at, excluded.seen_at), closed_at = COALESCE(closed_at, excluded.closed_at)`);
}

/** 一言を残す。空にすると消える(見た・閉じた印は残る) */
export function saveDayNote(day: string, raw: unknown, now = new Date()): string {
  if (typeof raw !== "string") throw new ValidationError("一言は文字で送ってください");
  const note = raw.trim();
  if (note.length > NOTE_MAX) throw new ValidationError(`一言は${NOTE_MAX}字までです`);
  const at = now.toISOString();
  getDb().run(sql`INSERT INTO day_recalls (day, note, created_at, updated_at) VALUES (${day}, ${note}, ${at}, ${at})
    ON CONFLICT(day) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at`);
  return note;
}

/** 書いた日記。新しい日から */
export function listDayNotes(limit = 400): DayNote[] {
  return getDb()
    .all<Row>(sql`SELECT day, note, seen_at, closed_at, updated_at FROM day_recalls WHERE note != '' ORDER BY day DESC LIMIT ${limit}`)
    .map((r) => ({ day: r.day, note: r.note, updatedAt: r.updated_at }));
}
