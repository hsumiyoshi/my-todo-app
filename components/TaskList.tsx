"use client";

import { shortcutKey } from "./keys";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import QueuedAdds from "./QueuedAdds";
import { ASSIGNEE_KEY } from "./Sidebar";
import { copyText } from "./CopyButton";
import { BlockedChip, DigestLine, DueChip, ParentRef, RowLead, RowPrio, SchedChip, SourceRef, useCompactRow } from "./RowParts";
import TaskDetail from "./TaskDetail";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import { ClaimChip, RecurChip, WaitingLine } from "./TurnInfo";
import { fmtShort, todayLocal } from "./dates";
import { applyQueued, completeWithUndo, fetchTasksCached, isModalOpen, patchTask, QUEUE_EVENT, rescheduleTask } from "./taskActions";
import { STATUS_LABELS, STATUS_ORDER, type ApiTask } from "./types";
import { PHONE_MQ } from "./phone";
import { ALL_VIEW, inPlaceView, OPEN_PLACES, viewStatuses } from "@/lib/place";
import { MovedAt } from "./MovedAt";
import { DEFAULT_LIST_ORDER, sectionsFor, type ListOrder, type ListSection } from "@/lib/listOrder";
import { MergeBar, PickBox, PickToggle, canPick, usePick } from "./MergeTools";
import { aiRunLabel } from "@/lib/aiRun";
import { TodayFlag, useTodayKey } from "./TodayMark";
import { isTodayOn, sortToday } from "@/lib/todayMarkRules";

interface Props {
  status: string;
  /** 検索クエリ。指定時は全ステータス横断で検索する */
  query?: string;
  /** タグ絞り込み。指定時は未完了タスクをタグで横断表示する */
  tag?: string;
  /** 並び(#644)。置き場の一覧で、開いている物を並べる時に使う。完了・Archive・検索・タグでは使わない */
  order?: ListOrder;
}


/** 完了・Archive の一覧は、新しく閉じた順にこの件数ずつ出す(#457。全件を15秒ごとに取り直していた。人はほとんど見ない) */
const CLOSED_PAGE = 20;
const CLOSED_VIEWS = ["done", "archived"];
/** 閉じた時刻(完了日時。無ければ更新日時) */
const closedAt = (t: ApiTask) => t.completedAt ?? t.updatedAt;

function assigneeFilter(): string {
  try {
    return localStorage.getItem(ASSIGNEE_KEY) ?? "all";
  } catch {
    return "all";
  }
}

