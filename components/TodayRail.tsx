"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import { applyQueued, fetchTasksCached, openTask, QUEUE_EVENT } from "./taskActions";
import { projectedTasks } from "./projected";
import { usePolling } from "./usePolling";
import { useNow } from "./useNow";
import { PHONE_MQ } from "./phone";
import { hm, nowAndNext, railAllDay, railBlocks, railHidden, RAIL_OPEN_KEY, type RailBlock } from "./todayRail";
import type { ApiTask } from "./types";

/**
 * どの画面にも出す「今日のタイムライン」(#732)。
 * 広い画面(1180px 以上のPC)は右の列。たためる(たたんだ事は端末に覚える)。
 * それより狭い画面とスマホは、本文の上の1行(今と次の予定)。押すと、下から今日のタイムラインが開く。
 * 日のタイムラインの画面では出さない(同じ物が大きく出ている)。ここでは見るだけで、置く・動かすは日のタイムラインでする
 */

/** 1分の高さ(日のタイムラインの 1時間 = 48px と同じ) */
const PX = 0.8;
const WIDE_MQ = "(min-width: 1180px)";
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

function useMedia(q: string): boolean | null {
  const [m, setM] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

/** 今日の予定を読む。1分ごとの時計で日をまたいだら、次の日を読み直す */
function useToday(active: boolean) {
  const now = useNow();
  const date = now?.date ?? null;
  const [data, setData] = useState<{ date: string; tasks: ApiTask[]; ghosts: ApiTask[] } | null>(null);
  const [, setTick] = useState(0);
  const load = useCallback(async () => {
    if (!date || !active) return;
    const r = await fetchTasksCached(`/api/tasks?view=calendar&from=${date}&to=${date}`);
    if (r.tasks) setData({ date, tasks: r.tasks, ghosts: projectedTasks(r.projected).tasks });
  }, [date, active]);
  useEffect(() => {
    void load();
    const on = () => void load();
    const onQueue = () => setTick((v) => v + 1);
    window.addEventListener(REFRESH_EVENT, on);
    window.addEventListener(QUEUE_EVENT, onQueue);
    window.addEventListener("online", on);
    return () => {
      window.removeEventListener(REFRESH_EVENT, on);
      window.removeEventListener(QUEUE_EVENT, onQueue);
      window.removeEventListener("online", on);
    };
  }, [load]);
  usePolling(load, 60_000);
  const ready = !!data && data.date === date;
  // 送信待ちの更新も重ねる(動かした予定が、送るまで元の所に見えないように)
  const tasks = ready ? applyQueued(data!.tasks) : [];
  return {
    date,
    nowMin: now?.min ?? null,
    ready,
    blocks: ready && date ? railBlocks(tasks, data!.ghosts, date) : [],
    allDay: ready && date ? railAllDay(tasks, date) : [],
  };
}

function dayTitle(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  return `今日 ${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`;
}

/** 今日のタイムラインの本体。右の列とスマホの下からの欄で同じ物を出す */
function RailDay({ t, onPicked }: { t: ReturnType<typeof useToday>; onPicked?: () => void }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  // 初めて出た時は、今の1時間前が上に来るように送る
  useEffect(() => {
    if (scrolled.current || t.nowMin === null || !scrollRef.current || !t.ready) return;
    scrollRef.current.scrollTop = Math.max(0, (t.nowMin - 60) * PX);
    scrolled.current = true;
  }, [t.nowMin, t.ready]);
  const pick = (task: ApiTask) => {
    openTask(task.id, task);
    onPicked?.();
  };
  return (
    <div className="rail-day">
      {t.allDay.length > 0 && (
        <div className="rail-allday" role="group" aria-label="今日の時刻の無い予定">
          {t.allDay.map((it) => (
            <button key={`${it.kind}:${it.task.id}`} type="button" className={`rail-chip ${it.kind}`} onClick={() => pick(it.task)}>
              <span className="rail-chip-kind">{it.kind === "due" ? "締切" : "予定"}</span>
              {it.task.title}
            </button>
          ))}
        </div>
      )}
      {t.ready && t.blocks.length === 0 && <p className="rail-empty">今日の時間の予定はありません</p>}
      <div className="rail-scroll" ref={scrollRef}>
        <div className="rail-grid" style={{ height: 24 * 60 * PX }}>
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="rail-hour" style={{ top: h * 60 * PX }}>
              <span>{h}:00</span>
            </div>
          ))}
          {t.blocks.map((b: RailBlock) => {
            const live = t.nowMin !== null && !b.done && !b.ghost && b.start <= t.nowMin && t.nowMin < b.end;
            const past = t.nowMin !== null && b.end <= t.nowMin;
            const cls = `rail-block${b.done ? " done" : ""}${b.ghost ? " ghost" : ""}${live ? " live" : ""}${past ? " past" : ""}`;
            const style = {
              top: b.start * PX,
              height: Math.max((b.end - b.start) * PX - 2, 16),
              left: `calc(36px + (100% - 38px) * ${b.lane / b.lanes})`,
              width: `calc((100% - 38px) / ${b.lanes} - 2px)`,
            };
            const label = `${hm(b.start)}–${hm(b.end)} ${b.task.title}`;
            return b.ghost ? (
              <div key={b.task.id} className={cls} style={style} title={`${label}(繰り返しの先の回)`}>
                <span className="rail-time">{hm(b.start)}</span> {b.task.title}
              </div>
            ) : (
              <button key={b.task.id} type="button" className={cls} style={style} title={label} onClick={() => pick(b.task)}>
                <span className="rail-time">{hm(b.start)}</span> {b.task.title}
              </button>
            );
          })}
          {t.nowMin !== null && <div className="rail-now" style={{ top: t.nowMin * PX }} aria-hidden />}
        </div>
      </div>
    </div>
  );
}

