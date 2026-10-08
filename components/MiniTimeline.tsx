"use client";

import { useEffect, useRef, useState } from "react";
import { DayBadges, useDayLabels } from "./DayLabels";
import { startEdgeScroll } from "./placeMode";
import { formatTime, minutesOf, todayLocal } from "./TimelinePane";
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

const DOW = ["日", "月", "火", "水", "木", "金", "土"];

/** 「10/9(木)」。今日・明日はそう書く */
function dayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  const t = new Date(`${todayLocal()}T00:00:00`);
  const diff = Math.round((d.getTime() - t.getTime()) / 86_400_000);
  const base = `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]})`;
  return diff === 0 ? `今日 ${base}` : diff === 1 ? `明日 ${base}` : base;
}

/**
 * 追加の画面の上に出す、その日のタイムライン。選んだ時刻の枠を、他の予定と並べて見せる。
 * 重なれば赤くする。空いた所を押すとその時刻(15分刻み)から入れる。
 * 入れた枠は、掴んで動かし、下の取っ手で長さを変えられる(カレンダーのアプリと同じ)。
 * 日付は見出しの ‹ › か、左右のスワイプで変える(予定を見ながら日を選ぶ)
 */
export default function MiniTimeline({
  date,
  start,
  duration,
  blocks,
  allDay,
  onChange,
  onDateChange,
  onTimeClear,
}: {
  date: string;
  start: number | null;
  duration: number;
  blocks: DayBlock[];
  allDay: number;
  onChange: (start: number, duration: number) => void;
  onDateChange: (date: string) => void;
  onTimeClear: () => void;
}) {
  const shift = (days: number) => {
    const d = new Date(`${date}T00:00:00`);
    d.setDate(d.getDate() + days);
    onDateChange(d.toLocaleDateString("sv-SE"));
  };
  // その日がどういう日か(祝日・幼稚園の振替休日など)。予定を決める前に見えるように
  const dayLabels = useDayLabels(date, date);
  // 左右のスワイプで日を送る(縦は今まで通りスクロール)
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const end = start === null ? null : Math.min(start + duration, 24 * 60);
  const clash = start === null || end === null ? [] : overlapping(blocks, start, end);
  // 枠を動かしている間は、真ん中へ送り直さない(指の下から枠が逃げる)
  const drag = useRef<{
    mode: "move" | "resize";
    x0: number;
    lastX: number;
    /** 枠を動かし始めたか。縦に 12px(長さは 6px)動くまで始めない(横のスワイプや手ぶれで時刻がずれた) */
    engaged: boolean;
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

  // キーボードが出て高さが縮んだ時も、選んだ枠を真ん中へ送り直す(縮むと枠が見える範囲の外に出た)
  const startRef = useRef(start);
  startRef.current = start;
  const durRef = useRef(duration);
  durRef.current = duration;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastH = el.clientHeight;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight === lastH) return;
      lastH = el.clientHeight;
      const s0 = startRef.current;
      if (s0 === null || drag.current) return;
      const center = (s0 + durRef.current / 2) * PX_PER_MIN;
      el.scrollTo({ top: Math.max(0, center - el.clientHeight / 2) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const nowMin = date === todayLocal() ? new Date().getHours() * 60 + new Date().getMinutes() : null;

  /** 指の位置から枠を決め直す。送った分(スクロール)も足す(送っても枠が指の下に残るように) */
  const applyDrag = () => {
    const d = drag.current;
    const el = scrollRef.current;
    if (!d || !el) return;
    if (!d.engaged) {
      const dx = Math.abs(d.lastX - d.x0);
      const dy = Math.abs(d.lastY - d.y0);
      if (dy < (d.mode === "resize" ? 6 : 12) || dx > dy) return;
      d.engaged = true;
    }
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
    drag.current = { mode, x0: e.clientX, lastX: e.clientX, engaged: false, y0: e.clientY, scroll0: scrollRef.current.scrollTop, lastY: e.clientY, start0: start, dur0: duration, moved: false, stopScroll };
  };
  const onDragMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.lastY = e.clientY;
    d.lastX = e.clientX;
    applyDrag();
  };
  const endDrag = () => {
    const d = drag.current;
    d?.stopScroll();
    // 枠の上から横に払った時は、空いた所と同じく日を送る(枠が右半分にあり、親指が触れやすい)
    if (d && !d.engaged) {
      const dx = d.lastX - d.x0;
      const dy = d.lastY - d.y0;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 2) {
        justDragged.current = true;
        setTimeout(() => (justDragged.current = false), 250);
        drag.current = null;
        shift(dx < 0 ? 1 : -1);
        return;
      }
    }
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
        <div className="mini-tl-nav" onPointerDown={(e) => e.preventDefault()}>
          <button type="button" className="mini-tl-step" aria-label="前の日" onClick={() => shift(-1)}>
            ‹
          </button>
          {/* 日付を押すと、端末の日付の選択が開く(遠い日へ跳ぶ) */}
          <label className="mini-tl-date">
            {dayLabel(date)}
            <input type="date" aria-label="日付を選ぶ" value={date} onChange={(e) => e.target.value && onDateChange(e.target.value)} />
          </label>
          <button type="button" className="mini-tl-step" aria-label="次の日" onClick={() => shift(1)}>
            ›
          </button>
          {date !== todayLocal() && (
            <button type="button" className="mini-tl-today" onClick={() => onDateChange(todayLocal())}>
              今日
            </button>
          )}
          {start !== null && (
            <button type="button" className="mini-tl-today" onClick={onTimeClear}>
              時刻なし
            </button>
          )}
        </div>
        <DayBadges labels={dayLabels.get(date)} />
        {allDay > 0 && <span className="mini-tl-allday">終日 {allDay}件</span>}
        {start !== null && end !== null && (
          <span className={`mini-tl-state ${clash.length ? "clash" : "free"}`}>
            {clash.length ? `⚠ ${clash.map((c) => c.title).join("・")} と重なる` : `${formatTime(start)}–${formatTime(end)} 空いています`}
          </span>
        )}
        {start === null && <span className="mini-tl-hint">空いた所を押すと、その時刻から入ります</span>}
      </div>
      <div
        className="mini-tl-scroll"
        ref={scrollRef}
        onPointerDown={(e) => {
          swipe.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          const s0 = swipe.current;
          swipe.current = null;
          if (!s0 || drag.current) return;
          const dx = e.clientX - s0.x;
          const dy = e.clientY - s0.y;
          if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 2) {
            justDragged.current = true;
            setTimeout(() => (justDragged.current = false), 250);
            shift(dx < 0 ? 1 : -1);
          }
        }}
      >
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
              {/* 動かせることを、枠の中で知らせる(高さがある時だけ) */}
              {end - start >= 45 && <span className="mini-tl-draft-hint">掴んで移動・下の取っ手で長さ</span>}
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
