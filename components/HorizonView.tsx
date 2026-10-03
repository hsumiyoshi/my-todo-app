"use client";

import AttentionBell from "./AttentionBell";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import QuickAdd, { REFRESH_EVENT } from "./QuickAdd";
import PriorityChip from "./PriorityChip";
import StatusPicker from "./StatusPicker";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import { ASSIGNEE_KEY } from "./Sidebar";
import { ClaimChip, RecurChip, WaitingLine } from "./TurnInfo";
import { applyQueued, completeWithUndo, fetchTasksCached, patchTask, QUEUE_EVENT } from "./taskActions";
import { addDays, fmtShort, todayLocal, weekEnd as weekEndOf } from "./dates";
import type { ApiTask } from "./types";

interface StaleItem {
  kind: string;
  label: string;
  task: ApiTask;
}

type GroupKey = "overdue" | "today" | "tomorrow" | "anytime" | "week" | "later" | "waiting";

const GROUP_LABELS: Record<GroupKey, string> = {
  overdue: "締切超過",
  today: "今日",
  tomorrow: "明日",
  anytime: "いつでも",
  week: "今週",
  later: "来週以降",
  waiting: "待ち",
};

/** 「いつでも」(日付なしの次の行動)は明日の直後に置く。今週・来週より先に目に入れる */
const GROUP_ORDER: GroupKey[] = ["overdue", "today", "tomorrow", "anytime", "week", "later", "waiting"];

/**
 * やる日 = 予定日と締切の早い方。予定日は「自分で決めた実行日」、締切は「外部の締切」。
 * 締切超過グループは締切を過ぎた物だけにし、予定日を過ぎた物は今日に持ち越す
 */
function doDate(t: ApiTask): string | null {
  if (t.scheduledDate && t.dueDate) return t.scheduledDate < t.dueDate ? t.scheduledDate : t.dueDate;
  return t.scheduledDate ?? t.dueDate;
}

