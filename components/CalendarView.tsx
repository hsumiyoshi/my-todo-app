"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { REFRESH_EVENT, submitQuickAdd, toastAdded } from "./QuickAdd";
import { usePolling } from "./usePolling";
import { STATUS_DOT, type ApiTask } from "./types";
import {
  DEFAULT_DURATION_MIN,
  INITIAL_SCROLL_HOUR,
  PX_PER_MIN,
  SNAP_MIN,
  formatTime,
  layoutBlocks,
  minutesOf,
  shiftDate,
  toLocalDatetime,
  todayLocal,
} from "./TimelinePane";

export type CalendarMode = "week" | "month";

const WEEKDAYS = ["月", "火", "水", "木", "金", "土", "日"];
/** 月表示で1日に出す件数。超えた分は「+n件」にまとめ、押すとその日を開く */
const MONTH_CELL_MAX = 3;

/** その日を含む週の月曜(週次レビューと同じく月曜始まり) */
function mondayOf(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  const offset = (d.getDay() + 6) % 7;
  return shiftDate(date, -offset);
}

function firstOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function shiftMonth(date: string, months: number): string {
  const d = new Date(`${firstOfMonth(date)}T00:00:00`);
  d.setMonth(d.getMonth() + months);
  return d.toLocaleDateString("sv-SE");
}

const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** 1日分の表示項目。時刻のある物(タイムブロック)・予定日・締切の3種 */
interface DayItem {
  task: ApiTask;
  kind: "block" | "scheduled" | "due";
  startMin?: number;
}

function itemsOn(tasks: ApiTask[], day: string): DayItem[] {
  const blocks: DayItem[] = [];
  const dated: DayItem[] = [];
  for (const t of tasks) {
    if (t.timeBlockStart?.startsWith(day)) blocks.push({ task: t, kind: "block", startMin: minutesOf(t.timeBlockStart) });
    else if (t.scheduledDate === day) dated.push({ task: t, kind: "scheduled" });
    // 締切は、予定日やタイムブロックと別の日なら締切の日にも出す
    if (t.dueDate === day && !t.timeBlockStart?.startsWith(day) && t.scheduledDate !== day) dated.push({ task: t, kind: "due" });
  }
  blocks.sort((a, b) => a.startMin! - b.startMin!);
  return [...blocks, ...dated];
}

const struckOf = (t: ApiTask) => t.status === "done" || t.status === "archived";

/**
 * 週・月のカレンダー。日のタイムラインと同じデータ(タイムブロック・予定日・締切)を、
 * Googleカレンダーのように週は時間の格子、月は日のマスで見せる。
 * タスクを押すと詳細、日付を押すとその日のタイムラインを開く
 */
