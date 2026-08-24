"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import { STATUS_LABELS, type ApiTask } from "./types";

interface Props {
  view: "today" | "inbox" | "due";
}

const TRIAGE_ACTIONS: { label: string; patch: Record<string, unknown> }[] = [
  { label: "次にやる", patch: { status: "next" } },
  { label: "今日やる", patch: { status: "next", scheduledDate: "today" } },
  { label: "いつか", patch: { status: "someday" } },
  { label: "待ち", patch: { status: "waiting" } },
];

function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export default function TaskList({ view }: Props) {
  const router = useRouter();
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/tasks?view=${view}`);
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    const data = await res.json();
    setTasks(data.tasks);
  }, [view, router]);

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
    load();
  };

  const removeTask = async (id: string) => {
    if (!confirm("このタスクを削除しますか?")) return;
    await fetch(`/api/tasks/${id}`, { method: "DELETE" });
    load();
  };

  if (tasks === null) return <div className="empty">読み込み中…</div>;
  if (tasks.length === 0) {
    return (
      <div className="empty">
        {view === "inbox" ? "インボックスは空です 🎉" : "タスクはありません"}
      </div>
    );
  }

  const today = todayLocal();

  return (
    <div className="task-list">
      {tasks.map((task) => {
        const overdue = task.dueDate !== null && task.dueDate < today && task.status !== "done";
        return (
          <div key={task.id} className={`task-row ${task.status === "done" ? "done" : ""}`}>
            <input
              type="checkbox"
              checked={task.status === "done"}
              onChange={() =>
                patchTask(task.id, { status: task.status === "done" ? "next" : "done" })
              }
              aria-label="完了"
            />
            <div className="task-main">
              <div className="task-title" onClick={() => router.push(`/tasks/${task.id}`)}>
                {task.title}
              </div>
              <div className="task-meta">
                {view !== "inbox" && (
                  <span className="badge">{STATUS_LABELS[task.status] ?? task.status}</span>
                )}
                {task.dueDate && (
                  <span className={`badge ${overdue ? "overdue" : ""}`}>期限 {task.dueDate}</span>
                )}
                {task.scheduledDate && <span className="badge">予定 {task.scheduledDate}</span>}
                {task.assigneeType === "ai" && <span className="badge ai">AI</span>}
                {task.project && <span className="badge">{task.project}</span>}
                {task.tags.map((tag) => (
                  <span key={tag} className="badge">
                    #{tag}
                  </span>
                ))}
              </div>
              {view === "inbox" && (
                <div className="triage">
                  {TRIAGE_ACTIONS.map((action) => (
                    <button
                      key={action.label}
                      className="btn small"
                      onClick={() => patchTask(task.id, action.patch)}
                    >
                      {action.label}
                    </button>
                  ))}
                  <button className="btn small danger" onClick={() => removeTask(task.id)}>
                    削除
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
