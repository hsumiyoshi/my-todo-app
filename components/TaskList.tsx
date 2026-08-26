"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import { ASSIGNEE_KEY } from "./Sidebar";
import CopyButton from "./CopyButton";
import PriorityChip from "./PriorityChip";
import StatusPicker from "./StatusPicker";
import TaskDetail from "./TaskDetail";
import { usePolling } from "./usePolling";
import type { ApiTask } from "./types";

interface Props {
  status: string;
  /** 検索クエリ。指定時は全ステータス横断で検索する */
  query?: string;
}

function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function assigneeFilter(): string {
  try {
    return localStorage.getItem(ASSIGNEE_KEY) ?? "all";
  } catch {
    return "all";
  }
}

export default function TaskList({ status, query }: Props) {
  const router = useRouter();
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const searching = !!query?.trim();

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (searching) {
      params.set("q", query!.trim());
    } else {
      params.set("status", status);
    }
    const assignee = assigneeFilter();
    if (assignee !== "all") params.set("assignee_type", assignee);
    const res = await fetch(`/api/tasks?${params}`);
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    const data = await res.json();
    setTasks(data.tasks);
  }, [status, query, searching, router]);

  useEffect(() => {
    load();
    const onRefresh = () => load();
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, [load]);

  usePolling(load);

  const patchTask = async (id: string, patch: Record<string, unknown>) => {
    await fetch(`/api/tasks/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };

  if (tasks === null) return <div className="empty">読み込み中…</div>;
  if (tasks.length === 0) {
    return (
      <div className="empty">
        {searching
          ? "検索結果はありません"
          : status === "inbox"
            ? "Inboxは空です"
            : "タスクはありません"}
      </div>
    );
  }

  const today = todayLocal();

  return (
    <div className="task-group">
      {tasks.map((task) => {
        const done = task.status === "done";
        const overdue = task.dueDate !== null && task.dueDate < today && !done;
        const expanded = expandedId === task.id;
        return (
          <div key={task.id} className="row-wrap">
          <div
            className={`row ${done ? "done" : ""} ${expanded ? "expanded" : ""}`}
            onClick={() => setExpandedId(expanded ? null : task.id)}
          >
            <StatusPicker
              status={task.status}
              onChange={(next) => patchTask(task.id, { status: next })}
            />
            <CopyButton
              text={`#${task.seq} ${task.title}`}
              title="ID+タスク名をコピー"
            />
            <PriorityChip
              priority={task.priority}
              onChange={(next) => patchTask(task.id, { priority: next })}
            />
            {task.seq !== null && <span className="task-id">#{task.seq}</span>}
            <span className="row-title">
              {task.title}
              {task.parentTitle && (
                <span className="parent-ref"> ↳ #{task.parentSeq} {task.parentTitle}</span>
              )}
            </span>
            <span className="row-meta">
              {task.subtaskTotal !== undefined && task.subtaskTotal > 0 && (
                <span className="chip chip-progress">
                  {task.subtaskDone}/{task.subtaskTotal}
                </span>
              )}
              {task.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
              {task.project && <span className="chip">{task.project}</span>}
              {task.tags.map((tag) => (
                <span key={tag} className="chip">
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
          {expanded && (
            <div className="row-detail" onClick={(e) => e.stopPropagation()}>
              <TaskDetail id={task.id} initial={task} onClose={() => setExpandedId(null)} />
            </div>
          )}
          </div>
        );
      })}
    </div>
  );
}