/** 広い画面の右の列 */
function Rail() {
  const t = useToday(true);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem(RAIL_OPEN_KEY) === "0") setOpen(false);
    } catch {
      // 覚えられない時は、開いたまま
    }
  }, []);
  const toggle = (v: boolean) => {
    setOpen(v);
    try {
      localStorage.setItem(RAIL_OPEN_KEY, v ? "1" : "0");
    } catch {
      // 覚えられない時は、今だけ切り替える
    }
  };
  if (!open) {
    return (
      <aside className="today-rail closed" aria-label="今日のタイムライン(たたんである)">
        <button type="button" className="rail-reopen" onClick={() => toggle(true)} aria-label="今日のタイムラインを開く">
          今日の予定
        </button>
      </aside>
    );
  }
  return (
    <aside className="today-rail" aria-label="今日のタイムライン">
      <div className="rail-head">
        <span className="rail-title">{t.date ? dayTitle(t.date) : "今日"}</span>
        <Link href="/timeline?mode=day" className="rail-link">
          タイムライン
        </Link>
        <button type="button" className="rail-close" onClick={() => toggle(false)} aria-label="今日のタイムラインをたたむ" title="たたむ">
          ›
        </button>
      </div>
      <RailDay t={t} />
    </aside>
  );
}

/** 狭い画面とスマホの1行。押すと、下から今日のタイムラインが開く */
function Strip() {
  const t = useToday(true);
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setSheet(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheet]);
  const nn = t.nowMin !== null ? nowAndNext(t.blocks, t.nowMin) : { now: [], next: null };
  const parts: string[] = [];
  if (nn.now[0]) parts.push(`今 ${hm(nn.now[0].start)}–${hm(nn.now[0].end)} ${nn.now[0].task.title}`);
  if (nn.next) parts.push(`次 ${hm(nn.next.start)} ${nn.next.task.title}`);
  const text = !t.ready ? "今日の予定" : parts.length ? parts.join(" ・ ") : t.blocks.length ? "今日の時間の予定は、もうありません" : "今日の時間の予定はありません";
  return (
    <>
      <button type="button" className="today-strip" onClick={() => setSheet(true)} aria-haspopup="dialog">
        <span className="today-strip-label">今日</span>
        <span className="today-strip-text">{text}</span>
        {t.allDay.length > 0 && <span className="today-strip-n">終日 {t.allDay.length}</span>}
      </button>
      {sheet && (
        <>
          <div className="tray-sheet-backdrop" onClick={() => setSheet(false)} />
          <div className="tray-sheet today-sheet" role="dialog" aria-label="今日のタイムライン">
            <div className="tray-sheet-head">
              <span>{t.date ? dayTitle(t.date) : "今日"}</span>
              <Link href="/timeline?mode=day" className="rail-link" onClick={() => setSheet(false)}>
                タイムラインを開く
              </Link>
              <button type="button" className="tray-sheet-x" aria-label="閉じる" onClick={() => setSheet(false)}>
                ×
              </button>
            </div>
            <RailDay t={t} onPicked={() => setSheet(false)} />
          </div>
        </>
      )}
    </>
  );
}

/** 右の列(広い画面)。Shell の本文の右に置く */
export function TodayRail() {
  const pathname = usePathname() ?? "/";
  const wide = useMedia(WIDE_MQ);
  const phone = useMedia(PHONE_MQ);
  if (railHidden(pathname) || !wide || phone) return null;
  return <Rail />;
}

/** 本文の上の1行(狭い画面とスマホ)。Shell の本文の頭に置く */
export function TodayStrip() {
  const pathname = usePathname() ?? "/";
  const wide = useMedia(WIDE_MQ);
  const phone = useMedia(PHONE_MQ);
  if (railHidden(pathname) || wide === null || (wide && !phone)) return null;
  return <Strip />;
}
