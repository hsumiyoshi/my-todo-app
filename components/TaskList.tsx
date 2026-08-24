"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import { STATUS_DOT, type ApiTask } from "./types";

interface Props {
  status: string;
  onEdit: (id: string) => void;
}

const TRIAGE_ACTIONS: { label: string; patch: Record<string, unknown> }[] = [
  { label: "Todo", patch: { status: "todo" } },
  { label: "今日やる", patch: { status: "todo", scheduledDate: "today" } },
  { label: "Backlog", patch: { status: "backlog" } },
  { label: "Waiting", patch: { status: "waiting" } },
];

function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export function StatusDot({ status }: { status: string }) {
  const spec = STATUS_DOT[status] ?? STATUS_DOT.todo;
  return (
    <span
      className={`status-dot ${spec.hollow || spec.dashed ? "hollow" : ""} ${
        spec.dashed ? "dashed" : ""
      }`}
      style={{ color: spec.color }}
    />
  );
}

export default function TaskList({ status, onEdit }: Props) {
  const router = useRouter();
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/tasks?status=${status}`);
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    const data = await res.json();
    setTasks(data.tasks);
  }, [status, router]);

  useEffect(() => {
    load();
    const onRefresh = () => load();
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, [load]);

  const patchTask = async (id: string, patch: Record<string, unknown>) => {
    const body = { ...patch };
    if (body.scheduledDate === "today") body.scheduledDate = todayLocal();
    await fetch(`/api/tasks/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };

  const removeTask = async (id: string) => {
    if (!confirm("このタスクを削除しますか?")) return;
    await fetch(`/api/tasks/${id}`, { method: "DELETE" });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };

  if (tasks === null) return <div className="empty">読み込み中…</div>;
  if (tasks.length === 0) {
    return (
      <div className="empty">{status === "inbox" ? "Inboxは空です" : "タスクはありません"}</div>
    );
  }

  const today = todayLocal();

  return (
    <div className="task-group">
      {tasks.map((task) => {
        const done = task.status === "done";
        const overdue = task.dueDate !== null && task.dueDate < today && !done;
        return (
          <div key={task.id} className={`row ${done ? "done" : ""}`}>
            <button
              className={`check ${done ? "checked" : ""}`}
              aria-label="完了"
              onClick={() => patchTask(task.id, { status: done ? "todo" : "done" })}
            >
              <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 8.5 6.5 12 13 4.5" />
              </svg>
            </button>
            <span className="row-title" onClick={() => onEdit(task.id)}>
              {task.title}
            </span>
            <span className="row-meta">
              {task.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
              {task.project && <span className="chip">{task.project}</span>}
              {task.tags.map((tag) => (
                <span key={tag} className="chip chip-tag">
                  #{tag}
                </span>
              ))}
              {task.scheduledDate && (
                <span className="meta-date">予定 {task.scheduledDate.slice(5).replace("-", "/")}</span>
              )}
              {task.dueDate && (
                <span className={`meta-date ${overdue ? "overdue" : ""}`}>
                  {overdue ? "期限超過 " : ""}
                  {task.dueDate.slice(5).replace("-", "/")}
                </span>
              )}
            </span>
            {status === "inbox" && (
              <span className="row-actions">
                {TRIAGE_ACTIONS.map((action) => (
                  <button
                    key={action.label}
                    className="ghost-btn"
                    onClick={() => patchTask(task.id, action.patch)}
                  >
                    {action.label}
                  </button>
                ))}
                <button className="ghost-btn danger" onClick={() => removeTask(task.id)}>
                  削除
                </button>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