/** やる日(予定日・締切の早い方)を軸にしたデフォルトビュー + 停滞レーダー */
export default function HorizonView() {
  const router = useRouter();
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  const [stale, setStale] = useState<StaleItem[]>([]);
  const [modalTask, setModalTask] = useState<ApiTask | null>(null);
  // オフラインで一度も読み込めていない(空と誤認させない)
  const [offlineEmpty, setOfflineEmpty] = useState(false);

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
        fetchTasksCached(`/api/tasks?${params}`),
        fetch("/api/radar").catch(() => null),
      ]);
      if (tRes.status === 401) {
        router.push("/login");
        return;
      }
      if (tRes.tasks) {
        setTasks(tRes.tasks);
        setOfflineEmpty(false);
      } else if (tRes.offline) {
        setOfflineEmpty(true);
      }
      if (rRes?.ok) setStale((await rRes.json()).stale);
    } catch {
      // ポーリングで回復する
    }
  }, [router]);

  // 送信待ちの更新が増減したら表示に重ね直す
  const [, setQueueVersion] = useState(0);

  useEffect(() => {
    load();
    const onQueue = () => setQueueVersion((v) => v + 1);
    window.addEventListener(REFRESH_EVENT, load);
    window.addEventListener(QUEUE_EVENT, onQueue);
    return () => {
      window.removeEventListener(REFRESH_EVENT, load);
      window.removeEventListener(QUEUE_EVENT, onQueue);
    };
  }, [load]);

  usePolling(load);

  const today = todayLocal();
  const tomorrow = addDays(today, 1);
  // 「今週」はローリング7日ではなく今度の日曜まで(週次レビューの「今週中」と同じ)
  const weekEnd = weekEndOf(today);

  const groups: Record<GroupKey, ApiTask[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    anytime: [],
    week: [],
    later: [],
    waiting: [],
  };
  // レーダーは上位3件の見出し。該当タスクはグループにも残し、行に「停滞」の印を付ける
  // (締切超過のタスクがレーダーに吸われて締切超過グループから消えないように)
  const radar = stale.slice(0, 3);
  const staleById = new Map(stale.map((s) => [s.task.id, s.label]));
  // Inboxは未整理なのでホームに混ぜない(Todoと同列に並ぶと「決めた物」が埋もれる)。件数だけ出す
  let inboxCount = 0;
  for (const t of applyQueued(tasks ?? [])) {
    if (t.status === "inbox") {
      inboxCount++;
      continue;
    }
    // オフラインで完了・アーカイブにした行はその場で外す
    if (t.status === "done" || t.status === "archived") continue;
    const d = doDate(t);
    // 日付の無いBacklog(いつか/多分)はホームに出さない。日付付きの浮上待ちは該当日に薄く出す
    if (t.status === "backlog" && !d) continue;
    if (t.dueDate && t.dueDate < today) groups.overdue.push(t);
    else if (!d) {
      if (t.status === "waiting" || t.status === "waiting_ext") groups.waiting.push(t);
      else groups.anytime.push(t);
    } else if (d <= today) groups.today.push(t); // 予定日を過ぎた物も今日に持ち越す
    else if (d === tomorrow) groups.tomorrow.push(t);
    else if (d <= weekEnd) groups.week.push(t);
    else groups.later.push(t);
  }
  for (const key of GROUP_ORDER) {
    groups[key].sort(
      (a, b) =>
        (doDate(a) ?? "9999").localeCompare(doDate(b) ?? "9999") ||
        (a.priority ?? 9) - (b.priority ?? 9)
    );
  }
  const isSnoozed = (t: ApiTask) => t.status === "backlog" && (doDate(t) ?? "") > today;

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">ホライズン</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <QuickAdd />

      {inboxCount > 0 && (
        <Link href="/process" className="inbox-banner">
          <span>
            Inbox に未整理が <b>{inboxCount}件</b>
          </span>
          <span className="inbox-banner-cta">整理する →</span>
        </Link>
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
        <div className="empty">
          {offlineEmpty ? "オフラインのため未取得です。接続すると更新します" : "読み込み中…"}
        </div>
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
                      className={`row ${task.dueDate && task.dueDate < today ? "overdue-row" : ""} ${
                        isSnoozed(task) ? "snoozed-row" : ""
                      }`}
                      onClick={() => setModalTask(task)}
                    >
                      <StatusPicker
                        status={task.status}
                        onChange={(next) => patchTask(task.id, { status: next })}
                        onQuickDone={() => completeWithUndo(task)}
                        sheetTitle={`#${task.seq} ${task.title}`}
                        onReschedule={(date) => patchTask(task.id, { scheduledDate: date })}
                      />
                      <PriorityChip
                        priority={task.priority}
                        onChange={(next) => patchTask(task.id, { priority: next })}
                      />
                      {task.seq !== null && <span className="task-id">#{task.seq}</span>}
                      <span className="row-title">
                        {task.title}
                        <WaitingLine task={task} />
                      </span>
                      <span className="row-meta">
                        {isSnoozed(task) && (
                          <span className="chip chip-snoozed" title="Backlogで寝かせ中。予定日にTodoへ自動で浮上する">
                            浮上待ち
                          </span>
                        )}
                        {staleById.has(task.id) && (
                          <span className="chip chip-stale" title={staleById.get(task.id)}>
                            停滞
                          </span>
                        )}
                        <ClaimChip task={task} />
                        <RecurChip task={task} />
                        {task.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
                        {task.tags.slice(0, 2).map((tag) => (
                          <span key={tag} className="chip">
                            #{tag}
                          </span>
                        ))}
                        {task.scheduledDate && (
                          <span
                            className={`meta-date ${task.scheduledDate < today ? "carried" : ""}`}
                            title={task.scheduledDate < today ? "予定日を過ぎて持ち越し中" : "予定日(やる日)"}
                          >
                            予定 {fmtShort(task.scheduledDate)}
                          </span>
                        )}
                        {task.dueDate && (
                          <span
                            className={`meta-date due-badge ${task.dueDate < today ? "overdue" : ""}`}
                            title="締切(外部との約束)"
                          >
                            締切 {fmtShort(task.dueDate)}
                          </span>
                        )}
                        {/* 動かすのは予定日(やる日)。締切は外部の約束なのでここでは変えない */}
                        <span className="resched" onClick={(e) => e.stopPropagation()}>
                          <button title="予定日を今日に" onClick={() => patchTask(task.id, { scheduledDate: today })}>今日</button>
                          <button title="予定日を明日に" onClick={() => patchTask(task.id, { scheduledDate: tomorrow })}>明日</button>
                          <button title="予定日を今日から1週間後に" onClick={() => patchTask(task.id, { scheduledDate: addDays(today, 7) })}>+1w</button>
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
