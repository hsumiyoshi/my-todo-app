"use client";

import ReferenceHint from "./ReferenceHint";
import { isWaitingOn } from "@/lib/place";
import AttentionBell from "./AttentionBell";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import QueuedAdds from "./QueuedAdds";
import PlansStrip, { type RunningPlan } from "./PlansStrip";
import { useRouter } from "next/navigation";
import QuickAdd, { REFRESH_EVENT } from "./QuickAdd";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import { ASSIGNEE_KEY } from "./Sidebar";
import { ClaimChip, OPEN_QUESTION_EVENT, RecurChip, WaitingLine } from "./TurnInfo";
import { BlockedChip, DigestLine, DueChip, ParentRef, RowLead, RowPrio, SchedChip, SourceRef, useCompactRow } from "./RowParts";
import {
  applyQueued,
  completeWithUndo,
  dueFollows,
  fetchTasksCached,
  moveStatus,
  patchTask,
  QUEUE_EVENT,
  rescheduleTask,
} from "./taskActions";
import { addDays, fmtShort, todayLocal, weekEnd as weekEndOf } from "./dates";
import type { ApiTask } from "./types";
import { DayBadges, useDayLabels } from "./DayLabels";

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
  anytime: "日付なし",
  week: "今週",
  nextweek: "来週",
  later: "それ以降",
  waiting: "待ち",
};

/** 「日付なし」(日付の無い次の行動と Inbox)は明日の直後に置く。今週・来週より先に目に入れる */
const GROUP_ORDER: GroupKey[] = ["overdue", "today", "tomorrow", "anytime", "week", "nextweek", "later", "waiting"];

/**
 * 最初から畳んでおくグループ(先の話は、開いた瞬間の視界を占めない)。
 * 「待ち」は一番下なので開いておく。畳むと、待ちにしたタスクが消えたように見えた(#237)
 */