export default function TaskList({ status, query, tag, order = DEFAULT_LIST_ORDER }: Props) {
  const router = useRouter();
  const compact = useCompactRow();
  // 今日やる(#1477)の日。旗の付いた物は、置き場の一覧の一番上の「今日やる」に上げる
  const todayDay = useTodayKey();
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
  // まとめる物を選ぶ(#397)。選んでいる間は、行を押すと開かずに選ぶ
  const pick = usePick();

  // この一覧に出た行の最新の姿。開いている間に置き場を変えた行も、画面を離れるまで元の位置に残す
  // (Todo で Doing にした行・Inbox で Todo にした行が、続けて書きたいのに消えていた。#203)
  const seen = useRef<{ key: string; rows: Map<string, ApiTask> }>({ key: "", rows: new Map() });
  const placeMode = !searching && !tag;
  if (seen.current.key !== `${status}|${placeMode}`) seen.current = { key: `${status}|${placeMode}`, rows: new Map() };
  const [, setSeenVersion] = useState(0);

  // 完了・Archive の一覧は件数を絞る。「もっと見る」で増やす
  const closedView = placeMode && CLOSED_VIEWS.includes(status);
  const [closedLimit, setClosedLimit] = useState(CLOSED_PAGE);
  const [closedMore, setClosedMore] = useState(false);
  useEffect(() => setClosedLimit(CLOSED_PAGE), [status]);

  // 取得の連番。後から投げた取得の応答だけを使う(遅れて届いた古い応答が、取り消した行をまた消していた)
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const mySeq = ++loadSeq.current;
    const params = new URLSearchParams();
    if (searching) {
      params.set("q", query!.trim());
    } else if (tag) {
      params.set("tag", tag);
      params.set("status", "inbox,backlog,todo,doing,waiting,waiting_ext");
    } else {
      params.set("status", viewStatuses(status));
      // 1件多く取り、まだ続きがあるかを知る
      if (closedView) params.set("limit", String(closedLimit + 1));
    }
    const assignee = assigneeFilter();
    if (assignee !== "all") params.set("assignee_type", assignee);
    const result = await fetchTasksCached(`/api/tasks?${params}`);
    if (mySeq !== loadSeq.current) return;
    if (result.status === 401) {
      router.push("/login");
      return;
    }
    if (result.tasks) {
      if (closedView) {
        setClosedMore(result.tasks.length > closedLimit);
        result.tasks = result.tasks.slice(0, closedLimit);
      }
      setTasks(result.tasks);
      setOfflineEmpty(false);
      // 置き場の一覧から抜けた行は、1件ずつ今の姿を読み直す(他の端末やAIが動かした後の姿にそろえる)
      if (placeMode) void refreshLeft(result.tasks, mySeq);
    } else if (result.offline) {
      setOfflineEmpty(true);
    }
  }, [status, query, searching, tag, router, placeMode, closedView, closedLimit]);

  /** 一覧から抜けた行を読み直す。消えた物・終わった物は残さない */
  async function refreshLeft(list: ApiTask[], mySeq: number) {
    const left = [...seen.current.rows.keys()].filter((id) => !list.some((t) => t.id === id));
    if (!left.length) return;
    const rows = seen.current.rows;
    await Promise.all(
      left.map(async (id) => {
        const res = await fetch(`/api/tasks/${id}`).catch(() => null);
        if (!res) return; // 圏外なら前の姿のまま
        if (res.status === 404) return void rows.delete(id);
        const data = res.ok ? await res.json().catch(() => null) : null;
        // 終わった物・Archive した物は画面に残さないので、持つのもやめる
        // (持ったままだと、画面を離れるまで15秒ごとに1件ずつ読み直し続けていた。#457)
        if (data?.task) {
          if (OPEN_PLACES.includes((data.task as ApiTask).status)) rows.set(id, data.task as ApiTask);
          else rows.delete(id);
        }
      })
    );
    if (mySeq === loadSeq.current) setSeenVersion((v) => v + 1);
  }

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
      // モーダルを開いている間は、裏の画面のキー操作を止める(一番上の層だけがキーを受ける)
      if (isModalOpen()) return;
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

      // 日本語入力がオンでも効くよう、押した位置から文字を決める(#213)
      const key = shortcutKey(e);
      if (key === "j" || key === "ArrowDown") return move(1);
      if (key === "k" || key === "ArrowUp") return move(-1);
      if (!current) return;

      if (key === "x") {
        e.preventDefault();
        // 完了の取り消しは直前のステータスへ戻す(サーバー側で履歴から復元)
        if (current.status === "done") patchTask(current.id, { revert: true, from: "done" }, { label: `#${current.seq} の完了の取り消し` });
        else completeWithUndo(current); // 取り消しトーストを出す(タップ・メニューと同じ)
      } else if (key === "s") {
        e.preventDefault();
        // Archivedは巡回から除外(誤爆で即アーカイブしない。ピッカーからのみ)。Shift+Sで逆巡回
        // 判断待ちは質問(ask_human)でしか入れないので巡回に無い。判断待ちの行では何もしない
        const order = (STATUS_ORDER as readonly string[]).filter((st) => st !== "archived");
        const at = order.indexOf(current.status);
        if (at < 0) return;
        const delta = e.shiftKey ? -1 : 1;
        const next = order[(at + delta + order.length) % order.length];
        patchTask(current.id, { status: next }, { label: `#${current.seq} の移動` });
      } else if (key === "1") {
        e.preventDefault();
        // キーの「1」は P1 を付ける・外すだけ。P0〜P3 となしは、行の優先度チップ(#1365)か詳細で選ぶ
        patchTask(current.id, { priority: current.priority !== null ? null : 1 }, { label: `#${current.seq} の優先度` });
      } else if (key === "e" || key === "Enter") {
        e.preventDefault();
        setExpandedId(expandedRef.current === current.id ? null : current.id);
      } else if (key === "c") {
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
  const shownAll = applyQueued(tasks, { restore: !searching && !tag });
  const inPlace = placeMode ? shownAll.filter((t) => inPlaceView(status, t)) : shownAll;
  // 置き場を変えた行(まだ開いている物だけ)を、元の並びの位置に残す。完了・Archive・削除した行は外す
  const movedIds = new Set<string>();
  let shown = inPlace;
  if (placeMode) {
    const rows = seen.current.rows;
    for (const t of inPlace) rows.set(t.id, t);
    // 送信待ちの置き場の変更(applyQueued の重ね)も、残す行に写す
    for (const t of shownAll) if (rows.has(t.id)) rows.set(t.id, t);
    const moved = [...rows.values()].filter((t) => !inPlaceView(status, t) && OPEN_PLACES.includes(t.status) && !inPlace.some((x) => x.id === t.id));
    for (const t of moved) movedIds.add(t.id);
    // 完了・Archive は新しく閉じた順。開いている物は、下で「やる順」か「日付順」に並べる(#644)
    shown = [...inPlace, ...moved];
    if (closedView) shown.sort((a, b) => closedAt(b).localeCompare(closedAt(a)) || b.createdAt.localeCompare(a.createdAt));
  }
  if (shown.length === 0) {
    return (
      <>
        {!searching && <QueuedAdds />}
      <div className="empty">
        {searching
          ? "検索結果はありません"
          : status === "inbox"
            ? "Inboxは空です"
            : status === "waiting_ext"
              ? "待っているタスクはありません(判断待ち・他者待ち)"
              : "タスクはありません"}
      </div>
      </>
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
  // タグ横断ビューと「すべて」でも、Backlogの浮上待ちは分離する
  const splitSnoozed = !searching && (status === "backlog" || status === ALL_VIEW || !!tag);
  const snoozed = splitSnoozed
    ? shown.filter(isSnoozed).sort((a, b) => (snoozeDate(a)! < snoozeDate(b)! ? -1 : 1))
    : [];
  const unsnoozed = splitSnoozed ? shown.filter((t) => !isSnoozed(t)) : shown;
  // 置き場の一覧(開いている物)は、選んだ並びで区切って出す。検索・タグ・閉じた物は、1つの区切りにそのまま出す
  // 今日やる(#1477)の旗の付いた物は、置き場の一覧の一番上に、番号の順で上げる(検索・閉じた物の一覧では上げない)
  const lift = placeMode && !closedView;
  const todayRows = lift ? sortToday(unsnoozed.filter((t) => isTodayOn(t, todayDay)), todayDay) : [];
  const rest = todayRows.length ? unsnoozed.filter((t) => !isTodayOn(t, todayDay)) : unsnoozed;
  const sections: ListSection<ApiTask>[] = [
    ...(todayRows.length ? [{ key: "today", label: "今日やる", rows: todayRows }] : []),
    ...(placeMode && !closedView
      ? sectionsFor(
          rest.map((t) => ({ ...t, waiting: t.waiting ?? 0 })),
          order,
          today
        )
      : [{ key: "all", label: null, rows: rest }]),
  ];
  const active = sections.flatMap((sec) => sec.rows);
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
            } ${movedIds.has(task.id) ? "moved" : ""}`}
            onClick={() => {
              if (pick.picking) {
                if (canPick(task)) pick.toggle(task.id);
                return;
              }
              setSelectedId(task.id);
              // モバイルはインライン展開ではなくモーダル(スワイプで閉じられる)
              if (window.matchMedia(PHONE_MQ).matches) {
                setModalTask(task);
              } else {
                setExpandedId(expanded ? null : task.id);
              }
            }}
          >
            {pick.picking && <PickBox task={task} picked={pick.picked.includes(task.id)} onToggle={() => pick.toggle(task.id)} />}
            <RowLead
              task={task}
              compact={compact}
              onReschedule={(date) => void rescheduleTask(task, date)}
            />
            <span className="row-title">
              {task.title}
              <ParentRef task={task} />
              <SourceRef task={task} />
              <DigestLine task={task} />
              <WaitingLine task={task} />
            </span>
            <span className="row-meta">
              {movedIds.has(task.id) && (
                <span className="chip chip-moved" title="この画面を離れると一覧から外れます">
                  {STATUS_LABELS[task.status] ?? task.status}へ移した
                </span>
              )}
              <RowPrio task={task} compact={compact} />
              {task.subtaskTotal !== undefined && task.subtaskTotal > 0 && (
                <span className="chip chip-progress">
                  {task.subtaskDone}/{task.subtaskTotal}
                </span>
              )}
              {/* AIの報告を完了にした物。選ぶ前の報告は作業中のまま「報告待ち」と出す(ClaimChip。#459) */}
              {task.status === "done" && task.completedBy?.startsWith("ai:") && task.reviewedAt && <span className="chip chip-reviewed">完了済</span>}
              <ClaimChip task={task} />
              <RecurChip task={task} />
              {task.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
              {/* この依頼で使う AI のモデルと effort(#1061)。決めた物だけ出す */}
              {task.assigneeType === "ai" && aiRunLabel(task) && (
                <span className="chip chip-ai-run" title="この依頼で使う AI のモデルと effort">
                  {aiRunLabel(task)}
                </span>
              )}
              {task.project && <span className="chip">{task.project}</span>}
              {task.tags.map((tag) => (
                <span key={tag} className="chip">
                  #{tag}
                </span>
              ))}
              <BlockedChip task={task} />
              {!!task.waiting && (
                <span className="chip chip-holds" title="このタスクの終わりを待っている、終わっていないタスクの数">
                  {task.waiting}件が待つ
                </span>
              )}
              {task.scheduledDate && <SchedChip date={task.scheduledDate} today={today} task={task} />}
              {task.dueDate && <DueChip date={task.dueDate} today={today} />}
              <MovedAt task={task} />
            </span>
            {/* 今日やるの旗(#1477) */}
            <TodayFlag task={task} />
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
    <>
    {!searching && <QueuedAdds />}
    <div className="merge-head">
      <PickToggle picking={pick.picking} onStart={pick.start} onStop={pick.stop} />
    </div>
    {pick.picking && <MergeBar tasks={visible} picked={pick.picked} onDone={pick.stop} />}
    <div className="task-group" ref={groupRef}>
      {sections.map((sec, at) => {
        const offset = sections.slice(0, at).reduce((n, x) => n + x.rows.length, 0);
        return (
          <section key={sec.key} className="list-section" data-section={sec.key}>
            {sec.label && (
              <h2 className="list-section-head">
                {sec.label}
                <span className="list-section-count">{sec.rows.length}</span>
              </h2>
            )}
            {sec.rows.map((task, i) => renderRow(task, offset + i))}
          </section>
        );
      })}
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
      {closedView && closedMore && (
        <button type="button" className="btn list-more" onClick={() => setClosedLimit((n) => n + CLOSED_PAGE)}>
          もっと見る(新しく閉じた順に {closedLimit}件を表示中)
        </button>
      )}
      {modalTask && (
        <TaskModal
          id={modalTask.id}
          initial={modalTask}
          onClose={() => setModalTask(null)}
        />
      )}
    </div>
    </>
  );
}
