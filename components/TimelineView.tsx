"use client";

import { useEffect, useState } from "react";
import AttentionBell from "./AttentionBell";
import CalendarView from "./CalendarView";
import TaskModal from "./TaskModal";
import TimelinePane, { todayLocal } from "./TimelinePane";
import type { ApiTask } from "./types";

type Mode = "day" | "week" | "month";
const MODES: { id: Mode; label: string }[] = [
  { id: "day", label: "日" },
  { id: "week", label: "週" },
  { id: "month", label: "月" },
];
const MODE_KEY = "todo:timeline:mode";

/**
 * タイムライン(タイムブロッキング)専用ページ。日・週・月を切り替える。
 * 日は時間の格子に置く作業、週と月は Googleカレンダーのような見渡し(日付を押すとその日を開く)
 */
export default function TimelineView() {
  const [editing, setEditing] = useState<ApiTask | null>(null);
  const [mode, setModeState] = useState<Mode>("day");
  const [date, setDate] = useState(todayLocal());

  // 表示の切り替えは URL(?mode=)と端末に覚える(開き直しても同じ表示で開く)
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("mode");
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(MODE_KEY);
    } catch {
      // 保存できない端末では毎回「日」で開く
    }
    const m = [fromUrl, saved].find((v): v is Mode => v === "day" || v === "week" || v === "month");
    if (m) setModeState(m);
  }, []);

  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      // 覚えられなくても切り替えはできる
    }
    window.history.replaceState(null, "", m === "day" ? "/timeline" : `/timeline?mode=${m}`);
  };

  const openDay = (d: string) => {
    setDate(d);
    setMode("day");
  };

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">タイムライン</h1>
        <div className="header-tools">
          <div className="seg-control timeline-modes" role="tablist" aria-label="表示の単位">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={mode === m.id}
                className={mode === m.id ? "on" : ""}
                onClick={() => setMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
          <AttentionBell />
        </div>
      </div>
      {mode === "day" ? (
        // 週・月から日付を押した時は、その日で開き直す
        <TimelinePane key={date} initialDate={date} onDateChange={setDate} onEdit={setEditing} />
      ) : (
        <CalendarView mode={mode} date={date} onDateChange={setDate} onOpenDay={openDay} onEdit={setEditing} />
      )}
      {editing && <TaskModal id={editing.id} initial={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
