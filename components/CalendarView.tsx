"use client";

import { swipeBusy, useSwipeNav } from "./useSwipeNav";
import { useOutsidePan } from "./useOutsidePan";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { QUICKADD_AT_EVENT, REFRESH_EVENT, isPhoneWidth, submitQuickAdd, toastAdded } from "./QuickAdd";
import {
  DragGhost,
  PlaceBanner,
  floorToSlot,
  roundToSlot,
  longPressHandlers,
  useFinePointer,
  type FingerDrag,
  type Ghost,
  type Placing,
} from "./placeMode";
import { usePolling } from "./usePolling";
import { weekStartOf } from "./dates";
import { STATUS_DOT, STATUS_LABELS, type ApiTask } from "./types";
import StatusIcon from "./StatusIcon";
import { placeOf } from "@/lib/place";
import { applyQueued, changeBlock, QUEUE_EVENT } from "./taskActions";
import { DayBadges, isHoliday, useDayLabels, type DayLabel } from "./DayLabels";
import { useWeather, weatherText, WeatherMark } from "./Weather";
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
import { ALLDAY_ROWS, datedOn, pairOf, type DatedPair } from "@/lib/datedItems";
import { hasSpan } from "@/lib/span";
import { isProjected, projectedTasks, type ProjectedRecurrence } from "./projected";
import FrameBands, { BAND_NAME_GAP, hasBandsOn, useFrameSettings } from "./FrameBands";
import { useNow } from "./useNow";
import { resizedEnd } from "@/lib/blockResize";
import { taskById, tasksSig, useMonthPlan } from "./planDrafts";
import { whyLabel, type MonthPlanDraft } from "@/lib/monthPlan";

export type CalendarMode = "week" | "month";

// 日曜始まり(#285)
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const isWeekend = (i: number) => i === 0 || i === 6;
/** 指で下端を引く時、引き始めるまで止める長さ(#1111。日の表示と同じ) */
const RESIZE_HOLD_MS = 200;
/** 月表示で1日に出す件数(少なくとも)。超えた分は「+n件」にまとめ、押すとその日を開く */
const MONTH_CELL_MAX = 3;

/**
 * PC の月表示で1日に出す件数。マスは画面の高さを6週で分けるので(#287)、入るだけ出す。
 * CSS の高さの式と同じ式で数える(マスの実の高さで数えると、札が増えてマスが伸び、また増える)
 */
