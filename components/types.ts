// クライアント側で使う API レスポンスの型(lib/ はサーバー専用のため別定義)
export interface ApiTask {
  id: string;
  seq: number | null;
  title: string;
  description: string | null;
  status: string;
  dueDate: string | null;
  scheduledDate: string | null;
  timeBlockStart: string | null;
  timeBlockEnd: string | null;
  estimateMin: number | null;
  actualMin: number | null;
  project: string | null;
  tags: string[];
  priority: number | null;
  parentId: string | null;
  acceptance: string | null;
  links: string[];
  assigneeType: string;
  waitingFor: string | null;
  sortOrder: number | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  subtaskTotal?: number;
  subtaskDone?: number;
  parentSeq?: number | null;
  parentTitle?: string | null;
}

export interface ApiActivity {
  id: number;
  taskId: string;
  actor: string;
  action: string;
  detail: string | null;
  createdAt: string;
}

/** サイドバー・一覧の表示順 */
export const STATUS_ORDER = [
  "inbox",
  "backlog",
  "todo",
  "doing",
  "waiting",
  "waiting_ext",
  "done",
  "archived",
] as const;

export const STATUS_LABELS: Record<string, string> = {
  inbox: "Inbox",
  backlog: "Backlog",
  todo: "Todo",
  doing: "Doing",
  done: "Done",
  waiting: "判断待ち",
  waiting_ext: "他者待ち",
  archived: "Archived",
  // 旧体系(履歴表示用)
  next: "Todo",
  in_progress: "Doing",
  someday: "Backlog",
};

/** Linear風のステータスドット色(ダーク/ライト共通で成立する彩度) */
export const STATUS_DOT: Record<string, { color: string; hollow?: boolean; dashed?: boolean }> = {
  inbox: { color: "#8a8f98", dashed: true },
  backlog: { color: "#8a8f98", hollow: true },
  todo: { color: "#4c9ae8", hollow: true },
  doing: { color: "#f2b202" },
  done: { color: "#5e6ad2" },
  waiting: { color: "#e07f2e" },
  waiting_ext: { color: "#e07f2e", hollow: true },
  archived: { color: "#62666d" },
};

/** 優先度 P0(緊急)〜P3(低)。null = 未設定 */
export const PRIORITY_COLORS: Record<number, string> = {
  0: "#d0454c",
  1: "#e8973a",
  2: "#4c9ae8",
  3: "#8a8f98",
};

/** クリックでの巡回順: なし → P1 → P2 → P3 → P0 → なし */
export function nextPriority(current: number | null): number | null {
  if (current === null) return 1;
  if (current === 1) return 2;
  if (current === 2) return 3;
  if (current === 3) return 0;
  return null;
}
