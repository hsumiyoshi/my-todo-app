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
/** 広げた形を端末に覚える(#1096)。開き直しても広げたまま開く */
const MAX_KEY = "todo:timeline:max";
/** 広げた時に <html> に付ける印。左の一覧・今日の3つ・スマホの下のタブと浮かぶボタンを、CSS でしまう */
export const MAX_CLASS = "tl-max";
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
  // タイムラインを画面いっぱいに広げる(#1096)。この画面にいる間だけ効き、ほかの画面へ移ると外れる
  const [maxed, setMaxed] = useState(false);
  useEffect(() => {
    try {
      setMaxed(localStorage.getItem(MAX_KEY) === "1");
    } catch {
      // 覚えられない端末では、毎回ふつうの大きさで開く
    }
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle(MAX_CLASS, maxed);
    return () => document.documentElement.classList.remove(MAX_CLASS);
  }, [maxed]);
  const toggleMax = () => {
    const next = !maxed;
    setMaxed(next);
    try {
      localStorage.setItem(MAX_KEY, next ? "1" : "0");
    } catch {
      // 覚えられなくても、今は広げられる
    }
  };

  // 表示の切り替えは URL(?mode=)と端末に覚える(開き直しても同じ表示で開く)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("mode");
    // その日を開く(?date=YYYY-MM-DD。AI が変えた物 #1227 の注記の「直す」から来る)。日の表示で開く
    const day = params.get("date");
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
      setDate(day);
      setModeState("day");
      return;
    }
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
          <button
            type="button"
            className="btn small tl-max-btn"
            aria-pressed={maxed}
            title={maxed ? "元の大きさに戻す" : "左の一覧と上の帯をしまい、タイムラインを画面いっぱいに広げる"}
            onClick={toggleMax}
          >
            <span aria-hidden="true">{maxed ? "⤡" : "⤢"}</span> {maxed ? "戻す" : "広げる"}
          </button>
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
