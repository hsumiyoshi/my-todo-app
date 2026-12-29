import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { AI_CHANGE_FIELDS, type AiChangeKind } from "./aiChangeText";
import { noteAppChange } from "./live/changes";

/**
 * AI が変えた物(#1227)の記録を書く側。人間は「AI が裏で足したり変えたりして、何がどこで変わったか追えない」と書いた。
 * AI が人間の物(人間の担当のタスク・日の注記)を足した・変えた・消した時に、1行を残す。
 * タスクと注記の書き込み(lib/tasks.ts・lib/days.ts)から呼ぶので、データベースのほかは何も読まない(読み返す側は lib/aiChanges.ts)
 */

export interface AiChangeInput {
  kind: AiChangeKind;
  actor: string;
  taskId?: string;
  seq?: number | null;
  title?: string;
  noteId?: number;
  date?: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/** 1行を残す。AI でない書き込み(人間・自動処理)は残さない */
export function recordAiChange(input: AiChangeInput): void {
  if (!input.actor.startsWith("ai:")) return;
  const json = (v: Record<string, unknown> | null | undefined) => (v && Object.keys(v).length ? JSON.stringify(v) : null);
  getDb().run(sql`INSERT INTO ai_changes (at, actor, kind, task_id, seq, title, note_id, date, before, after)
    VALUES (${new Date().toISOString()}, ${input.actor}, ${input.kind}, ${input.taskId ?? null}, ${input.seq ?? null}, ${input.title ?? null},
      ${input.noteId ?? null}, ${input.date ?? null}, ${json(input.before)}, ${json(input.after)})`);
  // 声の相手(Claude アプリ)が変えた物は、秘書の窓のカードにも載せる(#1825)
  const { kind, taskId } = input;
  if (taskId && (kind === "task_add" || kind === "task_change" || kind === "task_delete")) noteAppChange({ ...input, kind, taskId, title: input.title ?? "" });
}

/**
 * クローン(#1261 の段3)が、人間の代わりに質問に答えた事を残す。人間は「AI が変えた物」でも見られる。
 * 「AI に一言」は、クローンが次の下書きの回に読む(lib/clone/drafts.ts の cloneLessons)
 */
export function recordCloneAnswer(input: { taskId: string; seq: number | null; title: string; question: string; answer: string }): void {
  const before = JSON.stringify({ question: input.question.length > 120 ? `${input.question.slice(0, 119)}…` : input.question });
  const after = JSON.stringify({ answer: input.answer });
  getDb().run(sql`INSERT INTO ai_changes (at, actor, kind, task_id, seq, title, note_id, date, before, after)
    VALUES (${new Date().toISOString()}, 'clone', 'clone_answer', ${input.taskId}, ${input.seq}, ${input.title}, NULL, NULL, ${before}, ${after})`);
}

/** タグは JSON の文字で持つので、記録には配列で入れる(読む時に分けなくてよいように) */
function plain(field: string, v: unknown): unknown {
  if (field !== "tags" || typeof v !== "string") return v ?? null;
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

/**
 * タスクの更新で、記録に載せる欄の前と後(変えた欄だけ)。載せる物が無ければ null。
 * - skipStatus: AI が自分の作業の出入り(作業中にした・手を引いた)で動かした状態は、占有なので載せない
 * - 判断待ちへの出入りと、「質問: …」の待ち相手は、質問の動きなので載せない
 */
export function taskChangeDiff(
  existing: Record<string, unknown>,
  changes: Record<string, unknown>,
  skipStatus: boolean
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const k of AI_CHANGE_FIELDS) {
    if (!(k in changes) || changes[k] === existing[k]) continue;
    if (k === "status" && (skipStatus || existing[k] === "waiting" || changes[k] === "waiting")) continue;
    if (k === "waitingFor" && [existing[k], changes[k]].some((v) => typeof v === "string" && v.startsWith("質問:"))) continue;
    before[k] = plain(k, existing[k]);
    after[k] = plain(k, changes[k]);
  }
  return Object.keys(after).length ? { before, after } : null;
}

/** 足したタスクの、記録に載せる欄(空の欄は載せない) */
export function taskAddFields(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ["title", "status", "scheduledDate", "dueDate", "timeBlockStart", "timeBlockEnd"]) {
    if (row[k] !== null && row[k] !== undefined && row[k] !== "") out[k] = row[k];
  }
  return out;
}