const DEFAULT_COLLAPSED: GroupKey[] = ["later"];
const COLLAPSE_KEY = "todo:horizon-collapsed-2";
/** 「待ち」も既定で畳んでいた頃の覚え。読み替える時に「待ち」だけ開く(ほかの欄の開閉は引き継ぐ) */
const OLD_COLLAPSE_KEY = "todo:horizon-collapsed";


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
  const [radarOpen, setRadarOpen] = useState(false);
  const compact = useCompactRow();
  const [pending, setPending] = useState({ questions: 0, review: 0 });
  const [plans, setPlans] = useState<RunningPlan[]>([]);
  // 共有プールで順番待ちのAI委任(停滞ではない)
  const [aiQueue, setAiQueue] = useState(0);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(COLLAPSE_KEY);
      const old = saved ? null : localStorage.getItem(OLD_COLLAPSE_KEY);
      if (saved) setCollapsed(new Set(JSON.parse(saved) as GroupKey[]));
      else if (old) setCollapsed(new Set((JSON.parse(old) as GroupKey[]).filter((k) => k !== "waiting")));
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

  // 取得の連番。後から投げた取得の応答だけを使う(遅れて届いた古い応答が、取り消した行をまた消していた)
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const mySeq = ++loadSeq.current;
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
      const [tRes, rRes, cRes, pRes] = await Promise.all([
        fetchTasksCached(`/api/tasks?${params}`),
        fetch("/api/radar").catch(() => null),
        fetch("/api/counts").catch(() => null),
        fetch("/api/plans").catch(() => null),
      ]);
      if (mySeq !== loadSeq.current) return;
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
      if (rRes?.ok) {
        const r = await rRes.json();
        setStale(r.stale);
        setAiQueue(r.aiQueue ?? 0);
      }
      if (cRes?.ok) {
        const c = await cRes.json();
        setPending({ questions: c.questions ?? 0, review: c.review ?? 0 });
      }
      if (pRes?.ok) setPlans((await pRes.json()).plans ?? []);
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
  const dayLabels = useDayLabels(today, tomorrow);
  // 夜(19時〜朝4時)か、朝(4時〜11時)か。サーバーの描画と時刻がずれないよう、描画の後に決める
  const [evening, setEvening] = useState(false);
  const [morning, setMorning] = useState(false);
  useEffect(() => {
    const h = new Date().getHours();
    setEvening(h >= 19 || h < 4);
    setMorning(h >= 4 && h < 11);
  }, []);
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
  // Inbox もホームに出す。日付の無い物は「日付なし」の末尾、日付のある物はその日の欄へ。
  // 前は件数だけで、Inbox から Todo に変えると行が別の画面へ消えた(#203)。件数は「要対応」にも出す
  let inboxCount = 0;
  /** どのグループに入るか。ホームに出さない物は null */
  const classify = (t: ApiTask): GroupKey | null => {
    // オフラインで完了・アーカイブにした行はその場で外す
    if (t.status === "done" || t.status === "archived") return null;
    const d = doDate(t);
    // 日付の無いBacklog(いつか/多分)はホームに出さない。日付付きの浮上待ちは該当日に薄く出す
    if (t.status === "backlog" && !d) return null;
    // 締切を過ぎた物は、待ちでも締切超過に出す(約束の破れを催促より先に見せる)
    if (t.dueDate && t.dueDate < today) return "overdue";
    // それ以外の人を待っている物は、日付に関係なく「待ち」に集める(催促を1か所で済ませる)
    if (t.status === "waiting" || isWaitingOn(t)) return "waiting";
    if (!d) return "anytime";
    if (d <= today) return "today"; // 予定日を過ぎた物も今日に持ち越す
    if (d === tomorrow) return "tomorrow";
    if (d <= weekEnd) return "week";
    if (d <= nextWeekEnd) return "nextweek";
    return "later";
  };
  for (const t of applyQueued(tasks ?? [], { restore: true })) {
    if (t.status === "inbox") inboxCount++;
    const key = classify(t);
    if (key) groups[key].push(t);
  }
  /** 予定日を動かす。過ぎた締切も揃え、行き先のグループ名をトーストで伝える(畳んだグループなら一言添える) */
  const resched = (task: ApiTask, date: string) => {
    const key = classify({ ...task, scheduledDate: date, ...dueFollows(task, date) });
    const dest = key ? `${GROUP_LABELS[key]}${collapsed.has(key) ? "(畳んでいます)" : ""}` : undefined;
    void rescheduleTask(task, date, dest);
  };
  // AI担当は各グループの末尾へ寄せる(人間がその場で動かせる行を上に。AIの分は検収と質問で関わる)
  const aiLast = (a: ApiTask, b: ApiTask) => Number(a.assigneeType === "ai") - Number(b.assigneeType === "ai");
  for (const key of GROUP_ORDER) {
    groups[key].sort(
      (a, b) =>
        aiLast(a, b) ||
        (doDate(a) ?? "9999").localeCompare(doDate(b) ?? "9999") ||
        (a.priority ?? 9) - (b.priority ?? 9)
    );
  }
  // 今日・明日は、その日に時刻のある物を開始の順に先頭へ並べる(9:30 の朝会が7件中6番目にあった)
  const timeOn = (t: ApiTask, day: string) => (t.timeBlockStart?.startsWith(day) ? t.timeBlockStart : null);
  for (const [key, day] of [["today", today], ["tomorrow", tomorrow]] as const) {
    groups[key].sort((a, b) => {
      const ta = timeOn(a, day);
      const tb = timeOn(b, day);
      if (ta && tb) return ta.localeCompare(tb);
      return Number(!ta) - Number(!tb);
    });
  }
  // 「日付なし」は古い順。放置された物ほど上に来て、沈まないようにする。
  // Inbox(まだ決めていない物)は、決めた物の後ろに置く(決めた次の行動が埋もれない)
  const inboxLast = (a: ApiTask, b: ApiTask) => Number(a.status === "inbox") - Number(b.status === "inbox");
  groups.anytime.sort((a, b) => aiLast(a, b) || inboxLast(a, b) || a.createdAt.localeCompare(b.createdAt));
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
      {/* 19時を過ぎたら、一日を終える時の型を出す(場面8) */}
      {evening && <ReferenceHint scene={8} lead="一日を終える前に(場面8)" />}
      {/* 朝は、その日を組み立てる時の型を出す(場面9の【日】と【共通】) */}
      {morning && <ReferenceHint scene={9} lead="今日を組み立てる前に(場面9)" tags={["日", "共通"]} />}

      {/* 圏外で追加して送信待ちの物。一覧に出ないと同じ思いつきをもう一度追加しやすい */}
      <QueuedAdds />

      {/* 自分が判断すべきこと(質問・検収・未整理)を先頭の1行にまとめる。0件の項目は出さない */}
      {pending.questions + pending.review + inboxCount > 0 && (
        <div className="attention-strip">
          <span className="attention-strip-label">要対応</span>
          {pending.questions > 0 && (
            <button
              className="attention-strip-item"
              onClick={() => window.dispatchEvent(new CustomEvent(OPEN_QUESTION_EVENT, { detail: {} }))}
            >
              質問 <b>{pending.questions}</b>
            </button>
          )}
          {pending.review > 0 && (
            <Link href="/review" className="attention-strip-item">
              検収 <b>{pending.review}</b>
            </Link>
          )}
          {inboxCount > 0 && (
            <Link href="/process" className="attention-strip-item">
              Inbox <b>{inboxCount}</b>
            </Link>
          )}
        </div>
      )}

      <PlansStrip plans={plans} today={today} />

      {stale.length === 0 && aiQueue > 0 && (
        <div className="radar">
          <div className="radar-summary">
            <span className="radar-label">停滞なし</span>
            <span className="radar-bundles radar-queue">AI待ち {aiQueue}件(誰でも拾える委任の順番待ち)</span>
          </div>
        </div>
      )}
      {stale.length > 0 && (
        <div className={`radar ${radarOpen ? "open" : ""}`}>
          <button className="radar-summary" onClick={() => setRadarOpen((v) => !v)} aria-expanded={radarOpen}>
            <span className="radar-label">停滞 {stale.length}件</span>
            <span className="radar-bundles">
              {bundles.map((b) => `${b.items[0].bundleLabel} ${b.items.length}`).join(" / ")}
              {aiQueue > 0 && <span className="radar-queue" title="誰でも拾えるAI委任の順番待ち(止まっているわけではない)"> ・AI待ち {aiQueue}</span>}
            </span>
            <span className="radar-toggle">{radarOpen ? "閉じる" : "見る"}</span>
          </button>
          {radarOpen &&
            bundles.map((b) => (
              <div key={b.id} className="radar-bundle">
                <div className="radar-bundle-head">{b.items[0].bundleLabel}</div>
                {b.items.map((item) => (
                  <div key={item.task.id} className="radar-item-row">
                    <button className="radar-item" onClick={() => setModalTask(item.task)} title={item.label}>
                      <span className="task-id">#{item.task.seq}</span>
                      <span className="radar-title">{item.task.title}</span>
                      <span className="radar-kind">{item.label}</span>
                    </button>
                    {/* Backlog に置いたAI委任は、1タップで Todo へ出せばAIが拾う */}
                    {item.kind === "ai_backlog" && (
                      <button className="btn radar-act" onClick={() => moveStatus(item.task, "todo")}>
                        Todoへ出す
                      </button>
                    )}
                  </div>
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
          // 日付なしも畳まずに全部出す(日付の無い物を1か所で見渡したい。#203)
          const list = all;
          return (
            <div key={key} className={`horizon-group ${isCollapsed ? "collapsed" : ""}`}>
              <button
                className={`horizon-head ${key}`}
                onClick={() => toggleGroup(key)}
                aria-expanded={!isCollapsed}
              >
                {GROUP_LABELS[key]}
                <span className="nav-count">{all.length}</span>
                {/* 今日・明日がどういう日か(祝日・注記)を、計画を立てる所で見せる */}
                {(key === "today" || key === "tomorrow") && (
                  <DayBadges labels={dayLabels.get(key === "today" ? today : tomorrow)} max={1} />
                )}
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
                      } ${task.assigneeType === "ai" ? "ai-row" : ""}`}
                      onClick={() => setModalTask(task)}
                    >
                      <RowLead task={task} compact={compact} onReschedule={(date) => resched(task, date)} />
                      <span className="row-title">
                        {task.title}
                        <ParentRef task={task} />
                        <SourceRef task={task} />
                        <DigestLine task={task} />
                        <WaitingLine task={task} />
                      </span>
                      <span className="row-meta">
                        <RowPrio task={task} compact={compact} />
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
                        <BlockedChip task={task} />
                        {/* その日に時刻があれば、予定日の代わりに時刻を出す(何時の予定か分からなかった) */}
                        {task.timeBlockStart && task.scheduledDate && task.timeBlockStart.startsWith(task.scheduledDate) ? (
                          <span className="meta-date meta-time" title="時間枠">
                            {task.scheduledDate !== today && `${fmtShort(task.scheduledDate)} `}
                            {task.timeBlockStart.slice(11, 16).replace(/^0/, "")}
                            {task.timeBlockEnd && `–${task.timeBlockEnd.slice(11, 16).replace(/^0/, "")}`}
                          </span>
                        ) : (
                          task.scheduledDate && <SchedChip date={task.scheduledDate} today={today} />
                        )}
                        {task.dueDate && <DueChip date={task.dueDate} today={today} />}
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