function useMonthCellMax(): number {
  const [max, setMax] = useState(MONTH_CELL_MAX);
  useEffect(() => {
    const update = () => {
      if (isPhoneWidth()) return setMax(MONTH_CELL_MAX);
      const cell = Math.max(92, (window.innerHeight - 150) / 6);
      // 日付の行(約22px)と「+n件」(約19px)を除いた高さに、札(16px+隙間2px)が何枚入るか
      setMax(Math.max(MONTH_CELL_MAX, Math.floor((cell - 42) / 18.5)));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return max;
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
  for (const t of tasks) {
    if (t.timeBlockStart?.startsWith(day)) blocks.push({ task: t, kind: "block", startMin: minutesOf(t.timeBlockStart) });
  }
  // 時刻の無い物(予定日・締切)は、日のタイムラインの終日の欄と同じ決まりで選ぶ(lib/datedItems.ts)。
  // 締切は、予定日やタイムブロックと別の日なら締切の日にも出す
  const dated: DayItem[] = datedOn(tasks, day);
  blocks.sort((a, b) => a.startMin! - b.startMin!);
  // 済んだ物は後ろへ回す(終日の行・月のマスが完了で埋まり、残りが見えなかった)
  const all = [...blocks, ...dated];
  return [...all.filter((it) => !struckOf(it.task)), ...all.filter((it) => struckOf(it.task))];
}

const struckOf = (t: ApiTask) => t.status === "done" || t.status === "archived";

/**
 * 週の「期間」の行(#737)。期間の印のあるタスクを、始まり(予定日)から終わり(締切)まで、日の列をまたぐ帯で出す。
 * 週の外へはみ出す所は、週の端で切る。済んだ物・Archive は出さない
 */
function SpanRow({ tasks, days, onEdit }: { tasks: ApiTask[]; days: string[]; onEdit: (task: ApiTask) => void }) {
  const first = days[0];
  const last = days[days.length - 1];
  const spans = tasks.filter((t) => hasSpan(t) && !struckOf(t) && t.scheduledDate! <= last && t.dueDate! >= first);
  if (spans.length === 0) return null;
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return (
    <div className="cal-span-row" role="group" aria-label="期間のタスク">
      <div className="cal-gutter cal-allday-label" style={{ gridRow: `1 / span ${spans.length}` }}>
        期間
      </div>
      {spans.map((t, i) => {
        const from = days.indexOf(t.scheduledDate! < first ? first : t.scheduledDate!);
        const to = days.indexOf(t.dueDate! > last ? last : t.dueDate!);
        return (
          <button
            key={t.id}
            type="button"
            className={`cal-span-bar ${t.scheduledDate! < first ? "cut-start" : ""} ${t.dueDate! > last ? "cut-end" : ""}`}
            style={{ gridColumn: `${from + 2} / ${to + 3}`, gridRow: i + 1 }}
            title={`${t.title}(期間 ${md(t.scheduledDate!)}〜${md(t.dueDate!)})`}
            onClick={() => onEdit(t)}
          >
            <span className="cal-span-title">{t.title}</span>
            <span className="cal-span-end">〜{md(t.dueDate!)}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 済んだ物の数の札。押すと、隠した完了を出す・しまう */
function DoneToggle({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  if (count === 0) return null;
  return (
    <button
      type="button"
      className={`cal-done-toggle ${open ? "open" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={open ? "完了をしまう" : "完了を出す"}
    >
      ✓{count}
    </button>
  );
}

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
    const start = mode === "week" ? weekStartOf(date) : weekStartOf(firstOfMonth(date));
    const count = mode === "week" ? 7 : 42;
    return Array.from({ length: count }, (_, i) => shiftDate(start, i));
  }, [mode, date]);
  const from = days[0];
  const to = days[days.length - 1];
  // その日がどういう日か(祝日と注記)
  const labels = useDayLabels(from, to);

  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  // 繰り返しの先の回(#473)。まだ作られていない回を点線で出す
  const [projected, setProjected] = useState<ProjectedRecurrence[]>([]);
  const [failed, setFailed] = useState(false);
  // 1か月の下書き(#1228)。週の格子にだけ点線で出す(月のマスには時刻の軸が無い)
  const { plan, refresh: refreshPlan } = useMonthPlan();
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/tasks?view=calendar&from=${from}&to=${to}`);
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json();
      setTasks(data.tasks);
      setProjected(data.projected ?? []);
      setFailed(false);
      if (mode === "week") refreshPlan(tasksSig(data.tasks));
    } catch {
      setFailed(true);
    }
  }, [from, to, router, mode, refreshPlan]);

  // 送信待ちの更新が増減したら表示に重ね直す
  const [, setQueueVersion] = useState(0);
  useEffect(() => {
    void load();
    const onRefresh = () => void load();
    const onQueue = () => setQueueVersion((v) => v + 1);
    window.addEventListener(REFRESH_EVENT, onRefresh);
    window.addEventListener(QUEUE_EVENT, onQueue);
    return () => {
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      window.removeEventListener(QUEUE_EVENT, onQueue);
    };
  }, [load]);
  usePolling(load);

  // 先の回を押した時は、今開いている回(元のタスク)を開く
  const ghosts = projectedTasks(projected);
  const openTask = (t: ApiTask) => onEdit(ghosts.source.get(t.id) ?? t);
  // 今日から先に時刻のある物(確定して送信待ちの物を含む)の下書きは出さない(置いた予定と重ねない。#1228)
  const placed = new Set(applyQueued(tasks ?? []).filter((t) => (t.timeBlockStart?.slice(0, 10) ?? "") >= today).map((t) => t.id));
  // 下書きのタスクは、この週の一覧に無い事がある(日付の無いタスク)。無ければ1件読む
  const openById = async (id: string) => {
    const task = await taskById(tasks ?? [], id);
    if (task) onEdit(task);
  };

  const step = (dir: -1 | 1) => onDateChange(mode === "week" ? shiftDate(date, dir * 7) : shiftMonth(date, dir));
  // 横のスワイプで前後の週・月へめくる(予定を運んでいる間・置き先を待っている間はめくらない)
  const swipe = useSwipeNav(() => step(-1), () => step(1), swipeBusy);
  const label =
    mode === "week"
      ? `${date.slice(0, 4)}年 ${md(from)}〜${md(to)}`
      : `${date.slice(0, 4)}年${Number(date.slice(5, 7))}月`;

  return (
    <div className="calendar-pane" ref={swipe.ref}>
      <div className="timeline-pane-head">
        <div className="date-nav">
          <button className="btn small date-step" onClick={() => step(-1)} aria-label={mode === "week" ? "前の週" : "前の月"}>
            ‹
          </button>
          {/* 今日を含む週・月を見ている時は出さない(押しても変わらない) */}
          {!(mode === "week" ? days.includes(today) : date.slice(0, 7) === today.slice(0, 7)) && (
            <button className="btn small date-today" onClick={() => onDateChange(today)}>
              今日
            </button>
          )}
          <button className="btn small date-step" onClick={() => step(1)} aria-label={mode === "week" ? "次の週" : "次の月"}>
            ›
          </button>
          <span className="date-label">{label}</span>
        </div>
      </div>
      {failed && tasks === null ? (
        <div className="empty">読み込めませんでした。電波の良い所で開き直してください</div>
      ) : tasks === null ? (
        <div className="empty">読み込み中…</div>
      ) : (
        <div key={swipe.slideKey} className={swipe.slideClass}>
          {mode === "week" ? (
            <WeekGrid
              days={days}
              today={today}
              tasks={[...applyQueued(tasks), ...ghosts.tasks]}
              drafts={(plan?.drafts ?? []).filter((d) => d.date >= today && !placed.has(d.taskId))}
              labels={labels}
              onOpenDay={onOpenDay}
              onEdit={openTask}
              onOpenDraft={(id) => void openById(id)}
            />
          ) : (
            <MonthGrid days={days} month={date.slice(0, 7)} today={today} tasks={[...tasks, ...ghosts.tasks]} labels={labels} onOpenDay={onOpenDay} onEdit={openTask} />
          )}
        </div>
      )}
    </div>
  );
}

function ItemChip({
  item,
  onEdit,
  drag,
  row,
}: {
  item: DayItem;
  onEdit: (task: ApiTask) => void;
  /** 週表示の終日の行では、掴んで時間の格子に落とすと時間枠になる */
  drag?: { onStart: () => void; onEnd: () => void; suppressed: () => boolean; onLongPress: () => void; hold: () => void; fine: boolean; selected: boolean; finger: FingerDrag };
  /** 週の終日の「予定」「締切」の行(#454)。行の見出しが種類を示すので「締切」の文字は出さず、相手の日付を添える。
   *  paired は、マウスを載せた札と同じ件(もう一方の行にある札)の印 */
  row?: { pair: DatedPair | null; paired: boolean; onHover: (id: string | null) => void };
}) {
  const { task, kind } = item;
  const place = placeOf(task);
  const color = (STATUS_DOT[place] ?? STATUS_DOT.todo).color;
  const pair = row?.pair;
  const name = pair ? `${task.title}(${pair.text})` : task.title;
  return (
    <button
      type="button"
      className={`cal-chip cal-kind-${kind} st-${place} ${struckOf(task) ? "struck" : ""} ${drag?.selected ? "placing-src" : ""} ${row?.paired ? "paired" : ""} ${isProjected(task) ? "projected" : ""}`}
      style={kind === "due" || isProjected(task) ? undefined : { borderLeftColor: color }}
      title={isProjected(task) ? `${task.title}(繰り返しの先の回。今の回を完了にすると作られる)` : drag ? `${name}(時間の格子へドラッグすると時間枠に置く)` : name}
      onPointerEnter={row && ((e) => e.pointerType === "mouse" && row.onHover(task.id))}
      onPointerLeave={row && (() => row.onHover(null))}
      draggable={!!drag && drag.fine}
      {...(drag ? longPressHandlers(drag.onLongPress, drag.hold, drag.finger) : {})}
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
      <span className="cal-st" title={STATUS_LABELS[place] ?? place}>
        <StatusIcon status={place} size={10} />
      </span>
      {kind === "block" && <span className="cal-chip-time">{formatTime(item.startMin!)}</span>}
      {kind === "due" && !row && <span className="cal-chip-due">締切</span>}
      <span className="cal-chip-title">{isProjected(task) ? `↻ ${task.title}` : task.title}</span>
      {pair && <span className={`cal-chip-pair ${pair.late ? "late" : ""}`}>{pair.text}</span>}
    </button>
  );
}

function WeekGrid({
  days,
  today,
  tasks,
  drafts,
  labels,
  onOpenDay,
  onEdit,
  onOpenDraft,
}: {
  days: string[];
  today: string;
  tasks: ApiTask[];
  /** 1か月の下書き(#1228)。読むだけ(運べない)。押すとタスクを開く */
  drafts: MonthPlanDraft[];
  labels: Map<string, DayLabel[]>;
  onOpenDay: (date: string) => void;
  onEdit: (task: ApiTask) => void;
  onOpenDraft: (id: string) => void;
}) {
  // テーマの枠(#640 の段2)。曜日ごとの枠を、その日の列に帯で敷く
  const frameSettings = useFrameSettings();
  // 天気(今日から7日先まで。#330)
  const weather = useWeather();
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; duration: number; offsetMin?: number } | null>(null);
  const [drop, setDrop] = useState<{ day: string; startMin: number; duration: number } | null>(null);
  // 今の日付と時刻(#711)。今日の列に赤い線を引く
  const now = useNow();
  const suppressClick = useRef(false);
  const finePointer = useFinePointer();
  // 長押しで選んだ、置き先を待っているタスク。次に時間の格子をタップした所に置く
  const [placing, setPlacing] = useState<Placing | null>(null);
  // 終日の行の完了は、ふだんは数だけ出してしまう(押すと週の全日で出す)
  const [showDone, setShowDone] = useState(false);
  // マウスを載せた終日の札の件。もう一方の行にある同じ件の札にも印を付ける(#454)
  const [hoverId, setHoverId] = useState<string | null>(null);
  const cancelPlacing = useCallback(() => setPlacing(null), []);
  // 長押しの後の click 1回(指を離した時の物)だけを抑える
  const hold = () => {
    suppressClick.current = true;
  };
  const takeSuppressed = () => {
    const was = suppressClick.current;
    suppressClick.current = false;
    return was;
  };

  // 指で運んでいる間の、指の上の見出し(週表示の列は細く、指の下の置き先が見えない)
  const [ghost, setGhost] = useState<Ghost | null>(null);
  /** 指の位置の置き先(曜日の列と、15分刻みの時刻)。掴んだ所の分(offsetMin)を引く。列の外なら null */
  const targetAt = (x: number, y: number, duration: number, offsetMin = 0) => {
    const col = document.elementFromPoint(x, y)?.closest<HTMLElement>(".cal-day-col[data-day]");
    const day = col?.dataset.day;
    if (!col || !day) {
      setDrop(null);
      return null;
    }
    const startMin = roundToSlot((y - col.getBoundingClientRect().top) / PX_PER_MIN - offsetMin, SNAP_MIN, duration);
    setDrop((p) => (p?.day === day && p.startMin === startMin && p.duration === duration ? p : { day, startMin, duration }));
    return { day, startMin };
  };
  /** 指で運ぶ。置いてある予定(grabbed)は掴んだ所を指の下に保ち、運んだ分だけ動かす */
  const fingerDrag = (taskId: string, title: string, duration: number, grabbed = false): FingerDrag => {
    let offsetMin = 0;
    return {
      title,
      grab: grabbed ? (px) => (offsetMin = px / PX_PER_MIN) : undefined,
      target: (x, y) => {
        const t = targetAt(x, y, duration, offsetMin);
        if (!t) return null;
        return `${WEEKDAYS[days.indexOf(t.day)]} ${md(t.day)} ${formatTime(t.startMin)}–${formatTime(Math.min(t.startMin + duration, 24 * 60))}`;
      },
      drop: (x, y) => {
        const t = targetAt(x, y, duration, offsetMin);
        setDrop(null);
        if (!t) return; // 列の外で離したら、タップで置く待ちのまま
        setPlacing(null);
        void move(taskId, t.day, t.startMin, duration);
      },
      scrollEl: () => scrollRef.current,
      setGhost,
      end: (moved) => {
        setDrop(null);
        // 指を動かして離した時は click が来ないので、抑えを解く(次のタップを食べない)
        if (moved) suppressClick.current = false;
      },
    };
  };

  // 0時始まりの格子を、初期表示では朝の時間帯に合わせる
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = INITIAL_SCROLL_HOUR * 60 * PX_PER_MIN - 6;
  }, [days[0]]);

  // 格子の外から縦に払った指も、格子の送りに使う(画面が動かないので、iPhone が画面全体を引き伸ばし、格子が固まって見えた)
  useOutsidePan(scrollRef, { wide: true });

  // スマホの週では、時刻の格子を画面の残りの高さにぴったり合わせ、画面(ページ)を動かさない(#652。日の表示は #370)。
  // 高さを決め打ち(画面 - 240px)にしていたため、ページが画面より長くなり、指で送ると曜日の行ごと上へ流れた。
  // 格子の上端の位置を測って CSS に渡し(--cal-top)、上の行(締切・予定)が増減したら測り直す
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const fit = () => {
      const top = Math.round(el.getBoundingClientRect().top + window.scrollY);
      if (el.style.getPropertyValue("--cal-top") !== `${top}px`) el.style.setProperty("--cal-top", `${top}px`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    // 表の上の物(見出し・知らせ)や、表の中の行(予定日・締切)が増減すると、外側の高さが変わる
    const inner = el.closest(".content-inner");
    if (inner) ro.observe(inner);
    window.addEventListener("resize", fit);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, []);

  // 置いてある予定を動かす時は、掴んだ所が上端から何分下か(offsetMin)を引く。
  // 引かないと上端がマウスの位置へ飛び、15分だけ動かしたつもりが45分動いた
  const snapAt = (e: React.DragEvent<HTMLDivElement>, duration: number, offsetMin = 0) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return roundToSlot((e.clientY - rect.top) / PX_PER_MIN - offsetMin, SNAP_MIN, duration);
  };

  // 送信待ちの列に積み、「取り消す」付きのトーストを出す。予定日は台帳が時間枠の日にそろえる
  const move = async (taskId: string, day: string, startMin: number, duration: number) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const start = toLocalDatetime(day, startMin);
    const end = toLocalDatetime(day, Math.min(startMin + duration, 24 * 60));
    if (start === task.timeBlockStart && end === task.timeBlockEnd) return;
    await changeBlock(task, start, end);
  };

  // 下端を引いて長さを変える(#1111。日の表示と同じ決まり。週には引く所が無く、長さを変えられなかった)。
  // マウスはすぐ引ける。指は 200ms 止めてから引ける(格子を送るつもりで下端に触れた指で、長さが変わらないように)
  const [resizing, setResizing] = useState<{ id: string; endMin: number } | null>(null);
  const startResize = (e: React.PointerEvent, task: ApiTask, day: string, startMin: number, origEnd: number) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const y0 = e.clientY;
    let armed = e.pointerType === "mouse";
    let alive = true;
    const endAt = (y: number) => resizedEnd({ startMin, origEnd, dy: y - y0, pxPerMin: PX_PER_MIN });
    const finish = () => {
      alive = false;
      if (holdTimer) clearTimeout(holdTimer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", finish);
      setResizing(null);
    };
    const onMove = (ev: PointerEvent) => {
      if (!alive) return;
      if (!armed) {
        // 止める前に動いた指は、引く操作にしない
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 6) finish();
        return;
      }
      const endMin = endAt(ev.clientY);
      setResizing((p) => (p?.id === task.id && p.endMin === endMin ? p : { id: task.id, endMin }));
    };
    const onUp = (ev: PointerEvent) => {
      const done = alive && armed;
      finish();
      if (!done) return;
      // 離した所の click を食べる(列の上で離すと、新しいタスクを書く欄が開いた)
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 200);
      const endMin = endAt(ev.clientY);
      if (endMin !== origEnd) void changeBlock(task, toLocalDatetime(day, startMin), toLocalDatetime(day, endMin));
    };
    const holdTimer = armed
      ? null
      : setTimeout(() => {
          if (!alive) return;
          armed = true;
          navigator.vibrate?.(10);
          setResizing({ id: task.id, endMin: origEnd });
        }, RESIZE_HOLD_MS);
    if (armed) setResizing({ id: task.id, endMin: origEnd });
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", finish);
  };

  // 空いた時間を押すと、その時刻から1時間の枠で新しいタスクを書ける(Googleカレンダーと同じ)
  const [draft, setDraft] = useState<{ day: string; startMin: number } | null>(null);
  const [draftText, setDraftText] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const openDraft = (e: React.MouseEvent<HTMLDivElement>, day: string) => {
    if ((e.target as HTMLElement).closest(".cal-block, .cal-draft")) return;
    if (takeSuppressed()) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = (e.clientY - rect.top) / PX_PER_MIN;
    const startMin = Math.max(0, Math.min(Math.floor(raw / SNAP_MIN) * SNAP_MIN, 24 * 60 - SNAP_MIN));
    // スマホは列が細いので、その日・時刻を入れた追加の画面(他の予定との重なりが見える)を開く
    if (isPhoneWidth()) {
      window.dispatchEvent(new CustomEvent(QUICKADD_AT_EVENT, { detail: { date: day, startMin } }));
      return;
    }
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
    struckOf(task) || isProjected(task)
      ? undefined
      : {
          onStart: () => {
            dragRef.current = { id: task.id, duration: Math.min(task.estimateMin || DEFAULT_DURATION_MIN, 24 * 60) };
          },
          onEnd: endDrag,
          suppressed: takeSuppressed,
          onLongPress: () =>
            setPlacing({ taskId: task.id, title: task.title, duration: Math.min(task.estimateMin || DEFAULT_DURATION_MIN, 24 * 60) }),
          finger: fingerDrag(task.id, task.title, Math.min(task.estimateMin || DEFAULT_DURATION_MIN, 24 * 60)),
          hold,
          fine: finePointer,
          selected: placing?.taskId === task.id,
        };

  const hours = Array.from({ length: 24 }, (_, h) => h);
  return (
    <div className="cal-week">
      {placing && !ghost && <PlaceBanner placing={placing} onCancel={cancelPlacing} />}
      {ghost && <DragGhost ghost={ghost} />}
      <div className="cal-week-head">
        <div className="cal-gutter" />
        {days.map((day, i) => (
          <button
            key={day}
            type="button"
            className={`cal-day-head ${day === today ? "today" : ""} ${isWeekend(i) ? "weekend" : ""} ${isHoliday(labels.get(day)) ? "holiday" : ""}`}
            onClick={() => onOpenDay(day)}
            title={[
              ...(labels.get(day) ?? []).map((l) => l.label),
              ...(weather.get(day) ? [weatherText(weather.get(day)!)] : []),
              "この日のタイムラインを開く",
            ].join(" / ")}
          >
            <span className="cal-dow">{WEEKDAYS[i]}</span>
            <span className="cal-dom">{Number(day.slice(8, 10))}</span>
            <WeatherMark w={weather.get(day)} withPop />
            <DayBadges labels={labels.get(day)} max={1} />
          </button>
        ))}
      </div>
      {/* 時刻の無い物は、格子の上の終日の欄に出す。格子へドラッグすると時間枠になる。
          予定日の行と締切の行に分け、札に相手の日付を添える(同じ件が2つ並び、どちらが本体か分からなかった。#454) */}
      {/* 期間の印(#737)のある物は、始まりから終わりまで横に伸びた帯で出す(予定・締切の行には重ねない) */}
      <SpanRow tasks={tasks} days={days} onEdit={onEdit} />
      {ALLDAY_ROWS.map(({ kind, label, name }) => (
        <div key={kind} className={`cal-allday cal-row-${kind}`} role="group" aria-label={name}>
          <div className="cal-gutter cal-allday-label">{label}</div>
          {days.map((day) => {
            const items = itemsOn(tasks, day).filter((it) => it.kind === kind && !hasSpan(it.task));
            const done = items.filter((it) => struckOf(it.task)).length;
            return (
              <div key={day} className="cal-allday-cell">
                {items
                  .filter((it) => showDone || !struckOf(it.task))
                  .map((it) => (
                    <ItemChip
                      key={it.task.id}
                      item={it}
                      onEdit={onEdit}
                      drag={allDayDrag(it.task)}
                      row={{ pair: pairOf(it.task, kind, day), paired: hoverId === it.task.id, onHover: setHoverId }}
                    />
                  ))}
                <DoneToggle count={done} open={showDone} onToggle={() => setShowDone((v) => !v)} />
              </div>
            );
          })}
        </div>
      ))}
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
            // 帯がある日は、帯の名前の列(右の細い列)を空け、予定をその手前までにする(#1095)
            const area = hasBandsOn(frameSettings, day) ? `(100% - ${BAND_NAME_GAP})` : "100%";
            return (
              <div
                key={day}
                className={`cal-day-col ${day === today ? "today" : ""}`}
                data-day={day}
                onClick={(e) => openDraft(e, day)}
                // 置き先待ちの間は、列のどこを押しても(既にある予定の上でも)その時刻に置く
                onClickCapture={(e) => {
                  if (!placing) return;
                  e.stopPropagation();
                  // 長押しを離した時の click は、置く操作に数えない
                  if (takeSuppressed()) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const p = placing;
                  setPlacing(null);
                  void move(p.taskId, day, floorToSlot((e.clientY - rect.top) / PX_PER_MIN, SNAP_MIN, p.duration), p.duration);
                }}
                onDragOver={(e) => {
                  const d = dragRef.current;
                  if (!d) return;
                  e.preventDefault();
                  setDrop({ day, startMin: snapAt(e, d.duration, d.offsetMin), duration: d.duration });
                }}
                onDragLeave={() => setDrop((p) => (p?.day === day ? null : p))}
                onDrop={(e) => {
                  e.preventDefault();
                  const d = dragRef.current;
                  setDrop(null);
                  if (!d) return;
                  void move(d.id, day, snapAt(e, d.duration, d.offsetMin), d.duration);
                }}
              >
                <FrameBands settings={frameSettings} date={day} pxPerMin={PX_PER_MIN} />
                {hours.map((h) => (
                  <div key={h} className="cal-hour-line" style={{ top: h * 60 * PX_PER_MIN }} />
                ))}
                {/* 今の時刻の赤い線(#711)。日表示と同じく、今日の列にだけ引く */}
                {now?.date === day && <div className="cal-now-line" style={{ top: now.min * PX_PER_MIN }} aria-hidden />}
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
                {/* 1か月の下書き(#1228)。点線で薄く出す。置いてある予定とは重ならないので、列の幅いっぱいに出す */}
                {drafts
                  .filter((d) => d.date === day)
                  .map((d) => (
                    <div
                      key={`plan-${d.taskId}`}
                      className="cal-block plan-draft"
                      title={`${formatTime(d.startMin)}–${formatTime(d.endMin)} ${d.title}(下書き・${whyLabel(d.why, d)}。確定は日の画面で)`}
                      style={{
                        top: d.startMin * PX_PER_MIN,
                        height: (d.endMin - d.startMin) * PX_PER_MIN - 2,
                        left: "1px",
                        width: `calc(${area} - 3px)`,
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={`下書き ${formatTime(d.startMin)}–${formatTime(d.endMin)} ${d.title}(${whyLabel(d.why, d)})`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenDraft(d.taskId);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") onOpenDraft(d.taskId);
                      }}
                    >
                      {d.startMin % 60 !== 0 && <span className="cal-block-time">{formatTime(d.startMin)}</span>}
                      <span className="cal-block-title">{d.title}</span>
                    </div>
                  ))}
                {layoutBlocks(blocked).map(({ task, startMin, endMin, lane, lanes }) => {
                  const effEnd = Math.max(endMin, startMin + 15);
                  // 繰り返しの先の回(#473)。点線の枠で出し、運べない。押すと今開いている回を開く
                  if (isProjected(task))
                    return (
                      <div
                        key={task.id}
                        className="cal-block projected"
                        title={`${formatTime(startMin)}–${formatTime(endMin)} ${task.title}(繰り返しの先の回。今の回を完了にすると作られる)`}
                        style={{
                          top: startMin * PX_PER_MIN,
                          height: (effEnd - startMin) * PX_PER_MIN - 2,
                          left: `calc(${area} * ${lane / lanes} + 1px)`,
                          width: `calc(${area} * ${1 / lanes} - 3px)`,
                        }}
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          onEdit(task);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") onEdit(task);
                        }}
                      >
                        {startMin % 60 !== 0 && <span className="cal-block-time">{formatTime(startMin)}</span>}
                        <span className="cal-block-title">↻ {task.title}</span>
                      </div>
                    );
                  const place = placeOf(task);
                  const color = (STATUS_DOT[place] ?? STATUS_DOT.todo).color;
                  // 下端を引いている間は、引いた先の長さで描く(#1111)
                  const sized = resizing?.id === task.id ? resizing.endMin : null;
                  const shownEnd = sized ?? effEnd;
                  return (
                    <div
                      key={task.id}
                      className={`cal-block st-${place} ${struckOf(task) ? "struck" : ""} ${placing?.taskId === task.id ? "placing-src" : ""} ${sized !== null ? "resizing" : ""}`}
                      title={`${formatTime(startMin)}–${formatTime(endMin)} ${task.title}`}
                      style={{
                        top: startMin * PX_PER_MIN,
                        height: (shownEnd - startMin) * PX_PER_MIN - 2,
                        left: `calc(${area} * ${lane / lanes} + 1px)`,
                        width: `calc(${area} * ${1 / lanes} - 3px)`,
                        borderLeftColor: color,
                        background: `color-mix(in srgb, ${color} ${place === "doing" ? 30 : 15}%, var(--surface))`,
                      }}
                      draggable={finePointer}
                      {...longPressHandlers(
                        () =>
                          setPlacing({
                            taskId: task.id,
                            title: task.title,
                            duration: (task.timeBlockEnd ? endMin : startMin + DEFAULT_DURATION_MIN) - startMin,
                          }),
                        hold,
                        fingerDrag(task.id, task.title, (task.timeBlockEnd ? endMin : startMin + DEFAULT_DURATION_MIN) - startMin, true)
                      )}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", task.id);
                        dragRef.current = {
                          id: task.id,
                          duration: (task.timeBlockEnd ? endMin : startMin + DEFAULT_DURATION_MIN) - startMin,
                          offsetMin: (e.clientY - e.currentTarget.getBoundingClientRect().top) / PX_PER_MIN,
                        };
                      }}
                      onDragEnd={endDrag}
                      onClick={() => {
                        if (!takeSuppressed()) onEdit(task);
                      }}
                      // キーボードだけでも開ける
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && e.key === "Enter") {
                          e.preventDefault();
                          onEdit(task);
                        }
                      }}
                    >
                      {/* 時刻は格子の位置で分かるので、正時でない始まり(17:15 など)だけ出す。長さを変えている間は、始まりと終わりを出す */}
                      {sized !== null ? (
                        <span className="cal-block-time">
                          {formatTime(startMin)}–{formatTime(sized)}
                        </span>
                      ) : (
                        startMin % 60 !== 0 && <span className="cal-block-time">{formatTime(startMin)}</span>
                      )}
                      <span className="cal-block-title">
                        <span className="cal-st" title={STATUS_LABELS[place] ?? place}>
                          <StatusIcon status={place} size={10} />
                        </span>
                        {task.title}
                      </span>
                      <div
                        className="cal-block-resize"
                        title="下端を引いて、長さを変える"
                        aria-hidden
                        onPointerDown={(e) => startResize(e, task, day, startMin, effEnd)}
                        onClick={(e) => e.stopPropagation()}
                        onContextMenu={(e) => e.preventDefault()}
                      />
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
  labels,
  onOpenDay,
  onEdit,
}: {
  days: string[];
  month: string;
  today: string;
  tasks: ApiTask[];
  labels: Map<string, DayLabel[]>;
  onOpenDay: (date: string) => void;
  onEdit: (task: ApiTask) => void;
}) {
  const cellMax = useMonthCellMax();
  const weather = useWeather();
  return (
    <div className="cal-month">
      <div className="cal-month-head">
        {WEEKDAYS.map((w, i) => (
          <div key={w} className={`cal-month-dow ${isWeekend(i) ? "weekend" : ""}`}>
            {w}
          </div>
        ))}
      </div>
      <div className="cal-month-grid">
        {days.map((day) => {
          // 月のマスには済んでいない物だけを出し、完了は数だけ添える(押すとその日を開く)
          const all = itemsOn(tasks, day);
          const items = all.filter((it) => !struckOf(it.task));
          const done = all.length - items.length;
          const shown = items.slice(0, cellMax);
          const rest = items.length - shown.length;
          return (
            <div
              key={day}
              className={`cal-month-cell ${day.slice(0, 7) !== month ? "other-month" : ""} ${day === today ? "today" : ""}`}
              // スマホではマスのどこを押してもその日を開く(13px の予定や 22px の日付を狙わせない)
              onClick={() => {
                if (isPhoneWidth()) onOpenDay(day);
              }}
            >
              <button
                type="button"
                className={`cal-month-date ${isHoliday(labels.get(day)) ? "holiday" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDay(day);
                }}
                title="この日のタイムラインを開く"
              >
                {Number(day.slice(8, 10))}
              </button>
              <WeatherMark w={weather.get(day)} />
              <DayBadges labels={labels.get(day)} max={1} />
              {shown.map((it) => (
                <ItemChip
                  key={`${it.task.id}-${it.kind}`}
                  item={it}
                  // スマホの月表示では、予定を押してもその日を開く(PC は今どおりタスクを開く)
                  onEdit={(t) => (isPhoneWidth() ? onOpenDay(day) : onEdit(t))}
                />
              ))}
              {rest > 0 && (
                <button
                  type="button"
                  className="cal-more"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenDay(day);
                  }}
                >
                  +{rest}件
                </button>
              )}
              {done > 0 && (
                <button
                  type="button"
                  className="cal-done-toggle"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenDay(day);
                  }}
                  title={`完了 ${done}件(押すとこの日を開く)`}
                >
                  ✓{done}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
