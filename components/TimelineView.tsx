"use client";

import { useEffect, useState } from "react";
import AttentionBell from "./AttentionBell";
import CalendarView from "./CalendarView";
import TaskModal from "./TaskModal";
import TimelinePane, { shiftDate, todayLocal } from "./TimelinePane";
import type { ApiTask } from "./types";
import { weekStartOf } from "./dates";

type Mode = "day" | "week" | "month";
const MODES: { id: Mode; label: string }[] = [
  { id: "day", label: "日" },
  { id: "week", label: "週" },
  { id: "month", label: "月" },
];
const MODE_KEY = "todo:timeline:mode";
const WEEKDAY = ["日", "月", "火", "水", "木", "金", "土"];
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** 見出しに出す期間(スマホ)と、今日を含む期間を見ているか */
function periodOf(mode: Mode, date: string, today: string): { label: string; current: boolean } {
  if (mode === "day") {
    const dow = WEEKDAY[new Date(`${date}T00:00:00`).getDay()];
    const year = date.slice(0, 4) !== today.slice(0, 4) ? `${date.slice(0, 4)}/` : "";
    return { label: `${year}${md(date)}(${dow})`, current: date === today };
  }
  if (mode === "week") {
    const from = weekStartOf(date);
    const to = shiftDate(from, 6);
    return { label: `${md(from)}〜${md(to)}`, current: from <= today && today <= to };
  }
  return { label: `${date.slice(0, 4)}年${Number(date.slice(5, 7))}月`, current: date.slice(0, 7) === today.slice(0, 7) };
}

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

  const today = todayLocal();
  const period = periodOf(mode, date, today);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title tl-title">タイムライン</h1>
        {/* スマホ: 見出しの行に期間と「今日」を出す(日・週・月の切り替えは画面の下に浮かべる)。
            カレンダーに使える高さを広げるため */}
        <div className="tl-period">
          <span className="tl-period-label">{period.label}</span>
          {!period.current && (
            <button type="button" className="btn small tl-period-today" onClick={() => setDate(today)}>
              今日
            </button>
          )}
        </div>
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
