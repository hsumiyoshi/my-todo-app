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
import {
  applyQueued,
  completeWithUndo,
  dueFollows,
  fetchTasksCached,
  patchTask,
  QUEUE_EVENT,
  rescheduleTask,
} from "./taskActions";
import { addDays, fmtShort, todayLocal, weekEnd as weekEndOf } from "./dates";
import type { ApiTask } from "./types";

interface StaleItem {
  kind: string;
  label: string;
  bundle: "ai" | "me" | "idle";
  bundleLabel: string;
  task: ApiTask;
}

type GroupKey = "overdue" | "today" | "tomorrow" | "anytime" | "week" | "nextweek" | "later" | "waiting";

const GROUP_LABELS: Record<GroupKey, string> = {
  overdue: "締切超過",
  today: "今日",
  tomorrow: "明日",
  anytime: "いつでも",
  week: "今週",
  nextweek: "来週",
  later: "それ以降",
  waiting: "待ち",
};

/** 「いつでも」(日付なしの次の行動)は明日の直後に置く。今週・来週より先に目に入れる */
const GROUP_ORDER: GroupKey[] = ["overdue", "today", "tomorrow", "anytime", "week", "nextweek", "later", "waiting"];

/** 最初から畳んでおくグループ(先の話・人待ちは、開いた瞬間の視界を占めない) */
const DEFAULT_COLLAPSED: GroupKey[] = ["later", "waiting"];
const COLLAPSE_KEY = "todo:horizon-collapsed";

