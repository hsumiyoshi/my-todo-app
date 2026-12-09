import { aiDisplayName } from "./aiName";

/**
 * AI が変えた物(#1227)を、ふつうの日本語の1文にする。
 * 画面(AI が変えた物)と、AI に返す覚え書き(lessons の what)の両方で使う。
 * データベースに触れない(画面の部品からも読むため)
 */

/** clone_answer は、クローン(#1261 の段3)が人間の代わりに質問に答えた物(actor = clone) */
export type AiChangeKind = "task_add" | "task_change" | "task_delete" | "note_add" | "note_delete" | "clone_answer";

/** 記録する欄。人間が見て分かる、タスクの中身と置き場だけ(並べ替え・占有・AI の要約などは載せない) */
export const AI_CHANGE_FIELDS = [
  "title",
  "description",
  "dueDate",
  "scheduledDate",
  "timeBlockStart",
  "timeBlockEnd",
  "status",
  "waitingFor",
  "assigneeType",
  "assigneeId",
  "tags",
  "project",
  "priority",
  "estimateMin",
] as const;

export const AI_CHANGE_LABELS: Record<string, string> = {
  title: "題名",
  description: "説明",
  dueDate: "締切",
  scheduledDate: "予定日",
  timeBlockStart: "時間枠",
  timeBlockEnd: "時間枠の終わり",
  status: "状態",
  waitingFor: "待ち相手",
  assigneeType: "担当",
  assigneeId: "担当のAI",
  tags: "タグ",
  project: "プロジェクト",
  priority: "優先度",
  estimateMin: "見積もり",
};

const STATUS_LABELS: Record<string, string> = {
  inbox: "Inbox",
  backlog: "Backlog",
  todo: "Todo",
  doing: "作業中",
  waiting: "判断待ち",
  waiting_ext: "他者待ち",
  done: "完了",
  archived: "Archive",
};

/** 説明の文に入れる物の形(API の項目の一部) */
export interface AiChangeTextInput {
  kind: AiChangeKind;
  seq?: number | null;
  title: string;
  date?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

const short = (s: string, n = 30) => (s.length > n ? `${s.slice(0, n)}…` : s);
/** YYYY-MM-DD → 12/9 */
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
/** YYYY-MM-DDTHH:MM → 10:00 */
const hm = (d: string) => `${Number(d.slice(11, 13))}:${d.slice(14, 16)}`;
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isDateTime = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v);

/** 欄の値を、人間が読む形にする。空は「なし」 */
export function aiChangeValue(field: string, v: unknown, aliases: Record<string, string> = {}): string {
  if (v === null || v === undefined || v === "") return "なし";
  if (field === "dueDate" || field === "scheduledDate") return isDate(v) ? md(v) : String(v);
  if (field === "timeBlockStart" || field === "timeBlockEnd") return isDateTime(v) ? `${md(v)} ${hm(v)}` : String(v);
  if (field === "status") return STATUS_LABELS[String(v)] ?? String(v);
  if (field === "assigneeType") return v === "ai" ? "AI" : "自分";
  if (field === "assigneeId") return aiDisplayName(String(v).replace(/^ai:/, ""), aliases);
  if (field === "tags") {
    const list = Array.isArray(v) ? v : [];
    return list.length ? list.map((t) => `#${t}`).join(" ") : "なし";
  }
  if (field === "priority") return `P${v}`;
  if (field === "estimateMin") return `${v}分`;
  return `「${short(String(v))}」`;
}

/** 時間枠の始まりと終わりを1つにする(12/9 10:00–11:00)。終わりが無ければ始まりだけ */
function blockValue(start: unknown, end: unknown): string {
  if (!isDateTime(start)) return "なし";
  return isDateTime(end) ? `${md(start)} ${hm(start)}–${hm(end)}` : `${md(start)} ${hm(start)}`;
}

/** 変えた欄ごとの「予定日を 12/9 → 12/10」。変える前の値が無い記録は「予定日を 12/10」 */
function fieldClauses(item: AiChangeTextInput, aliases: Record<string, string>): { clauses: string[]; description: boolean } {
  const after = item.after ?? {};
  const before = item.before ?? null;
  const has = (k: string) => k in after || (!!before && k in before);
  const clauses: string[] = [];
  for (const k of AI_CHANGE_FIELDS) {
    if (!has(k) || k === "description" || k === "timeBlockEnd") continue;
    const label = AI_CHANGE_LABELS[k];
    const value = (src: Record<string, unknown>) =>
      k === "timeBlockStart" ? blockValue(src.timeBlockStart, src.timeBlockEnd) : aiChangeValue(k, src[k], aliases);
    clauses.push(before ? `${label}を ${value(before)} → ${value(after)}` : `${label}を ${value(after)}`);
  }
  // 時間枠の終わりだけを動かした時は、終わりの時刻だけを出す
  if (has("timeBlockEnd") && !has("timeBlockStart")) {
    const end = (src: Record<string, unknown>) => (isDateTime(src.timeBlockEnd) ? hm(src.timeBlockEnd) : "なし");
    clauses.push(before ? `時間枠の終わりを ${end(before)} → ${end(after)}` : `時間枠の終わりを ${end(after)}`);
  }
  return { clauses, description: has("description") };
}

/** 項目を1文にする。例:「12/9 に注記『…』を足した」「#123「…」の予定日を 12/9 → 12/10 にした」 */
export function describeAiChange(item: AiChangeTextInput, aliases: Record<string, string> = {}): string {
  const head = `${item.seq != null ? `#${item.seq}` : ""}「${short(item.title)}」`;
  const after = item.after ?? {};
  switch (item.kind) {
    case "task_add": {
      const parts: string[] = [];
      if (after.timeBlockStart) parts.push(`時間枠 ${blockValue(after.timeBlockStart, after.timeBlockEnd)}`);
      else if (after.scheduledDate) parts.push(`予定日 ${aiChangeValue("scheduledDate", after.scheduledDate)}`);
      if (after.dueDate) parts.push(`締切 ${aiChangeValue("dueDate", after.dueDate)}`);
      if (after.status) parts.push(aiChangeValue("status", after.status));
      return `${head}を足した${parts.length ? `(${parts.join("・")})` : ""}`;
    }
    case "task_delete":
      return `${head}を消した`;
    case "clone_answer":
      return `${head}の質問に「${short(String(after.answer ?? ""))}」と答えた`;
    case "note_add":
    case "note_delete": {
      const end = typeof after.endDate === "string" ? after.endDate : item.before && typeof item.before.endDate === "string" ? item.before.endDate : null;
      const day = item.date ? `${md(item.date)}${end && isDate(end) ? `〜${md(end)}` : ""}` : "";
      const yearly = after.yearly === true || item.before?.yearly === true ? "毎年の " : "";
      return item.kind === "note_add" ? `${yearly}${day} に注記『${short(item.title)}』を足した` : `${yearly}${day} の注記『${short(item.title)}』を消した`;
    }
    default: {
      const { clauses, description } = fieldClauses(item, aliases);
      if (clauses.length === 0) return description ? `${head}の説明を書き換えた` : `${head}を変えた`;
      return `${head}の${clauses.join("、")} にした${description ? "。説明も書き換えた" : ""}`;
    }
  }
}
