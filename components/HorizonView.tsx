"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import ActivityBell from "./ActivityBell";
import QuestionBell from "./QuestionBell";
import QuickAdd, { REFRESH_EVENT } from "./QuickAdd";
import ReminderBell from "./ReminderBell";
import PriorityChip from "./PriorityChip";
import StatusPicker from "./StatusPicker";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import { ASSIGNEE_KEY } from "./Sidebar";
import type { ApiTask } from "./types";

interface StaleItem {
  kind: string;
  label: string;
  task: ApiTask;
}

interface FamilyEvent {
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  calendar: string;
}

function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

type GroupKey = "overdue" | "today" | "tomorrow" | "week" | "later" | "none";

const GROUP_LABELS: Record<GroupKey, string> = {
  overdue: "期限超過",
  today: "今日",
  tomorrow: "明日",
  week: "今週",
  later: "来週以降",
  none: "期限なし",
};

const GROUP_ORDER: GroupKey[] = ["overdue", "today", "tomorrow", "week", "later", "none"];

/** 期限を軸にしたデフォルトビュー + 停滞レーダー */
export default function HorizonView() {
  const router = useRouter();
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  const [stale, setStale] = useState<StaleItem[]>([]);
  const [familyEvents, setFamilyEvents] = useState<FamilyEvent[]>([]);
  const [modalTask, setModalTask] = useState<ApiTask | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        status: "inbox,backlog,todo,doing,waiting,waiting_ext",
      });
      try {
        const assignee = localStorage.getItem(ASSIGNEE_KEY) ?? "all";
        if (assignee !== "all") params.set("assignee_type", assignee);
      } catch {
        // ストレージ不可なら全部
      }
      const [tRes, rRes] = await Promise.all([
        fetch(`/api/tasks?${params}`),
        fetch("/api/radar"),
      ]);
      if (tRes.status === 401) {
        router.push("/login");
        return;
      }
      if (tRes.ok) setTasks((await tRes.json()).tasks);
      if (rRes.ok) setStale((await rRes.json()).stale);
      // 家族カレンダー(未設定なら空が返るだけ)
      const fRes = await fetch("/api/family?days=2");
      if (fRes.ok) setFamilyEvents((await fRes.json()).events ?? []);
    } catch {
      // ポーリングで回復する
    }
  }, [router]);

  useEffect(() => {
    load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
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

  const today = todayLocal();
  const tomorrow = addDays(today, 1);
  // 「今週」はローリング7日ではなく今度の日曜まで
  const weekEnd = addDays(today, (7 - new Date(`${today}T00:00:00`).getDay()) % 7);

  const groups: Record<GroupKey, ApiTask[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    week: [],
    later: [],
    none: [],
  };
  // レーダーに載せたタスクはグループ側から除外(同じタスクが同一画面で二重に騒がない)
  const radar = stale.slice(0, 3);
  const radarIds = new Set(radar.map((s) => s.task.id));
  for (const t of tasks ?? []) {
    if (radarIds.has(t.id)) continue;
    // Backlogで日付が未来のタスク(浮上待ち)はホライズンには出さない
    const snoozeDate = t.scheduledDate ?? t.dueDate;
    if (t.status === "backlog" && snoozeDate && snoozeDate > today) continue;
    if (!t.dueDate) groups.none.push(t);
    else if (t.dueDate < today) groups.overdue.push(t);
    else if (t.dueDate === today) groups.today.push(t);
    else if (t.dueDate === tomorrow) groups.tomorrow.push(t);
    else if (t.dueDate <= weekEnd) groups.week.push(t);
    else groups.later.push(t);
  }
  for (const key of GROUP_ORDER) {
    groups[key].sort(
      (a, b) =>
        (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
        (a.priority ?? 9) - (b.priority ?? 9)
    );
  }

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">ホライズン</h1>
        <div className="header-tools">
          <QuestionBell />
          <ReminderBell />
          <ActivityBell />
        </div>
      </div>
      <QuickAdd />

      {familyEvents.length > 0 && (
        <div className="family-strip">
          <span className="family-icon">👨‍👩‍👧</span>
          {familyEvents.slice(0, 4).map((ev, i) => {
            const d = new Date(ev.start);
            const isToday = d.toLocaleDateString("sv-SE") === today;
            return (
              <span key={i} className="family-event">
                <span className="family-when">
                  {isToday ? "今日" : "明日"}
                  {!ev.allDay &&
                    ` ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`}
                </span>
                {ev.title}
              </span>
            );
          })}
          {familyEvents.length > 4 && (
            <span className="family-more">ほか{familyEvents.length - 4}件</span>
          )}
        </div>
      )}

      {radar.length > 0 && (
        <div className="radar">
          {radar.map((item) => (
            <button
              key={item.task.id}
              className="radar-item"
              onClick={() => setModalTask(item.task)}
            >
              <span className="radar-label">{item.label}</span>
              <span className="task-id">#{item.task.seq}</span>
              <span className="radar-title">{item.task.title}</span>
            </button>
          ))}
          {stale.length > 3 && <span className="radar-more">ほか{stale.length - 3}件停滞中</span>}
        </div>
      )}

      {tasks === null ? (
        <div className="empty">読み込み中…</div>
      ) : (
        GROUP_ORDER.map((key) => {
          const list = groups[key];
          if (list.length === 0) return null;
          return (
            <div key={key} className="horizon-group">
              <div className={`horizon-head ${key}`}>
                {GROUP_LABELS[key]}
                <span className="nav-count">{list.length}</span>
              </div>
              <div className="task-group">
                {list.map((task) => (
                  <div key={task.id} className="row-wrap">
                    <div
                      className={`row ${task.dueDate && task.dueDate < today ? "overdue-row" : ""}`}
                      onClick={() => setModalTask(task)}
                    >
                      <StatusPicker
                        status={task.status}
                        onChange={(next) => patchTask(task.id, { status: next })}
                      />
                      <PriorityChip
                        priority={task.priority}
                        onChange={(next) => patchTask(task.id, { priority: next })}
                      />
                      {task.seq !== null && <span className="task-id">#{task.seq}</span>}
                      <span className="row-title">{task.title}</span>
                      <span className="row-meta">
                        {task.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
                        {task.tags.slice(0, 2).map((tag) => (
                          <span key={tag} className="chip">
                            #{tag}
                          </span>
                        ))}
                        {task.dueDate && (
                          <span className={`meta-date ${task.dueDate < today ? "overdue" : ""}`}>
                            {task.dueDate.slice(5).replace("-", "/")}
                          </span>
                        )}
                        <span className="resched" onClick={(e) => e.stopPropagation()}>
                          <button title="期限を今日に" onClick={() => patchTask(task.id, { dueDate: today })}>今日</button>
                          <button title="期限を明日に" onClick={() => patchTask(task.id, { dueDate: tomorrow })}>明日</button>
                          <button title="期限を今日から1週間後に" onClick={() => patchTask(task.id, { dueDate: addDays(today, 7) })}>+1w</button>
                        </span>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })
      )}
      {tasks !== null && tasks.length === 0 && <div className="empty">タスクはありません</div>}

      {modalTask && (
        <TaskModal id={modalTask.id} initial={modalTask} onClose={() => setModalTask(null)} />
      )}
    </>
  );
}
