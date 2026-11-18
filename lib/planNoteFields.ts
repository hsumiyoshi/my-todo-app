/**
 * 計画のメモ(#736)の欄の名前と上限。画面(ブラウザ)からも読むので、データベースを読まない物だけを置く。
 * 書き込みは lib/planNotes.ts
 */
export const NOTE_FIELDS = ["purpose", "finish", "why"] as const;
export type NoteField = (typeof NOTE_FIELDS)[number];
export const NOTE_LABELS: Record<NoteField, string> = { purpose: "目的", finish: "終わりの形", why: "切り方の考え" };
/** 1行の長さの上限。長い文は計画のタスクの説明に書く */
export const NOTE_MAX = 200;
