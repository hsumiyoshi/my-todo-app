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
  "done",
  "archived",
] as const;

export const STATUS_LABELS: Record<string, string> = {
  inbox: "Inbox",
  backlog: "Backlog",
  todo: "Todo",
  doing: "Doing",
  done: "Done",
  waiting: "Waiting",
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
  archived: { color: "#62666d" },
};
