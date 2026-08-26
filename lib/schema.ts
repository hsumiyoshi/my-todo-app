import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";

export const tasks = sqliteTable("tasks", {
  id: text("id").primaryKey(),
  seq: integer("seq"),
  title: text("title").notNull(),
  description: text("description"),
  status: text("status").notNull().default("inbox"),
  dueDate: text("due_date"),
  scheduledDate: text("scheduled_date"),
  timeBlockStart: text("time_block_start"),
  timeBlockEnd: text("time_block_end"),
  estimateMin: integer("estimate_min"),
  actualMin: integer("actual_min"),
  project: text("project"),
  tags: text("tags"),
  priority: integer("priority"),
  parentId: text("parent_id"),
  acceptance: text("acceptance"),
  links: text("links"),
  assigneeType: text("assignee_type").notNull().default("human"),
  waitingFor: text("waiting_for"),
  sortOrder: real("sort_order"),
  createdBy: text("created_by").notNull(),
  updatedBy: text("updated_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  completedAt: text("completed_at"),
});

export const activityLog = sqliteTable("activity_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: text("task_id").notNull(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  detail: text("detail"),
  createdAt: text("created_at").notNull(),
});

export type TaskRow = typeof tasks.$inferSelect;
export type ActivityRow = typeof activityLog.$inferSelect;

export const TASK_STATUSES = [
  "inbox",
  "backlog",
  "todo",
  "doing",
  "done",
  "waiting",
  "waiting_ext",
  "archived",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const OPEN_STATUSES: TaskStatus[] = [
  "inbox",
  "backlog",
  "todo",
  "doing",
  "waiting",
  "waiting_ext",
];
