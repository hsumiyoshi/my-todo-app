"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import { usePolling } from "./usePolling";
import StatusIcon from "./StatusIcon";
import { STATUS_DOT, type ApiTask } from "./types";
import { fmtLong } from "./dates";
import { PlaceBanner, floorToSlot, longPressHandlers, useFinePointer, type Placing } from "./placeMode";

const DAY_START_HOUR = 0;
const DAY_END_HOUR = 24;
/** 初期表示でスクロールを合わせる時刻 */
export const INITIAL_SCROLL_HOUR = 6;
export const PX_PER_MIN = 0.8; // 48px / 時間
export const SNAP_MIN = 30;
const RESIZE_SNAP_MIN = 15;
export const DEFAULT_DURATION_MIN = 60;

export function todayLocal(): string {
  return new Date().toLocaleDateString("sv-SE");
}

export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE");
}

export function minutesOf(local: string): number {
  return Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
}

export function toLocalDatetime(date: string, minutes: number): string {
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${date}T${hh}:${mm}:00`;
}

export function formatTime(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

interface Block {
  task: ApiTask;
  startMin: number;
  endMin: number;
  lane: number;
  lanes: number;
}

/** 重なるブロックにレーンを割り当てる(貪欲法) */
export function layoutBlocks(blocked: ApiTask[]): Block[] {
  const items = blocked
    .map((task) => ({
      task,
      startMin: minutesOf(task.timeBlockStart!),
      endMin: task.timeBlockEnd
        ? minutesOf(task.timeBlockEnd)
        : minutesOf(task.timeBlockStart!) + DEFAULT_DURATION_MIN,
    }))
    .sort((a, b) => a.startMin - b.startMin);

  const laneEnds: number[] = [];
  const withLane = items.map((item) => {
    let lane = laneEnds.findIndex((end) => end <= item.startMin);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = item.endMin;
    return { ...item, lane, lanes: 1 };
  });

  for (const block of withLane) {
    let lanes = 1;
    for (const other of withLane) {
      if (other !== block && other.startMin < block.endMin && other.endMin > block.startMin) {
        lanes = Math.max(lanes, other.lane + 1, block.lane + 1);
      }
    }
    block.lanes = Math.max(lanes, block.lane + 1);
  }
  return withLane;
}

export default function TimelinePane({
  onEdit,
  initialDate,
  onDateChange,
}: {
  onEdit: (task: ApiTask) => void;
  /** 週・月のカレンダーで日付を押した時に、その日を開く */
  initialDate?: string;
  onDateChange?: (date: string) => void;
}) {
  const router = useRouter();
  const [date, setDateState] = useState(initialDate ?? todayLocal());
  const setDate = (d: string) => {
    setDateState(d);
    onDateChange?.(d);
  };
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  // 下端ドラッグでのリサイズ中のプレビュー
  const [preview, setPreview] = useState<{ id: string; endMin: number } | null>(null);
  const resizeRef = useRef<{ id: string; startMin: number; origEnd: number; y0: number } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // HTML5 DnDのdragover中はdataTransferが読めないため、ドラッグ中ブロックの長さをここに保持
  const dragDurationRef = useRef<number | null>(null);
  // ドロップ先プレビュー(スナップ済み開始時刻)。ドラッグ中に着地位置を可視化する
  const [dropPreview, setDropPreview] = useState<{ startMin: number; duration: number } | null>(null);
  // タッチ用カスタムドラッグの状態
  const touchDragRef = useRef<{ taskId: string; duration: number } | null>(null);
  // 長押し(またはグリップのタップ)で選んだ、置き先を待っているタスク。次のタップで置く
  const [placing, setPlacing] = useState<Placing | null>(null);
  const cancelPlacing = useCallback(() => setPlacing(null), []);
  // マウスの端末だけ HTML5 のドラッグを使う(指では長押しが端末のドラッグやメニューに取られる)
  const finePointer = useFinePointer();
  // ドラッグ移動・リサイズの直後に発火するclickでモーダルが開かないよう抑制する
  const suppressClickRef = useRef(false);
  const armSuppressClick = () => {
    suppressClickRef.current = true;
    setTimeout(() => {
      suppressClickRef.current = false;
    }, 200);
  };
  // 長押しは指を離すまでの長さが決まらないので、次の click 1回だけを抑える
  const holdSuppressClick = () => {
    suppressClickRef.current = true;
  };
  const takeSuppressedClick = () => {
    const was = suppressClickRef.current;
    suppressClickRef.current = false;
    return was;
  };

  const load = useCallback(async () => {
    const res = await fetch(`/api/tasks?view=timeline&date=${date}`);
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    const data = await res.json();
    setTasks(data.tasks);
  }, [date, router]);

  useEffect(() => {
    load();
    const onRefresh = () => load();
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, [load]);

  usePolling(load);

  // 0時始まりの全日グリッドを、初期表示では朝の時間帯に合わせておく
  // (初回ロード中はDOMがまだ無いので、読み込み完了も発火条件に含める)
  const loaded = tasks !== null;
  useEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollHeight > el.clientHeight) {
      el.scrollTop = INITIAL_SCROLL_HOUR * 60 * PX_PER_MIN - 6;
    }
  }, [date, loaded]);

  const patchBlock = async (taskId: string, startMin: number | null, durationMin: number) => {
    const body =
      startMin === null
        ? { timeBlockStart: "", timeBlockEnd: "" }
        : {
            timeBlockStart: toLocalDatetime(date, startMin),
            timeBlockEnd: toLocalDatetime(
              date,
              Math.min(startMin + durationMin, DAY_END_HOUR * 60)
            ),
          };
    await fetch(`/api/tasks/${taskId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };

  // 下端のつまみで長さを変える。マウスでも指でも動く(以前はマウスだけだった)
  const startResize = (e: React.PointerEvent, taskId: string, startMin: number, endMin: number) => {
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = { id: taskId, startMin, origEnd: endMin, y0: e.clientY };
    const onMove = (ev: PointerEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      const deltaMin = (ev.clientY - r.y0) / PX_PER_MIN;
      const raw = r.origEnd + deltaMin;
      const snapped = Math.round(raw / RESIZE_SNAP_MIN) * RESIZE_SNAP_MIN;
      const endMinNew = Math.max(r.startMin + RESIZE_SNAP_MIN, Math.min(snapped, DAY_END_HOUR * 60));
      setPreview({ id: r.id, endMin: endMinNew });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      const r = resizeRef.current;
      resizeRef.current = null;
      armSuppressClick();
      if (!r) return;
      const deltaMin = (ev.clientY - r.y0) / PX_PER_MIN;
      const snapped = Math.round((r.origEnd + deltaMin) / RESIZE_SNAP_MIN) * RESIZE_SNAP_MIN;
      const endMinNew = Math.max(r.startMin + RESIZE_SNAP_MIN, Math.min(snapped, DAY_END_HOUR * 60));
      setPreview(null);
      if (endMinNew !== r.origEnd) {
        patchBlock(r.id, r.startMin, endMinNew - r.startMin);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const snapFromClientY = (clientY: number): number | null => {
    if (!bodyRef.current) return null;
    const rect = bodyRef.current.getBoundingClientRect();
    const rawMin = DAY_START_HOUR * 60 + (clientY - rect.top) / PX_PER_MIN;
    const snapped = Math.round(rawMin / SNAP_MIN) * SNAP_MIN;
    return Math.max(DAY_START_HOUR * 60, Math.min(snapped, DAY_END_HOUR * 60 - SNAP_MIN));
  };

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    const startMin = snapFromClientY(e.clientY);
    if (startMin !== null) {
      const duration = dragDurationRef.current ?? DEFAULT_DURATION_MIN;
      setDropPreview((prev) =>
        prev?.startMin === startMin && prev?.duration === duration
          ? prev
          : { startMin, duration }
      );
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const taskId = e.dataTransfer.getData("taskId");
    const duration = dragDurationRef.current ?? DEFAULT_DURATION_MIN;
    dragDurationRef.current = null;
    const startMin = snapFromClientY(e.clientY);
    setDropPreview(null);
    if (!taskId || startMin === null) return;
    patchBlock(taskId, startMin, duration);
  };

  // タッチ端末用: グリップを掴んでのポインタドラッグ(プレビュー付き・指の位置に確実に落ちる)。
  // 8px以上動くまでは「タップ」とみなし、何も書き込まない(誤タップでの暴発防止)
  // グリップをタップしただけなら、そのタスクを「置き先待ち」にする(次に時刻をタップして置く)。
  // 指を枠の上下の端に寄せている間は、枠を自動で送る(見えていない時刻へも運べる)
  const startTouchDrag = (e: React.PointerEvent, task: ApiTask, duration: number) => {
    if (e.pointerType === "mouse") return; // マウスはHTML5 DnDに任せる
    e.stopPropagation();
    const taskId = task.id;
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    let lastY = startY;
    touchDragRef.current = { taskId, duration };
    const showPreview = () => {
      const startMin = snapFromClientY(lastY);
      const d = touchDragRef.current;
      if (startMin !== null && d) setDropPreview({ startMin, duration: d.duration });
    };
    const scroller = setInterval(() => {
      const el = scrollRef.current;
      if (!started || !el) return;
      const rect = el.getBoundingClientRect();
      // 端に深く寄せるほど速く送る(最大で毎秒およそ4時間分)
      const edge = 56;
      const depth = lastY < rect.top + edge ? lastY - (rect.top + edge) : lastY > rect.bottom - edge ? lastY - (rect.bottom - edge) : 0;
      const step = Math.round(Math.max(-1, Math.min(1, depth / edge)) * 6);
      if (step && el.scrollHeight > el.clientHeight) {
        el.scrollTop += step;
        showPreview();
      }
    }, 30);
    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 8) return;
        started = true;
      }
      ev.preventDefault();
      lastY = ev.clientY;
      showPreview();
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      clearInterval(scroller);
      const d = touchDragRef.current;
      touchDragRef.current = null;
      setDropPreview(null);
      if (!started) {
        // タップだけならデータは変えず、置き先待ちにする
        setPlacing({ taskId, title: task.title, duration });
        return;
      }
      armSuppressClick();
      const startMin = snapFromClientY(ev.clientY);
      if (d && startMin !== null) patchBlock(d.taskId, startMin, d.duration);
    };
    const onCancel = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      clearInterval(scroller);
      touchDragRef.current = null;
      setDropPreview(null);
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  if (tasks === null) return <div className="empty">読み込み中…</div>;

  const blocked = tasks.filter((t) => t.timeBlockStart?.startsWith(date));
  const unscheduled = tasks.filter((t) => !t.timeBlockStart && t.status !== "archived");
  const blocks = layoutBlocks(blocked);
  const totalHeight = (DAY_END_HOUR - DAY_START_HOUR) * 60 * PX_PER_MIN;
  const hours = Array.from(
    { length: DAY_END_HOUR - DAY_START_HOUR },
    (_, i) => DAY_START_HOUR + i
  );

  return (
    <div className="timeline-pane">
      <div className="timeline-main">
        <div className="timeline-pane-head">
          <div className="date-nav">
            <button className="btn small" onClick={() => setDate(shiftDate(date, -1))}>
              ◀
            </button>
            <button className="btn small" onClick={() => setDate(todayLocal())}>
              今日
            </button>
            <button className="btn small" onClick={() => setDate(shiftDate(date, 1))}>
              ▶
            </button>
            <span className="date-label">{fmtLong(date)}</span>
          </div>
        </div>

        {placing && <PlaceBanner placing={placing} onCancel={cancelPlacing} />}
        <div className="timeline-scroll" ref={scrollRef}>
        <div
          className={`timeline-body ${placing ? "placing" : ""}`}
          ref={bodyRef}
          // 置き先待ちの間は、枠のどこを押しても(既にある予定の上でも)その時刻に置く
          onClickCapture={(e) => {
            if (!placing || !bodyRef.current) return;
            e.stopPropagation();
            // 長押しを離した時の click は、置く操作に数えない
            if (takeSuppressedClick()) return;
            const rect = bodyRef.current.getBoundingClientRect();
            const raw = DAY_START_HOUR * 60 + (e.clientY - rect.top) / PX_PER_MIN;
            const p = placing;
            setPlacing(null);
            void patchBlock(p.taskId, floorToSlot(raw, SNAP_MIN, p.duration), p.duration);
          }}
          style={{ height: totalHeight }}
          onDragOver={onDragOver}
          onDragLeave={() => setDropPreview(null)}
          onDrop={onDrop}
        >
          {hours.map((hour) => (
            <div
              key={hour}
              className="hour-line"
              style={{ top: (hour - DAY_START_HOUR) * 60 * PX_PER_MIN }}
            >
              <span className="hour-label">{hour}:00</span>
            </div>
          ))}
          {dropPreview && (
            <div
              className="drop-preview"
              style={{
                top: (dropPreview.startMin - DAY_START_HOUR * 60) * PX_PER_MIN,
                height: Math.max(dropPreview.duration * PX_PER_MIN, 16),
              }}
            >
              <span className="drop-preview-label">
                {formatTime(dropPreview.startMin)}–{formatTime(dropPreview.startMin + dropPreview.duration)}
              </span>
            </div>
          )}
          {blocks.map(({ task, startMin, endMin, lane, lanes }) => {
            const effEnd = preview?.id === task.id ? preview.endMin : endMin;
            const top = (startMin - DAY_START_HOUR * 60) * PX_PER_MIN;
            const height = Math.max((effEnd - startMin) * PX_PER_MIN, 20);
            const width = 100 / lanes;
            const color = (STATUS_DOT[task.status] ?? STATUS_DOT.todo).color;
            const struck = task.status === "done" || task.status === "archived";
            const compact = effEnd - startMin < 45;
            return (
              <div
                key={task.id}
                className={`time-block ${struck ? "struck" : ""} ${compact ? "compact" : ""} ${placing?.taskId === task.id ? "placing-src" : ""}`}
                title={`${formatTime(startMin)}–${formatTime(endMin)} ${task.title}`}
                style={{
                  top,
                  height,
                  left: `calc(46px + (100% - 52px) * ${(lane * width) / 100})`,
                  width: `calc((100% - 52px) * ${width / 100} - 4px)`,
                  borderLeftColor: color,
                  background: `color-mix(in srgb, ${color} 13%, var(--surface))`,
                }}
                draggable={finePointer}
                {...longPressHandlers(
                  () => setPlacing({ taskId: task.id, title: task.title, duration: effEnd - startMin }),
                  holdSuppressClick
                )}
                onDragStart={(e) => {
                  e.dataTransfer.setData("taskId", task.id);
                  dragDurationRef.current = endMin - startMin;
                }}
                onDragEnd={() => {
                  dragDurationRef.current = null;
                  armSuppressClick();
                }}
                onClick={() => {
                  if (!takeSuppressedClick()) onEdit(task);
                }}
              >
                <div className="block-time">
                  <span
                    className="drag-grip"
                    title="ドラッグして移動"
                    onPointerDown={(e) => startTouchDrag(e, task, effEnd - startMin)}
                    onClick={(e) => e.stopPropagation()}
                  >
                    ⠿
                  </span>
                  {formatTime(startMin)}–{formatTime(effEnd)}
                  <button
                    className="block-remove"
                    title="配置を解除"
                    onClick={(e) => {
                      e.stopPropagation();
                      patchBlock(task.id, null, 0);
                    }}
                  >
                    ×
                  </button>
                </div>
                <div className="block-title">
                  {task.seq !== null && <span className="task-id">#{task.seq}</span>} {task.title}
                </div>
                <div
                  className="block-resize"
                  title="下端をドラッグして時間を変更"
                  onPointerDown={(e) => startResize(e, task.id, startMin, endMin)}
                  onClick={(e) => e.stopPropagation()}
                />
              </div>
            );
          })}
          </div>
        </div>
      </div>

      <div className="unscheduled-tray">
        <div className="tray-head">未スケジュール({unscheduled.length})</div>
        {unscheduled.length === 0 && <div className="hint">この日の候補はありません</div>}
        {unscheduled.map((task) => {
          const struck = task.status === "done" || task.status === "archived";
          return (
            <div
              key={task.id}
              className={`tray-card ${struck ? "struck" : ""} ${placing?.taskId === task.id ? "placing-src" : ""}`}
              draggable={finePointer}
              {...longPressHandlers(
                () => setPlacing({ taskId: task.id, title: task.title, duration: task.estimateMin ?? DEFAULT_DURATION_MIN }),
                holdSuppressClick
              )}
              onDragStart={(e) => {
                e.dataTransfer.setData("taskId", task.id);
                dragDurationRef.current = task.estimateMin ?? DEFAULT_DURATION_MIN;
              }}
              onDragEnd={() => {
                dragDurationRef.current = null;
                armSuppressClick();
              }}
              title="タイムラインにドラッグして時間を確保"
              onClick={() => {
                if (!takeSuppressedClick()) onEdit(task);
              }}
            >
              <div className="tray-card-top">
                <span
                  className="drag-grip"
                  title="ドラッグして配置"
                  onPointerDown={(e) =>
                    startTouchDrag(e, task, task.estimateMin ?? DEFAULT_DURATION_MIN)
                  }
                  onClick={(e) => e.stopPropagation()}
                >
                  ⠿
                </span>
                <StatusIcon status={task.status} size={13} />
                {task.priority !== null && (
                  <span className="prio-chip" style={{ color: "var(--text-2)" }}>
                    P{task.priority}
                  </span>
                )}
                {task.seq !== null && <span className="task-id">#{task.seq}</span>}
                {/* 自分の分が大半なので、AI担当の時だけ印を付ける */}
                {task.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
              </div>
              <div className="tray-card-title">{task.title}</div>
              {task.estimateMin && <div className="chip-meta">{task.estimateMin}分</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
