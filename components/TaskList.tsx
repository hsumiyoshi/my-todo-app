"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import CopyButton from "./CopyButton";
import StatusPicker from "./StatusPicker";
import type { ApiTask } from "./types";

interface Props {
  status: string;
  onEdit: (task: ApiTask) => void;
}

function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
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
          <div
            key={task.id}
            className={`row ${done ? "done" : ""}`}
            onClick={() => onEdit(task)}
          >
            <StatusPicker
              status={task.status}
              onChange={(next) => patchTask(task.id, { status: next })}
            />
            <CopyButton
              text={`#${task.seq} ${task.title}`}
              title="ID+タスク名をコピー"
            />
            {task.seq !== null && <span className="task-id">#{task.seq}</span>}
            <span className="row-title">{task.title}</span>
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
                <span
                  className={`meta-date ${overdue ? "overdue" : ""}`}
                  title={overdue ? "期限超過" : "期限"}
                >
                  {overdue && (
                    <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" style={{ verticalAlign: "-1.5px", marginRight: 3 }}>
                      <circle cx="8" cy="8" r="6" />
                      <path d="M8 5v3.5l2 1.5" />
                    </svg>
                  )}
                  {task.dueDate.slice(5).replace("-", "/")}
                </span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
