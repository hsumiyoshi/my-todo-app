import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { planLabel } from "./planLabel";
import { ValidationError } from "./tasks";
import { NAME_MAX, NOTE_FIELDS, NOTE_LABELS, NOTE_MAX, noteMax, type NoteField } from "./planNoteFields";

/**
 * 計画のメモ(#736)。計画ごとに「目的」「終わりの形」「切り方の考え」を1行ずつ持つ。
 * 人間は「どういう計画でタスクを切るか・切っているかを、テーマ単体の切り口で整理・閲覧できる場所がない」と書いた。
 * 計画そのものは今までどおりタスクから見つける(lib/plans.ts)。ここで覚えるのはメモだけ。
 * 人間も AI も書ける(AI は何段かの計画を作る時に書く。MCP の set_plan_note)。
 * 「名前」(#1501)は、計画カードとテーマのページに出す名前。段の題名の【名前】は変えない
 */

export { NAME_MAX, NOTE_FIELDS, NOTE_LABELS, NOTE_MAX, type NoteField };

export interface PlanNote {
  key: string;
  /** 画面に出す計画の名前(#1501)。空なら、タスクから見つけた名前を出す */
  name: string;
  purpose: string;
  finish: string;
  why: string;
  updatedBy: string;
  updatedAt: string;
}

type Row = { key: string; name: string; purpose: string; finish: string; why: string; updated_by: string; updated_at: string };
const toNote = (r: Row): PlanNote => ({ key: r.key, name: r.name, purpose: r.purpose, finish: r.finish, why: r.why, updatedBy: r.updated_by, updatedAt: r.updated_at });

/** 計画のキーの形(親子は親のタスクID、【名前】は "label:名前"、前提のつながりは "deps:番号") */
const KEY_RE = /^(label:.{1,100}|deps:\d{1,6}|[0-9a-f-]{36})$/;

export function planNotes(keys?: string[]): Map<string, PlanNote> {
  const db = getDb();
  const rows = db.all<Row>(sql`SELECT key, name, purpose, finish, why, updated_by, updated_at FROM plan_notes`);
  const want = keys ? new Set(keys) : null;
  return new Map(rows.filter((r) => !want || want.has(r.key)).map((r) => [r.key, toNote(r)]));
}

/**
 * メモを書く。渡した欄だけを変える(渡さない欄はそのまま)。名前と3つの欄がどれも空になったら消す(空の記録を残さない)。
 * 改行は1行にまとめる(1行ずつ書く決まり。長い文は説明へ)
 */
export function setPlanNote(key: unknown, patch: Partial<Record<NoteField, unknown>>, actor: string, now = new Date()): PlanNote | null {
  if (typeof key !== "string" || !KEY_RE.test(key)) throw new ValidationError("計画のキーが正しくありません");
  const before = planNotes([key]).get(key);
  const next: Record<NoteField, string> = { name: before?.name ?? "", purpose: before?.purpose ?? "", finish: before?.finish ?? "", why: before?.why ?? "" };
  for (const f of NOTE_FIELDS) {
    const v = patch[f];
    if (v === undefined) continue;
    if (v !== null && typeof v !== "string") throw new ValidationError(`${NOTE_LABELS[f]}は文字で送ってください`);
    const line = (v ?? "").replace(/\s*\n\s*/g, " ").trim();
    const max = noteMax(f);
    if (line.length > max) {
      throw new ValidationError(
        f === "name" ? `名前は${max}字までです(スマホで1行に収まる長さ。目安は16字)` : `${NOTE_LABELS[f]}は${max}字までです(長い文は、計画のタスクの説明に書いてください)`
      );
    }
    next[f] = line;
  }
  const db = getDb();
  if (NOTE_FIELDS.every((f) => next[f] === "")) {
    db.run(sql`DELETE FROM plan_notes WHERE key = ${key}`);
    return null;
  }
  const at = now.toISOString();
  db.run(sql`INSERT INTO plan_notes (key, name, purpose, finish, why, updated_by, updated_at)
    VALUES (${key}, ${next.name}, ${next.purpose}, ${next.finish}, ${next.why}, ${actor}, ${at})
    ON CONFLICT(key) DO UPDATE SET name = excluded.name, purpose = excluded.purpose, finish = excluded.finish, why = excluded.why,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at`);
  return { key, ...next, updatedBy: actor, updatedAt: at };
}

/**
 * AI が渡す計画の呼び方から、キーを決める(MCP の set_plan_note)。
 * - 「【展示会】」「展示会」: 題名の頭の【名前】の計画
 * - 「#123」「123」: その番号のタスク。サブタスクがあれば親子の計画、無ければそのタスクの【名前】の計画
 * - 「label:…」「deps:…」・タスクID: そのまま
 */
export function planKeyFor(ref: unknown): string {
  if (typeof ref !== "string" || !ref.trim()) throw new ValidationError("plan に計画の名前か番号を渡してください");
  const r = ref.trim();
  if (KEY_RE.test(r)) return r;
  const num = /^#?(\d{1,6})$/.exec(r);
  if (num) {
    const db = getDb();
    const task = db.get<{ id: string; title: string }>(sql`SELECT id, title FROM tasks WHERE seq = ${Number(num[1])}`);
    if (!task) throw new ValidationError(`#${num[1]} のタスクがありません`);
    const child = db.get<{ id: string }>(sql`SELECT id FROM tasks WHERE parent_id = ${task.id} AND status != 'archived' LIMIT 1`);
    if (child) return task.id;
    const label = planLabel(task.title);
    if (label) return `label:${label}`;
    throw new ValidationError(`#${num[1]} は、サブタスクを持つ親でも、題名の頭に【名前】のあるタスクでもありません`);
  }
  const name = r.replace(/^【/, "").replace(/】$/, "").trim();
  if (!name) throw new ValidationError("計画の名前が空です");
  return `label:${name}`;
}