export default function CalendarView({
  mode,
  date,
  onDateChange,
  onOpenDay,
  onEdit,
}: {
  mode: CalendarMode;
  date: string;
  onDateChange: (date: string) => void;
  onOpenDay: (date: string) => void;
  onEdit: (task: ApiTask) => void;
}) {
  const router = useRouter();
  const today = todayLocal();
  const days = useMemo(() => {
    const start = mode === "week" ? mondayOf(date) : mondayOf(firstOfMonth(date));
    const count = mode === "week" ? 7 : 42;
    return Array.from({ length: count }, (_, i) => shiftDate(start, i));
  }, [mode, date]);
  const from = days[0];
  const to = days[days.length - 1];

  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/tasks?view=calendar&from=${from}&to=${to}`);
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json();
      setTasks(data.tasks);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [from, to, router]);

  useEffect(() => {
    void load();
    const onRefresh = () => void load();
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, [load]);
  usePolling(load);

  const step = (dir: -1 | 1) => onDateChange(mode === "week" ? shiftDate(date, dir * 7) : shiftMonth(date, dir));
  const label =
    mode === "week"
      ? `${date.slice(0, 4)}年 ${md(from)}〜${md(to)}`
      : `${date.slice(0, 4)}年${Number(date.slice(5, 7))}月`;

  return (
    <div className="calendar-pane">
      <div className="timeline-pane-head">
        <div className="date-nav">
          <button className="btn small" onClick={() => step(-1)} aria-label={mode === "week" ? "前の週" : "前の月"}>
            ‹
          </button>
          <button className="btn small" onClick={() => onDateChange(today)}>
            今日
          </button>
          <button className="btn small" onClick={() => step(1)} aria-label={mode === "week" ? "次の週" : "次の月"}>
            ›
          </button>
          <span className="date-label">{label}</span>
        </div>
      </div>
      {failed && tasks === null ? (
        <div className="empty">読み込めませんでした。電波の良い所で開き直してください</div>
      ) : tasks === null ? (
        <div className="empty">読み込み中…</div>
      ) : mode === "week" ? (
        <WeekGrid days={days} today={today} tasks={tasks} onOpenDay={onOpenDay} onEdit={onEdit} />
      ) : (
        <MonthGrid days={days} month={date.slice(0, 7)} today={today} tasks={tasks} onOpenDay={onOpenDay} onEdit={onEdit} />
      )}
    </div>
  );
}

function ItemChip({
  item,
  onEdit,
  drag,
}: {
  item: DayItem;
  onEdit: (task: ApiTask) => void;
  /** 週表示の終日の行では、掴んで時間の格子に落とすと時間枠になる */
  drag?: { onStart: () => void; onEnd: () => void; suppressed: () => boolean };
}) {
  const { task, kind } = item;
  const color = (STATUS_DOT[task.status] ?? STATUS_DOT.todo).color;
  return (
    <button
      type="button"
      className={`cal-chip cal-kind-${kind} ${struckOf(task) ? "struck" : ""}`}
      style={kind === "due" ? undefined : { borderLeftColor: color }}
      title={drag ? `${task.title}(時間の格子へドラッグすると時間枠に置く)` : task.title}
      draggable={!!drag}
      onDragStart={
        drag &&
        ((e) => {
          e.dataTransfer.setData("text/plain", task.id);
          drag.onStart();
        })
      }
      onDragEnd={drag?.onEnd}
      onClick={(e) => {
        e.stopPropagation();
        if (!drag?.suppressed()) onEdit(task);
      }}
    >
      {kind === "block" && <span className="cal-chip-time">{formatTime(item.startMin!)}</span>}
      {kind === "due" && <span className="cal-chip-due">締切</span>}
      <span className="cal-chip-title">{task.title}</span>
    </button>
  );
}

function WeekGrid({
  days,
  today,
  tasks,
  onOpenDay,
  onEdit,
}: {
  days: string[];
  today: string;
  tasks: ApiTask[];
  onOpenDay: (date: string) => void;
  onEdit: (task: ApiTask) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; duration: number } | null>(null);
  const [drop, setDrop] = useState<{ day: string; startMin: number; duration: number } | null>(null);
  const suppressClick = useRef(false);

  // 0時始まりの格子を、初期表示では朝の時間帯に合わせる
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = INITIAL_SCROLL_HOUR * 60 * PX_PER_MIN - 6;
  }, [days[0]]);

  const snapAt = (e: React.DragEvent<HTMLDivElement>, duration: number) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = (e.clientY - rect.top) / PX_PER_MIN;
    return Math.max(0, Math.min(Math.round(raw / SNAP_MIN) * SNAP_MIN, 24 * 60 - duration));
  };

  const move = async (taskId: string, day: string, startMin: number, duration: number) => {
    await fetch(`/api/tasks/${taskId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        timeBlockStart: toLocalDatetime(day, startMin),
        timeBlockEnd: toLocalDatetime(day, Math.min(startMin + duration, 24 * 60)),
      }),
    });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };

  // 空いた時間を押すと、その時刻から1時間の枠で新しいタスクを書ける(Googleカレンダーと同じ)
  const [draft, setDraft] = useState<{ day: string; startMin: number } | null>(null);
  const [draftText, setDraftText] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const openDraft = (e: React.MouseEvent<HTMLDivElement>, day: string) => {
    if (suppressClick.current || (e.target as HTMLElement).closest(".cal-block, .cal-draft")) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = (e.clientY - rect.top) / PX_PER_MIN;
    const startMin = Math.max(0, Math.min(Math.floor(raw / 30) * 30, 24 * 60 - 30));
    setDraft({ day, startMin });
    setDraftText("");
    setDraftError(null);
  };
  const submitDraft = async () => {
    if (!draft || !draftText.trim()) return setDraft(null);
    const end = Math.min(draft.startMin + DEFAULT_DURATION_MIN, 24 * 60);
    // 記法(#タグ・@ai など)も使える。時刻を書けば、押した時刻より記法を優先する
    const res = await submitQuickAdd(draftText, "todo", undefined, {
      scheduledDate: draft.day,
      timeBlockStart: toLocalDatetime(draft.day, draft.startMin),
      timeBlockEnd: toLocalDatetime(draft.day, end),
    });
    if (!res.ok) return setDraftError(res.error);
    setDraft(null);
    toastAdded(res.added);
  };

  const endDrag = () => {
    dragRef.current = null;
    setDrop(null);
    suppressClick.current = true;
    setTimeout(() => (suppressClick.current = false), 200);
  };
  // 終日の物は見積り(無ければ1時間)の長さで置く。完了・アーカイブ済みは置かない
  const allDayDrag = (task: ApiTask) =>
    struckOf(task)
      ? undefined
      : {
          onStart: () => {
            dragRef.current = { id: task.id, duration: Math.min(task.estimateMin || DEFAULT_DURATION_MIN, 24 * 60) };
          },
          onEnd: endDrag,
          suppressed: () => suppressClick.current,
        };

  const hours = Array.from({ length: 24 }, (_, h) => h);
  return (
    <div className="cal-week">
      <div className="cal-week-head">
        <div className="cal-gutter" />
        {days.map((day, i) => (
          <button
            key={day}
            type="button"
            className={`cal-day-head ${day === today ? "today" : ""} ${i >= 5 ? "weekend" : ""}`}
            onClick={() => onOpenDay(day)}
            title="この日のタイムラインを開く"
          >
            <span className="cal-dow">{WEEKDAYS[i]}</span>
            <span className="cal-dom">{Number(day.slice(8, 10))}</span>
          </button>
        ))}
      </div>
      {/* 時刻の無い物(予定日・締切)は、格子の上の終日の行に出す。格子へドラッグすると時間枠になる */}
      <div className="cal-allday">
        <div className="cal-gutter cal-allday-label">終日</div>
        {days.map((day) => (
          <div key={day} className="cal-allday-cell">
            {itemsOn(tasks, day)
              .filter((it) => it.kind !== "block")
              .map((it) => (
                <ItemChip key={`${it.task.id}-${it.kind}`} item={it} onEdit={onEdit} drag={allDayDrag(it.task)} />
              ))}
          </div>
        ))}
      </div>
      <div className="cal-week-scroll" ref={scrollRef}>
        <div className="cal-week-body" style={{ height: 24 * 60 * PX_PER_MIN }}>
          <div className="cal-gutter cal-hours">
            {hours.map((h) => (
              <span key={h} className="cal-hour-label" style={{ top: h * 60 * PX_PER_MIN }}>
                {h}:00
              </span>
            ))}
          </div>
          {days.map((day) => {
            const blocked = tasks.filter((t) => t.timeBlockStart?.startsWith(day));
            return (
              <div
                key={day}
                className={`cal-day-col ${day === today ? "today" : ""}`}
                onClick={(e) => openDraft(e, day)}
                onDragOver={(e) => {
                  const d = dragRef.current;
                  if (!d) return;
                  e.preventDefault();
                  setDrop({ day, startMin: snapAt(e, d.duration), duration: d.duration });
                }}
                onDragLeave={() => setDrop((p) => (p?.day === day ? null : p))}
                onDrop={(e) => {
                  e.preventDefault();
                  const d = dragRef.current;
                  setDrop(null);
                  if (!d) return;
                  void move(d.id, day, snapAt(e, d.duration), d.duration);
                }}
              >
                {hours.map((h) => (
                  <div key={h} className="cal-hour-line" style={{ top: h * 60 * PX_PER_MIN }} />
                ))}
                {drop?.day === day && (
                  <div
                    className="cal-drop-preview"
                    style={{ top: drop.startMin * PX_PER_MIN, height: drop.duration * PX_PER_MIN }}
                  >
                    {formatTime(drop.startMin)}
                  </div>
                )}
                {draft?.day === day && (
                  <form
                    // 右寄りの曜日では左へ広げる(画面の外へはみ出さない)
                    className={`cal-draft ${days.indexOf(day) >= 4 ? "from-right" : ""}`}
                    style={{ top: draft.startMin * PX_PER_MIN, minHeight: DEFAULT_DURATION_MIN * PX_PER_MIN }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitDraft();
                    }}
                  >
                    <span className="cal-block-time">
                      {formatTime(draft.startMin)}–{formatTime(Math.min(draft.startMin + DEFAULT_DURATION_MIN, 24 * 60))}
                    </span>
                    <input
                      autoFocus
                      aria-label="新しいタスクの題名"
                      placeholder="題名(Enterで追加)"
                      value={draftText}
                      onChange={(e) => setDraftText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setDraft(null);
                        }
                      }}
                      onBlur={() => {
                        // 何も書かずに離れたら閉じる(書きかけは残す)
                        if (!draftText.trim()) setDraft(null);
                      }}
                    />
                    {draftError && <span className="cal-draft-error">{draftError}</span>}
                  </form>
                )}
                {layoutBlocks(blocked).map(({ task, startMin, endMin, lane, lanes }) => {
                  const effEnd = Math.max(endMin, startMin + 15);
                  const color = (STATUS_DOT[task.status] ?? STATUS_DOT.todo).color;
                  return (
                    <div
                      key={task.id}
                      className={`cal-block ${struckOf(task) ? "struck" : ""}`}
                      title={`${formatTime(startMin)}–${formatTime(endMin)} ${task.title}`}
                      style={{
                        top: startMin * PX_PER_MIN,
                        height: (effEnd - startMin) * PX_PER_MIN - 2,
                        left: `calc(${(lane * 100) / lanes}% + 1px)`,
                        width: `calc(${100 / lanes}% - 3px)`,
                        borderLeftColor: color,
                        background: `color-mix(in srgb, ${color} 15%, var(--surface))`,
                      }}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", task.id);
                        dragRef.current = { id: task.id, duration: (task.timeBlockEnd ? endMin : startMin + DEFAULT_DURATION_MIN) - startMin };
                      }}
                      onDragEnd={endDrag}
                      onClick={() => {
                        if (!suppressClick.current) onEdit(task);
                      }}
                    >
                      <span className="cal-block-time">{formatTime(startMin)}</span>
                      <span className="cal-block-title">{task.title}</span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function MonthGrid({
  days,
  month,
  today,
  tasks,
  onOpenDay,
  onEdit,
}: {
  days: string[];
  month: string;
  today: string;
  tasks: ApiTask[];
  onOpenDay: (date: string) => void;
  onEdit: (task: ApiTask) => void;
}) {
  return (
    <div className="cal-month">
      <div className="cal-month-head">
        {WEEKDAYS.map((w, i) => (
          <div key={w} className={`cal-month-dow ${i >= 5 ? "weekend" : ""}`}>
            {w}
          </div>
        ))}
      </div>
      <div className="cal-month-grid">
        {days.map((day) => {
          const items = itemsOn(tasks, day);
          const shown = items.slice(0, MONTH_CELL_MAX);
          const rest = items.length - shown.length;
          return (
            <div
              key={day}
              className={`cal-month-cell ${day.slice(0, 7) !== month ? "other-month" : ""} ${day === today ? "today" : ""}`}
            >
              <button type="button" className="cal-month-date" onClick={() => onOpenDay(day)} title="この日のタイムラインを開く">
                {Number(day.slice(8, 10))}
              </button>
              {shown.map((it) => (
                <ItemChip key={`${it.task.id}-${it.kind}`} item={it} onEdit={onEdit} />
              ))}
              {rest > 0 && (
                <button type="button" className="cal-more" onClick={() => onOpenDay(day)}>
                  +{rest}件
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
