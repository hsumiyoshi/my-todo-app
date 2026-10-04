"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import { ASSIGNEE_KEY } from "./Sidebar";
import CopyButton, { copyText } from "./CopyButton";
import PriorityChip from "./PriorityChip";
import StatusPicker from "./StatusPicker";
import TaskDetail from "./TaskDetail";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import { ClaimChip, RecurChip, WaitingLine } from "./TurnInfo";
import { fmtShort, todayLocal } from "./dates";
import { applyQueued, completeWithUndo, fetchTasksCached, patchTask, QUEUE_EVENT } from "./taskActions";
import { STATUS_ORDER, type ApiTask } from "./types";

interface Props {
  status: string;
  /** 検索クエリ。指定時は全ステータス横断で検索する */
  query?: string;
  /** タグ絞り込み。指定時は未完了タスクをタグで横断表示する */
  tag?: string;
}


function assigneeFilter(): string {
  try {
    return localStorage.getItem(ASSIGNEE_KEY) ?? "all";
  } catch {
    return "all";
  }
}

export default function TaskList({ status, query, tag }: Props) {
  const router = useRouter();
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [modalTask, setModalTask] = useState<ApiTask | null>(null);
  // 選択は行位置ではなくタスクIDで追跡する(行の増減で選択が別タスクに飛ばないように)
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  // オフラインで一度も読み込めていない(「タスクはありません」と誤認させない)
  const [offlineEmpty, setOfflineEmpty] = useState(false);
  const groupRef = useRef<HTMLDivElement>(null);
  const searching = !!query?.trim();

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (searching) {
      params.set("q", query!.trim());
    } else if (tag) {
      params.set("tag", tag);
      params.set("status", "inbox,backlog,todo,doing,waiting,waiting_ext");
    } else {
      params.set("status", status);
    }
    const assignee = assigneeFilter();
    if (assignee !== "all") params.set("assignee_type", assignee);
    const result = await fetchTasksCached(`/api/tasks?${params}`);
    if (result.status === 401) {
      router.push("/login");
      return;
    }
    if (result.tasks) {
      setTasks(result.tasks);
      setOfflineEmpty(false);
    } else if (result.offline) {
      setOfflineEmpty(true);
    }
  }, [status, query, searching, tag, router]);

  // 送信待ちの更新が増減したら表示に重ね直す
  const [, setQueueVersion] = useState(0);

  useEffect(() => {
    load();
    const onRefresh = () => load();
    const onQueue = () => setQueueVersion((v) => v + 1);
    window.addEventListener(REFRESH_EVENT, onRefresh);
    window.addEventListener(QUEUE_EVENT, onQueue);
    return () => {
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      window.removeEventListener(QUEUE_EVENT, onQueue);
    };
  }, [load]);

  usePolling(load);

  // キーボード操作: j/k 移動・x 完了・s ステータス巡回・1 優先度フラグ・e/Enter 展開・c コピー
  const tasksRef = useRef<ApiTask[] | null>(null);
  tasksRef.current = tasks;
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;
  const expandedRef = useRef<string | null>(null);
  expandedRef.current = expandedId;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const list = tasksRef.current;
      if (!list || list.length === 0) return;
      const idx = list.findIndex((t) => t.id === selectedRef.current);
      const current = idx >= 0 ? list[idx] : undefined;

      const move = (delta: number) => {
        e.preventDefault();
        const next = idx < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, idx + delta));
        setSelectedId(list[next].id);
        // 詳細を開いたまま移動したら、開く対象も追従させる(見ている物と操作対象を一致させる)
        if (expandedRef.current) setExpandedId(list[next].id);
        groupRef.current
          ?.querySelectorAll(".row")
          [next]?.scrollIntoView({ block: "nearest" });
      };

      if (e.key === "j" || e.key === "ArrowDown") return move(1);
      if (e.key === "k" || e.key === "ArrowUp") return move(-1);
      if (!current) return;

      if (e.key === "x") {
        e.preventDefault();
        // 完了の取り消しは直前のステータスへ戻す(サーバー側で履歴から復元)
        if (current.status === "done") patchTask(current.id, { revert: true });
        else completeWithUndo(current); // 取り消しトーストを出す(タップ・メニューと同じ)
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        // Archivedは巡回から除外(誤爆で即アーカイブしない。ピッカーからのみ)。Shift+Sで逆巡回
        const order = (STATUS_ORDER as readonly string[]).filter((st) => st !== "archived");
        const delta = e.shiftKey ? -1 : 1;
        const next = order[(order.indexOf(current.status) + delta + order.length) % order.length];
        patchTask(current.id, { status: next });
      } else if (e.key === "1") {
        e.preventDefault();
        // 優先度はP1フラグのトグルに簡素化(P0/P2/P3は詳細画面で)
        patchTask(current.id, { priority: current.priority !== null ? null : 1 });
      } else if (e.key === "e" || e.key === "Enter") {
        e.preventDefault();
        setExpandedId(expandedRef.current === current.id ? null : current.id);
      } else if (e.key === "c") {
        e.preventDefault();
        copyText(`#${current.seq} ${current.title}`);
      } else if (e.key === "Escape" && expandedRef.current) {
        setExpandedId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (tasks === null) {
    return (
      <div className="empty">
        {offlineEmpty ? "オフラインのため未取得です。接続すると更新します" : "読み込み中…"}
      </div>
    );
  }
  // オフラインで送った更新(完了など)を表示に反映する。完了した行は一覧から外れる
  const shownAll = applyQueued(tasks);
  const shown = searching || tag ? shownAll : shownAll.filter((t) => t.status === status);
  if (shown.length === 0) {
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

  // Backlogでは「やると決めたが日付が先」のタスク(浮上待ち)を折りたたみで分離する。
  // 判定は予定日だけ(締切は浮上日として扱わない)。予定日が来た分はサーバー側で自動的にTodoへ浮上する
  const snoozeDate = (t: ApiTask) => t.scheduledDate;
  const isSnoozed = (t: ApiTask) => {
    if (t.status !== "backlog") return false; // タグ横断ビュー等ではBacklog以外を畳まない
    const d = snoozeDate(t);
    return d !== null && d > today;
  };
  // タグ横断ビューでもBacklogの浮上待ちは分離する
  const splitSnoozed = !searching && (status === "backlog" || !!tag);
  const snoozed = splitSnoozed
    ? shown.filter(isSnoozed).sort((a, b) => (snoozeDate(a)! < snoozeDate(b)! ? -1 : 1))
    : [];
  const active = splitSnoozed ? shown.filter((t) => !isSnoozed(t)) : shown;
  const visible = snoozeOpen ? [...active, ...snoozed] : active;
  // キーボード操作(j/k等)は表示中の行と同じ並びを対象にする
  tasksRef.current = visible;

  const renderRow = (task: ApiTask, i: number) => {
    const done = task.status === "done";
    const overdue = task.dueDate !== null && task.dueDate < today && !done;
    const expanded = expandedId === task.id;
    return (
          <div key={task.id} className="row-wrap">
          <div
            className={`row ${done ? "done" : ""} ${expanded ? "expanded" : ""} ${
              selectedId === task.id ? "selected" : ""
            }`}
            onClick={() => {
              setSelectedId(task.id);
              // モバイルはインライン展開ではなくモーダル(スワイプで閉じられる)
              if (window.matchMedia("(max-width: 700px)").matches) {
                setModalTask(task);
              } else {
                setExpandedId(expanded ? null : task.id);
              }
            }}
          >
            <StatusPicker
              status={task.status}
              onChange={(next) => (next === "done" ? completeWithUndo(task) : patchTask(task.id, { status: next }))}
              onQuickDone={() => completeWithUndo(task)}
              sheetTitle={`#${task.seq} ${task.title}`}
              onReschedule={(date) => patchTask(task.id, { scheduledDate: date })}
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
              <WaitingLine task={task} />
            </span>
            <span className="row-meta">
              {task.subtaskTotal !== undefined && task.subtaskTotal > 0 && (
                <span className="chip chip-progress">
                  {task.subtaskDone}/{task.subtaskTotal}
                </span>
              )}
              {task.status === "done" && task.completedBy?.startsWith("ai:") && (
                <span className={`chip ${task.reviewedAt ? "chip-reviewed" : "chip-unreviewed"}`}>
                  {task.reviewedAt ? "検収済" : "検収待ち"}
                </span>
              )}
              <ClaimChip task={task} />
              <RecurChip task={task} />
              {task.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
              {task.project && <span className="chip">{task.project}</span>}
              {task.tags.map((tag) => (
                <span key={tag} className="chip">
                  #{tag}
                </span>
              ))}
              {task.scheduledDate && (
                <span className="meta-date" title="予定日(やる日)">予定 {fmtShort(task.scheduledDate)}</span>
              )}
              {task.dueDate && (
                <span
                  className={`meta-date ${overdue ? "overdue" : ""}`}
                  title={overdue ? "締切超過" : "締切(外部との約束)"}
                >
                  {overdue && (
                    <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" style={{ verticalAlign: "-1.5px", marginRight: 3 }}>
                      <circle cx="8" cy="8" r="6" />
                      <path d="M8 5v3.5l2 1.5" />
                    </svg>
                  )}
                  締切 {fmtShort(task.dueDate)}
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
  };

  return (
    <div className="task-group" ref={groupRef}>
      {active.map((task, i) => renderRow(task, i))}
      {snoozed.length > 0 && (
        <button
          className={`snooze-toggle ${snoozeOpen ? "open" : ""}`}
          onClick={() => setSnoozeOpen((v) => !v)}
        >
          <svg className="snooze-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 4 4 4-4 4" />
          </svg>
          浮上待ち {snoozed.length}件
          <span className="snooze-note">予定日が先のタスク(予定日が来るとTodoへ自動浮上)</span>
        </button>
      )}
      {snoozeOpen && snoozed.map((task, i) => renderRow(task, active.length + i))}
      {modalTask && (
        <TaskModal
          id={modalTask.id}
          initial={modalTask}
          onClose={() => setModalTask(null)}
        />
      )}
    </div>
  );
}
