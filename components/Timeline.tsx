"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import type { ApiTask } from "./types";

const DAY_START_HOUR = 6;
const DAY_END_HOUR = 24;
const PX_PER_MIN = 0.8; // 48px / 時間
const SNAP_MIN = 30;
const DEFAULT_DURATION_MIN = 60;

function todayLocal(): string {
  return new Date().toLocaleDateString("sv-SE");
}

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE");
}

/** "YYYY-MM-DDTHH:MM:00" のローカル表記から 0:00 起点の分を返す */
function minutesOf(local: string): number {
  const hh = Number(local.slice(11, 13));
  const mm = Number(local.slice(14, 16));
  return hh * 60 + mm;
}

function toLocalDatetime(date: string, minutes: number): string {
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${date}T${hh}:${mm}:00`;
}

function formatTime(minutes: number): string {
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
function layoutBlocks(blocked: ApiTask[]): Block[] {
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

  // 同時に重なる最大レーン数を各ブロックに反映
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

export default function Timeline() {
  const router = useRouter();
  const [date, setDate] = useState(todayLocal());
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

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
    load();
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const taskId = e.dataTransfer.getData("taskId");
    const duration = Number(e.dataTransfer.getData("duration")) || DEFAULT_DURATION_MIN;
    if (!taskId || !bodyRef.current) return;
    const rect = bodyRef.current.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const rawMin = DAY_START_HOUR * 60 + y / PX_PER_MIN;
    const snapped = Math.round(rawMin / SNAP_MIN) * SNAP_MIN;
    const startMin = Math.max(
      DAY_START_HOUR * 60,
      Math.min(snapped, DAY_END_HOUR * 60 - SNAP_MIN)
    );
    patchBlock(taskId, startMin, duration);
  };

  if (tasks === null) return <div className="empty">読み込み中…</div>;

  const blocked = tasks.filter((t) => t.timeBlockStart?.startsWith(date));
  const unscheduled = tasks.filter(
    (t) => !t.timeBlockStart && t.status !== "done" && t.status !== "archived"
  );
  const blocks = layoutBlocks(blocked);
  const totalHeight = (DAY_END_HOUR - DAY_START_HOUR) * 60 * PX_PER_MIN;
  const hours = Array.from(
    { length: DAY_END_HOUR - DAY_START_HOUR },
    (_, i) => DAY_START_HOUR + i
  );

  return (
    <>
      <div className="timeline-header">
        <h1 className="view-title">タイムライン</h1>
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
          <span className="date-label">{date}</span>
        </div>
      </div>

      <div className="timeline-layout">
        <div className="unscheduled">
          <h2>未配置({unscheduled.length})</h2>
          <p className="hint">タイムラインにドラッグして時間を確保</p>
          {unscheduled.map((task) => (
            <div
              key={task.id}
              className="unscheduled-chip"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("taskId", task.id);
                e.dataTransfer.setData(
                  "duration",
                  String(task.estimateMin ?? DEFAULT_DURATION_MIN)
                );
              }}
            >
              <span className="task-title" onClick={() => router.push(`/tasks/${task.id}`)}>
                {task.title}
              </span>
              <span className="chip-meta">{task.estimateMin ? `${task.estimateMin}分` : ""}</span>
            </div>
          ))}
          {unscheduled.length === 0 && <p className="hint">この日の候補はありません</p>}
        </div>

        <div className="timeline-scroll">
          <div
            className="timeline-body"
            ref={bodyRef}
            style={{ height: totalHeight }}
            onDragOver={(e) => e.preventDefault()}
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
            {blocks.map(({ task, startMin, endMin, lane, lanes }) => {
              const top = (startMin - DAY_START_HOUR * 60) * PX_PER_MIN;
              const height = Math.max((endMin - startMin) * PX_PER_MIN, 20);
              const width = 100 / lanes;
              return (
                <div
                  key={task.id}
                  className={`time-block ${task.status === "done" ? "done" : ""}`}
                  style={{
                    top,
                    height,
                    left: `calc(56px + (100% - 64px) * ${(lane * width) / 100})`,
                    width: `calc((100% - 64px) * ${width / 100} - 4px)`,
                  }}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData("taskId", task.id);
                    e.dataTransfer.setData("duration", String(endMin - startMin));
                  }}
                >
                  <div className="block-time">
                    {formatTime(startMin)}–{formatTime(endMin)}
                    <button
                      className="block-remove"
                      title="配置を解除"
                      onClick={() => patchBlock(task.id, null, 0)}
                    >
                      ×
                    </button>
                  </div>
                  <div
                    className="block-title"
                    onClick={() => router.push(`/tasks/${task.id}`)}
                  >
                    {task.title}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
