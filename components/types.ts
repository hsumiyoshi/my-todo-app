// クライアント側で使う API レスポンスの型(lib/ はサーバー専用のため別定義)
export interface ApiTask {
  id: string;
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

export const STATUS_LABELS: Record<string, string> = {
  inbox: "インボックス",
  next: "次にやる",
  in_progress: "進行中",
  waiting: "待ち",
  someday: "いつか",
  done: "完了",
  archived: "アーカイブ",
};

/** Linear風のステータスドット色(ダーク/ライト共通で成立する彩度) */
export const STATUS_DOT: Record<string, { color: string; hollow?: boolean; dashed?: boolean }> = {
  inbox: { color: "#8a8f98", dashed: true },
  next: { color: "#8a8f98", hollow: true },
  in_progress: { color: "#f2b202" },
  waiting: { color: "#e07f2e" },
  someday: { color: "#8a8f98", dashed: true },
  done: { color: "#5e6ad2" },
  archived: { color: "#62666d" },
};