/** 「いつでも」が長くなると次の行動リストが腐る。上限を超えた分は畳む */
const ANYTIME_LIMIT = 7;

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
  // グループの開閉は端末ごとに覚える
  const [collapsed, setCollapsed] = useState<Set<GroupKey>>(new Set(DEFAULT_COLLAPSED));
  const [anytimeAll, setAnytimeAll] = useState(false);
  const [radarOpen, setRadarOpen] = useState(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(COLLAPSE_KEY);
      if (saved) setCollapsed(new Set(JSON.parse(saved) as GroupKey[]));
    } catch {
      // 保存不可なら既定のまま
    }
  }, []);
  const toggleGroup = (key: GroupKey) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...next]));
      } catch {
        // 保存できなくても今回の表示は切り替える
      }
      return next;
    });
  };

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

  // 「来週」は今週の翌日から7日間。週末に「今週」が空になっても直近の7日が1つにまとまる
  const nextWeekEnd = addDays(weekEnd, 7);

  const groups: Record<GroupKey, ApiTask[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    anytime: [],
    week: [],
    nextweek: [],
    later: [],
    waiting: [],
  };
  // レーダーは1行の要約。該当タスクはグループにも残し、行に「停滞」の印を付ける
  const staleById = new Map(stale.map((s) => [s.task.id, s.label]));
  const bundles = (["ai", "me", "idle"] as const)
    .map((b) => ({ id: b, items: stale.filter((s) => s.bundle === b) }))
    .filter((b) => b.items.length > 0);
  // Inboxは未整理なのでホームに混ぜない(Todoと同列に並ぶと「決めた物」が埋もれる)。件数だけ出す
  let inboxCount = 0;
  /** どのグループに入るか。ホームに出さない物は null */
  const classify = (t: ApiTask): GroupKey | null => {
    // オフラインで完了・アーカイブにした行はその場で外す
    if (t.status === "done" || t.status === "archived" || t.status === "inbox") return null;
    const d = doDate(t);
    // 日付の無いBacklog(いつか/多分)はホームに出さない。日付付きの浮上待ちは該当日に薄く出す
    if (t.status === "backlog" && !d) return null;
    if (t.dueDate && t.dueDate < today) return "overdue";
    // 人を待っている物は日付に関係なく「待ち」に集める(催促を1か所で済ませる)
    if (t.status === "waiting" || t.status === "waiting_ext") return "waiting";
    if (!d) return "anytime";
    if (d <= today) return "today"; // 予定日を過ぎた物も今日に持ち越す
    if (d === tomorrow) return "tomorrow";
    if (d <= weekEnd) return "week";
    if (d <= nextWeekEnd) return "nextweek";
    return "later";
  };
  for (const t of applyQueued(tasks ?? [])) {
    if (t.status === "inbox") {
      inboxCount++;
      continue;
    }
    const key = classify(t);
    if (key) groups[key].push(t);
  }
  /** 予定日を動かす。過ぎた締切も揃え、行き先のグループ名をトーストで伝える(畳んだグループなら一言添える) */
  const resched = (task: ApiTask, date: string) => {
    const key = classify({ ...task, scheduledDate: date, ...dueFollows(task, date) });
    const dest = key ? `${GROUP_LABELS[key]}${collapsed.has(key) ? "(畳んでいます)" : ""}` : undefined;
    void rescheduleTask(task, date, dest);
  };
  for (const key of GROUP_ORDER) {
    groups[key].sort(
      (a, b) =>
        (doDate(a) ?? "9999").localeCompare(doDate(b) ?? "9999") ||
        (a.priority ?? 9) - (b.priority ?? 9)
    );
  }
  // 「いつでも」は古い順。放置された物ほど上に来て、沈まないようにする
  groups.anytime.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  // 浮上待ち = Backlogで予定日が未来(締切だけのBacklogは浮上しないので浮上待ちと呼ばない)
  const isSnoozed = (t: ApiTask) => t.status === "backlog" && !!t.scheduledDate && t.scheduledDate > today;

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

      {stale.length > 0 && (
        <div className={`radar ${radarOpen ? "open" : ""}`}>
          <button className="radar-summary" onClick={() => setRadarOpen((v) => !v)} aria-expanded={radarOpen}>
            <span className="radar-label">停滞 {stale.length}件</span>
            <span className="radar-bundles">
              {bundles.map((b) => `${b.items[0].bundleLabel} ${b.items.length}`).join(" / ")}
            </span>
            <span className="radar-toggle">{radarOpen ? "閉じる" : "見る"}</span>
          </button>
          {radarOpen &&
            bundles.map((b) => (
              <div key={b.id} className="radar-bundle">
                <div className="radar-bundle-head">{b.items[0].bundleLabel}</div>
                {b.items.map((item) => (
                  <button key={item.task.id} className="radar-item" onClick={() => setModalTask(item.task)} title={item.label}>
                    <span className="task-id">#{item.task.seq}</span>
                    <span className="radar-title">{item.task.title}</span>
                    <span className="radar-kind">{item.label}</span>
                  </button>
                ))}
              </div>
            ))}
        </div>
      )}

      {tasks === null ? (
        <div className="empty">
          {offlineEmpty ? "オフラインのため未取得です。接続すると更新します" : "読み込み中…"}
        </div>
      ) : (
        GROUP_ORDER.map((key) => {
          const all = groups[key];
          if (all.length === 0) return null;
          const isCollapsed = collapsed.has(key);
          const capped = key === "anytime" && !anytimeAll && all.length > ANYTIME_LIMIT;
          const list = capped ? all.slice(0, ANYTIME_LIMIT) : all;
          return (
            <div key={key} className={`horizon-group ${isCollapsed ? "collapsed" : ""}`}>
              <button
                className={`horizon-head ${key}`}
                onClick={() => toggleGroup(key)}
                aria-expanded={!isCollapsed}
              >
                {GROUP_LABELS[key]}
                <span className="nav-count">{all.length}</span>
                <span className="horizon-chevron" aria-hidden>
                  {isCollapsed ? "▸" : "▾"}
                </span>
              </button>
              {!isCollapsed && (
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
                        onChange={(next) => (next === "done" ? completeWithUndo(task) : patchTask(task.id, { status: next }))}
                        onQuickDone={() => completeWithUndo(task)}
                        sheetTitle={`#${task.seq} ${task.title}`}
                        onReschedule={(date) => resched(task, date)}
                      />
                      <PriorityChip
                        priority={task.priority}
                        onChange={(next) => patchTask(task.id, { priority: next })}
                      />
                      {task.seq !== null && <span className="task-id">#{task.seq}</span>}
                      <span className="row-title">
                        {task.title}
                        {task.parentSeq != null && (
                          <span className="parent-ref" title={task.parentTitle ?? undefined}>
                            {" "}↳ #{task.parentSeq}
                          </span>
                        )}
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
                          <span key={tag} className="chip chip-tag">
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
                        {/* 動かすのは予定日(やる日)。締切は過ぎている時だけやる日に揃える(締切超過に残り続けないように) */}
                        <span className="resched" onClick={(e) => e.stopPropagation()}>
                          <button title="予定日を今日に" onClick={() => resched(task, today)}>今日</button>
                          <button title="予定日を明日に" onClick={() => resched(task, tomorrow)}>明日</button>
                          <button title="予定日を今日から1週間後に" onClick={() => resched(task, addDays(today, 7))}>+1w</button>
                        </span>
                      </span>
                    </div>
                  </div>
                ))}
                {capped && (
                  <button className="anytime-more" onClick={() => setAnytimeAll(true)}>
                    ほか{all.length - ANYTIME_LIMIT}件を表示(古い順)
                  </button>
                )}
              </div>
              )}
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
