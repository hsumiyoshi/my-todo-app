/**
 * AIのおすすめ(#401)の型と決まり。画面からも読むので、データベースに触らない
 */

/** remind: 今あるタスクのリマインド / new: まだ無いことの提案 */
export const KINDS = ["remind", "new"] as const;
export type SuggestionKind = (typeof KINDS)[number];

/** open: 答え待ち / today: 今日やる / later: 後で / dismissed: 要らない / tasked: タスクにした / expired: 次のおすすめが来て下げた */
export const STATES = ["open", "today", "later", "dismissed", "tasked", "expired"] as const;
export type SuggestionState = (typeof STATES)[number];

/** 押せる答え。リマインドは今日やる・後で・要らない、提案はタスクにする・要らない */
export const ACTIONS: Record<SuggestionKind, readonly string[]> = {
  remind: ["today", "later", "dismiss"],
  new: ["task", "dismiss"],
};

/** 1回に出せる数 */
export const LIMITS: Record<SuggestionKind, number> = { remind: 3, new: 2 };

/** 文の長さの上限 */
export const MAX_LEN = { title: 100, reason: 200, step: 120 } as const;

export const KIND_LABELS: Record<SuggestionKind, string> = {
  remind: "今あるタスク",
  new: "新しくやってみては",
};

export interface Suggestion {
  id: number;
  batch: string;
  kind: SuggestionKind;
  taskId: string | null;
  /** リマインドの対象(出した後に消えた時は null) */
  task: { seq: number | null; status: string; dueDate: string | null; scheduledDate: string | null } | null;
  title: string;
  reason: string;
  step: string | null;
  state: SuggestionState;
  createdTaskId: string | null;
  createdBy: string;
  createdAt: string;
  answeredAt: string | null;
  notifiedAt: string | null;
}
