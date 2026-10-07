"use client";

import { useEffect, useRef, useState } from "react";
import { startEdgeScroll } from "./placeMode";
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

/** 1日あたりの埋まり具合(日付の帯で、どの日が混んでいるかを見せる) */
export interface DayLoad {
  /** 時間枠の合計(分) */
  minutes: number;
  /** 時刻の無い予定日・締切の件数 */
  allDay: number;
}

/** from から days 日分の、日ごとの埋まり具合を読む */
export function useDayLoads(from: string, days: number, enabled: boolean): Map<string, DayLoad> {
  const [loads, setLoads] = useState<Map<string, DayLoad>>(new Map());
  useEffect(() => {
    if (!enabled) return;
    const to = (() => {
      const d = new Date(`${from}T00:00:00`);
      d.setDate(d.getDate() + days - 1);
      return d.toLocaleDateString("sv-SE");
    })();
    let alive = true;
    fetch(`/api/tasks?view=calendar&from=${from}&to=${to}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { tasks?: ApiTask[] } | null) => {
        if (!alive || !d?.tasks) return;
        const map = new Map<string, DayLoad>();
        const get = (day: string) => map.get(day) ?? { minutes: 0, allDay: 0 };
        for (const t of d.tasks) {
          if (t.status === "archived") continue;
          if (t.timeBlockStart) {
            const day = t.timeBlockStart.slice(0, 10);
            const start = minutesOf(t.timeBlockStart);
            const end = t.timeBlockEnd?.startsWith(day) ? minutesOf(t.timeBlockEnd) : start + 60;
            map.set(day, { ...get(day), minutes: get(day).minutes + Math.max(end - start, SLOT) });
          } else {
            for (const day of new Set([t.scheduledDate, t.dueDate].filter((x): x is string => !!x))) {
              map.set(day, { ...get(day), allDay: get(day).allDay + 1 });
            }
          }
        }
        setLoads(map);
      })
      .catch(() => {
        // 読めなくても日付は選べる(混み具合が見えないだけ)
      });
    return () => {
      alive = false;
    };
  }, [from, days, enabled]);
  return loads;
}

const DOW = ["日", "月", "火", "水", "木", "金", "土"];

/**
 * 日付の帯。今日から days 日を横に並べ、日ごとに時間枠の埋まり具合(8時間で満杯)を棒で見せる。
 * 押すとその日、もう一度押すと日付なし。帯の外の日は 📅 で選ぶ
 */
export function DateStrip({
  today,
  days,
  value,
  loads,
  onChange,
}: {
  today: string;
  days: number;
  value: string | null;
  loads: Map<string, DayLoad>;
  onChange: (day: string | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const list = Array.from({ length: days }, (_, i) => {
    const d = new Date(`${today}T00:00:00`);
    d.setDate(d.getDate() + i);
    return d.toLocaleDateString("sv-SE");
  });
  const outside = value !== null && !list.includes(value);
  // 選んだ日が見えるよう横に送る(タイムラインから開いた時など)
  useEffect(() => {
    ref.current?.querySelector(".ds-day.on")?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [value]);
  const keep = { onPointerDown: (e: React.PointerEvent) => e.preventDefault() };
  return (
    <div className="mqa-row date-strip" role="group" aria-label="いつ" ref={ref}>
      <span className="mqa-label">いつ</span>
      {list.map((day, i) => {
        const dow = new Date(`${day}T00:00:00`).getDay();
        const load = loads.get(day);
        const fill = Math.min(1, (load?.minutes ?? 0) / 480);
        return (
          <button
            key={day}
            type="button"
            {...keep}
            className={`ds-day ${value === day ? "on" : ""} ${dow === 0 ? "sun" : dow === 6 ? "sat" : ""}`}
            aria-pressed={value === day}
            aria-label={`${day}${load ? ` 時間枠${Math.round(load.minutes / 60)}時間・終日${load.allDay}件` : ""}`}
            onClick={() => onChange(value === day ? null : day)}
          >
            <span className="ds-dow">{i === 0 ? "今日" : i === 1 ? "明日" : DOW[dow]}</span>
            <span className="ds-num">{Number(day.slice(8, 10))}</span>
            <span className="ds-load" aria-hidden>
              <span style={{ width: `${fill * 100}%` }} />
            </span>
            {load && load.allDay > 0 && <span className="ds-dot" aria-hidden />}
          </button>
        );
      })}
      <label className={`ds-day ds-pick ${outside ? "on" : ""}`}>
        <span className="ds-dow">{outside ? DOW[new Date(`${value}T00:00:00`).getDay()] : "他の日"}</span>
        <span className="ds-num">{outside ? `${Number(value!.slice(5, 7))}/${Number(value!.slice(8, 10))}` : "📅"}</span>
        <input type="date" aria-label="日付を選ぶ" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} />
      </label>
    </div>
  );
}

/**
 * 追加の画面の上に出す、その日のタイムライン。選んだ時刻の枠を、他の予定と並べて見せる。
 * 重なれば赤くする。空いた所を押すとその時刻(15分刻み)から入れる。
 * 入れた枠は、掴んで動かし、下の取っ手で長さを変えられる(カレンダーのアプリと同じ)
 */
export default function MiniTimeline({
  date,
  start,
  duration,
  blocks,
  allDay,
  onChange,
}: {
  date: string;
  start: number | null;
  duration: number;
  blocks: DayBlock[];
  allDay: number;
  onChange: (start: number, duration: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const end = start === null ? null : Math.min(start + duration, 24 * 60);
  const clash = start === null || end === null ? [] : overlapping(blocks, start, end);
  // 枠を動かしている間は、真ん中へ送り直さない(指の下から枠が逃げる)
  const drag = useRef<{
    mode: "move" | "resize";
    y0: number;
    scroll0: number;
    lastY: number;
    start0: number;
    dur0: number;
    moved: boolean;
    stopScroll: () => void;
  } | null>(null);
  const justDragged = useRef(false);

  // 選んだ時刻(無ければ今か朝9時)が真ん中に来るよう送る
  const focusMin = start ?? (date === todayLocal() ? new Date().getHours() * 60 + new Date().getMinutes() : 9 * 60);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || drag.current) return;
    const center = (focusMin + (start === null ? 0 : duration / 2)) * PX_PER_MIN;
    // 枠が既に見えていれば送らない(押した所が動くと、次に押す所を見失う)
    const top = (start ?? focusMin) * PX_PER_MIN;
    const bottom = top + (start === null ? 0 : duration * PX_PER_MIN);
    if (start !== null && top >= el.scrollTop && bottom <= el.scrollTop + el.clientHeight) return;
    el.scrollTo({ top: Math.max(0, center - el.clientHeight / 2), behavior: "smooth" });
  }, [focusMin, duration, start, date]);

  const nowMin = date === todayLocal() ? new Date().getHours() * 60 + new Date().getMinutes() : null;

  /** 指の位置から枠を決め直す。送った分(スクロール)も足す(送っても枠が指の下に残るように) */
  const applyDrag = () => {
    const d = drag.current;
    const el = scrollRef.current;
    if (!d || !el) return;
    const steps = Math.round((d.lastY - d.y0 + el.scrollTop - d.scroll0) / PX_PER_MIN / SLOT) * SLOT;
    if (steps !== 0) d.moved = true;
    if (d.mode === "move") onChange(Math.max(0, Math.min(d.start0 + steps, 24 * 60 - d.dur0)), d.dur0);
    else onChange(d.start0, Math.max(SLOT, Math.min(d.dur0 + steps, 24 * 60 - d.start0)));
  };
  const beginDrag = (e: React.PointerEvent, mode: "move" | "resize") => {
    if (start === null || !scrollRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    // 指を枠の上下の端に寄せている間は、タイムラインを送る
    const stopScroll = startEdgeScroll(
      () => scrollRef.current,
      () => drag.current?.lastY ?? null,
      applyDrag,
      // 小さいタイムラインなので端は狭く取り、掴んだ時から効かせる
      { edge: 28, startInside: true }
    );
    drag.current = { mode, y0: e.clientY, scroll0: scrollRef.current.scrollTop, lastY: e.clientY, start0: start, dur0: duration, moved: false, stopScroll };
  };
  const onDragMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.lastY = e.clientY;
    applyDrag();
  };
  const endDrag = () => {
    const d = drag.current;
    d?.stopScroll();
    if (d?.moved) {
      // 離した時の click で、押した所へ枠を置き直さない
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 250);
    }
    drag.current = null;
  };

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
        {start === null ? (
          <span className="mini-tl-hint">空いた所を押すと、その時刻から入ります</span>
        ) : (
          <span className="mini-tl-hint">枠を掴んで動かす・下の取っ手で長さを変える</span>
        )}
      </div>
      <div className="mini-tl-scroll" ref={scrollRef}>
        <div
          className="mini-tl-body"
          style={{ height: 24 * 60 * PX_PER_MIN }}
          // キーボードを閉じないよう、押してもフォーカスを動かさない
          onPointerDown={(e) => e.preventDefault()}
          onClick={(e) => {
            if (justDragged.current || (e.target as HTMLElement).closest(".mini-tl-draft")) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const raw = (e.clientY - rect.top) / PX_PER_MIN;
            onChange(Math.max(0, Math.min(Math.floor(raw / SLOT) * SLOT, 24 * 60 - duration)), duration);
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
              style={{ top: start * PX_PER_MIN, height: Math.max((end - start) * PX_PER_MIN - 2, 18) }}
              onPointerDown={(e) => beginDrag(e, "move")}
              onPointerMove={onDragMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              {formatTime(start)}–{formatTime(end)} このタスク
              <span
                className="mini-tl-grip"
                aria-label="長さを変える"
                onPointerDown={(e) => beginDrag(e, "resize")}
                onPointerMove={onDragMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
