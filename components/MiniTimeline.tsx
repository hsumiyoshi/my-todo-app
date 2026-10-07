"use client";

import { useEffect, useRef, useState } from "react";
import { formatTime, minutesOf, todayLocal } from "./TimelinePane";
import { fmtLong } from "./dates";
import type { ApiTask } from "./types";

/** 追加の画面のタイムラインの縮尺(日表示と同じ 1時間 = 48px) */
const PX_PER_MIN = 0.8;
const SLOT = 15;

export interface DayBlock {
  id: string;
  title: string;
  start: number;
  end: number;
}

/**
 * その日に置いてある予定(時間枠)と、時刻の無い予定日・締切の件数を読む。
 * 追加の画面で、選んだ時刻が他の予定と重なるかを見せるのに使う
 */
export function useDayBlocks(date: string | null): { blocks: DayBlock[]; allDay: number; loaded: boolean } {
  const [state, setState] = useState<{ date: string | null; blocks: DayBlock[]; allDay: number }>({ date: null, blocks: [], allDay: 0 });
  useEffect(() => {
    if (!date) return;
    let alive = true;
    fetch(`/api/tasks?view=calendar&from=${date}&to=${date}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { tasks?: ApiTask[] } | null) => {
        if (!alive || !d?.tasks) return;
        const live = d.tasks.filter((t) => t.status !== "archived");
        const blocks = live
          .filter((t) => t.timeBlockStart?.startsWith(date))
          .map((t) => {
            const start = minutesOf(t.timeBlockStart!);
            const end = t.timeBlockEnd?.startsWith(date) ? minutesOf(t.timeBlockEnd) : start + 60;
            return { id: t.id, title: t.title, start, end: Math.max(end, start + SLOT) };
          })
          .sort((a, b) => a.start - b.start);
        const allDay = live.filter((t) => !t.timeBlockStart?.startsWith(date) && (t.scheduledDate === date || t.dueDate === date)).length;
        setState({ date, blocks, allDay });
      })
      .catch(() => {
        // 読めなくても時刻は選べる(重なりが見えないだけ)
      });
    return () => {
      alive = false;
    };
  }, [date]);
  const loaded = state.date === date;
  return { blocks: loaded ? state.blocks : [], allDay: loaded ? state.allDay : 0, loaded };
}

/** 重なっている予定(半開区間で比べる。終わりと始まりが接するだけなら重ならない) */
export function overlapping(blocks: DayBlock[], start: number, end: number): DayBlock[] {
  return blocks.filter((b) => b.start < end && start < b.end);
}

/** from 以降で、duration 分の空きが最初にある15分刻みの時刻。無ければ null */
export function nextFreeSlot(blocks: DayBlock[], from: number, duration: number): number | null {
  for (let s = Math.ceil(from / SLOT) * SLOT; s + duration <= 24 * 60; s += SLOT) {
    if (overlapping(blocks, s, s + duration).length === 0) return s;
  }
  return null;
}

/**
 * 追加の画面の上に出す、その日のタイムライン。選んだ時刻の枠を、他の予定と並べて見せる。
 * 重なれば赤くする。押した所(15分刻み)を開始時刻にする
 */
export default function MiniTimeline({
  date,
  start,
  duration,
  blocks,
  allDay,
  onPick,
}: {
  date: string;
  start: number | null;
  duration: number;
  blocks: DayBlock[];
  allDay: number;
  onPick: (start: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const end = start === null ? null : Math.min(start + duration, 24 * 60);
  const clash = start === null || end === null ? [] : overlapping(blocks, start, end);

  // 選んだ時刻(無ければ今か朝9時)が真ん中に来るよう送る
  const focusMin = start ?? (date === todayLocal() ? new Date().getHours() * 60 + new Date().getMinutes() : 9 * 60);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const center = (focusMin + (start === null ? 0 : duration / 2)) * PX_PER_MIN;
    el.scrollTo({ top: Math.max(0, center - el.clientHeight / 2), behavior: "smooth" });
  }, [focusMin, duration, start, date]);

  const nowMin = date === todayLocal() ? new Date().getHours() * 60 + new Date().getMinutes() : null;

  return (
    <div className="mini-tl" onClick={(e) => e.stopPropagation()}>
      <div className="mini-tl-head">
        <span className="mini-tl-date">{fmtLong(date)}</span>
        {allDay > 0 && <span className="mini-tl-allday">終日 {allDay}件</span>}
        {start !== null && end !== null && (
          <span className={`mini-tl-state ${clash.length ? "clash" : "free"}`}>
            {clash.length ? `⚠ ${clash.map((c) => c.title).join("・")} と重なる` : `${formatTime(start)}–${formatTime(end)} 空いています`}
          </span>
        )}
        {start === null && <span className="mini-tl-hint">押した時刻から入れます</span>}
      </div>
      <div className="mini-tl-scroll" ref={scrollRef}>
        <div
          className="mini-tl-body"
          style={{ height: 24 * 60 * PX_PER_MIN }}
          // キーボードを閉じないよう、押してもフォーカスを動かさない
          onPointerDown={(e) => e.preventDefault()}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const raw = (e.clientY - rect.top) / PX_PER_MIN;
            onPick(Math.max(0, Math.min(Math.floor(raw / SLOT) * SLOT, 24 * 60 - SLOT)));
          }}
        >
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="mini-tl-hour" style={{ top: h * 60 * PX_PER_MIN }}>
              <span>{h}:00</span>
            </div>
          ))}
          {nowMin !== null && <div className="mini-tl-now" style={{ top: nowMin * PX_PER_MIN }} />}
          {blocks.map((b) => (
            <div
              key={b.id}
              className={`mini-tl-block ${clash.some((c) => c.id === b.id) ? "clash" : ""}`}
              style={{ top: b.start * PX_PER_MIN, height: Math.max((b.end - b.start) * PX_PER_MIN - 2, 12) }}
            >
              <span className="mini-tl-time">{formatTime(b.start)}</span> {b.title}
            </div>
          ))}
          {start !== null && end !== null && (
            <div
              className={`mini-tl-draft ${clash.length ? "clash" : ""}`}
              style={{ top: start * PX_PER_MIN, height: Math.max((end - start) * PX_PER_MIN - 2, 12) }}
            >
              {formatTime(start)}–{formatTime(end)} このタスク
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
