"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { movedStart, resizedEnd } from "@/lib/blockResize";
import { REFRESH_EVENT } from "./QuickAdd";
import { NewBlockDraftForm, useNewBlockDraft } from "./NewBlockDraft";
import { NEW_BLOCK_MIN, newBlockStart } from "@/lib/newBlock";
import { applyQueued, changeBlock, fetchTasksCached, openTask, QUEUE_EVENT } from "./taskActions";
import { projectedTasks } from "./projected";
import { startEdgeScroll } from "./placeMode";
import { toLocalDatetime } from "./TimelinePane";
import { usePolling } from "./usePolling";
import { useNow } from "./useNow";
import { PHONE_MQ } from "./phone";
import { toggleChat, useChatOpen } from "./ChatDock";
import { ChiefAskCount } from "./ChiefAskCount";
import { useSecretaryName } from "./secretaryName";
import { BOTH_MQ, railYields } from "./chatPlace";
import { DEFAULT_MIN, hm, nowAndNext, railAllDay, railBlocks, railHidden, RAIL_OPEN_KEY, type RailBlock } from "./todayRail";
import type { ApiTask } from "./types";
import { TodayNoBadge, useTodayKey } from "./TodayMark";

/**
 * どの画面にも出す「今日のタイムライン」(#732)。
 * 広い画面(1180px 以上のPC)は右の列。たためる(たたんだ事は端末に覚える)。
 * それより狭い画面とスマホは、本文の上の1行(今と次の予定)。押すと、下から今日のタイムラインが開く。
 * 日のタイムラインの画面では出さない(同じ物が大きく出ている)。
 * 右の列では、マウスで日のタイムラインと同じに動かせる(#1123): 予定を運ぶ・下端を引いて長さを変える・
 * 時刻の無い札を格子へ運んで時刻を付ける。下からの欄(スマホ)は、これまでどおり見るだけ。
 * 右の列は、受付(#1178)と場所を分け合う。受付を開いている間は細くたたみ、押すと受付を閉じて開く
 * (幅 1600px 以上は両方並べる。決まりは components/chatPlace.ts)。
 * 受付を開くボタン(#1179)は、右の列の上・たたんだ列・狭い PC の上の1行に置く。人間は「受付ボタンが AI 画面にしかない」と書き、
 * 置き場は「右の列の上」を選んだ(質問581。左のメニューの「受付と話す」は目に入りにくかった)
 */

/** マウスがこれだけ動いたら、押すのではなく運ぶ操作にする(px) */
const DRAG_PX = 4;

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

/** 運んでいる・引いている間の見え方。place は時刻の無い札を格子へ運んでいる時(inside は格子の上にいるか) */
type RailDrag =
  | { kind: "move" | "resize"; id: string; start: number; end: number }
  | { kind: "place"; id: string; title: string; start: number; end: number; inside: boolean };

/** 今日のタイムラインの本体。右の列とスマホの下からの欄で同じ物を出す。editable は右の列だけ(マウスで動かせる) */
function RailDay({ t, onPicked, editable = false }: { t: ReturnType<typeof useToday>; onPicked?: () => void; editable?: boolean }) {
  const todayDay = useTodayKey();
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  const [drag, setDrag] = useState<RailDrag | null>(null);
  // 右の列では、空いた所を押すと、その時刻から1時間の枠で新しいタスクを書ける(週・日の表示と同じ。#1624)
  const newBlock = useNewBlockDraft();
  // 運んで離した後に来る click を1回だけ食べる(離した所の予定が開いていた)
  const suppress = useRef(false);
  // 初めて出た時は、今の1時間前が上に来るように送る
  useEffect(() => {
    if (scrolled.current || t.nowMin === null || !scrollRef.current || !t.ready) return;
    scrollRef.current.scrollTop = Math.max(0, (t.nowMin - 60) * PX);
    scrolled.current = true;
  }, [t.nowMin, t.ready]);
  const pick = (task: ApiTask) => {
    if (suppress.current) return;
    openTask(task.id, task);
    onPicked?.();
  };
  /** 画面の縦の位置を、格子の 0時からの分にする(格子は送られると動くので、毎回測る) */
  const minAt = (y: number) => (y - (gridRef.current?.getBoundingClientRect().top ?? 0)) / PX;
  /** 格子の見えている所の上にいるか(札を運んでいる時、離して置けるか) */
  const overGrid = (x: number, y: number) => {
    const r = scrollRef.current?.getBoundingClientRect();
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };

  /**
   * マウスで運ぶ・引く。DRAG_PX 動くまでは押しただけとし、離すと今までどおり開く。
   * 動いたら運ぶ操作にして、離した所で drop を呼ぶ。格子の上下の端に寄せている間は、格子を送る。
   * 指は対象にしない(右の列はPCの広い画面だけで、指の操作は日のタイムラインでする)
   */
  const track = (
    e: React.PointerEvent,
    h: { startInside: boolean; preview: (x: number, y: number) => void; drop: (x: number, y: number) => void }
  ) => {
    if (!editable || !t.date || e.pointerType === "touch" || e.button !== 0) return;
    // 運ぶ間に、文字を選ばない
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    let lastX = x0;
    let lastY = y0;
    let armed = false;
    const stopScroll = startEdgeScroll(
      () => scrollRef.current,
      () => (armed ? lastY : null),
      () => h.preview(lastX, lastY),
      { startInside: h.startInside }
    );
    const finish = () => {
      stopScroll();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", finish);
      setDrag(null);
    };
    const onMove = (ev: PointerEvent) => {
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!armed && Math.hypot(lastX - x0, lastY - y0) < DRAG_PX) return;
      armed = true;
      h.preview(lastX, lastY);
    };
    const onUp = (ev: PointerEvent) => {
      const done = armed;
      finish();
      if (!done) return;
      suppress.current = true;
      setTimeout(() => (suppress.current = false), 200);
      h.drop(ev.clientX, ev.clientY);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", finish);
  };
  const save = (task: ApiTask, start: number, end: number) => {
    if (!t.date) return;
    const s = toLocalDatetime(t.date, start);
    const en = toLocalDatetime(t.date, end);
    if (s === task.timeBlockStart && en === task.timeBlockEnd) return;
    void changeBlock(task, s, en);
  };
  /** 置いてある予定を運ぶ。長さを保ち、掴んだ所を指の下に保つ */
  const startMove = (e: React.PointerEvent, b: RailBlock) => {
    const duration = b.end - b.start;
    const grabMin = minAt(e.clientY) - b.start;
    const at = (y: number) => movedStart({ pointerMin: minAt(y), grabMin, duration });
    track(e, {
      startInside: true,
      preview: (_x, y) => {
        const start = at(y);
        setDrag((p) => (p?.kind === "move" && p.id === b.task.id && p.start === start ? p : { kind: "move", id: b.task.id, start, end: start + duration }));
      },
      drop: (_x, y) => {
        const start = at(y);
        if (start !== b.start) save(b.task, start, start + duration);
      },
    });
  };
  /** 下端を引いて長さを変える(日と週と同じ決まり。lib/blockResize.ts) */
  const startResize = (e: React.PointerEvent, b: RailBlock) => {
    e.stopPropagation();
    const grid0 = minAt(e.clientY);
    const endAt = (y: number) => resizedEnd({ startMin: b.start, origEnd: b.end, dy: (minAt(y) - grid0) * PX, pxPerMin: PX });
    track(e, {
      startInside: true,
      preview: (_x, y) => {
        const end = endAt(y);
        setDrag((p) => (p?.kind === "resize" && p.id === b.task.id && p.end === end ? p : { kind: "resize", id: b.task.id, start: b.start, end }));
      },
      drop: (_x, y) => {
        const end = endAt(y);
        if (end !== b.end) save(b.task, b.start, end);
      },
    });
  };
  /** 時刻の無い札(予定日・締切)を格子へ運び、時刻を付ける。長さは見積もり(無ければ60分) */
  const startPlace = (e: React.PointerEvent, task: ApiTask) => {
    const duration = Math.min(task.estimateMin || DEFAULT_MIN, 24 * 60);
    const at = (y: number) => movedStart({ pointerMin: minAt(y), grabMin: 0, duration });
    track(e, {
      startInside: false,
      preview: (x, y) => {
        const start = at(y);
        const inside = overGrid(x, y);
        setDrag((p) =>
          p?.kind === "place" && p.id === task.id && p.start === start && p.inside === inside
            ? p
            : { kind: "place", id: task.id, title: task.title, start, end: start + duration, inside }
        );
      },
      drop: (x, y) => {
        // 格子の外で離したら、何も変えない
        if (!overGrid(x, y)) return;
        const start = at(y);
        save(task, start, start + duration);
      },
    });
  };
  return (
    <div className={`rail-day${drag ? " dragging" : ""}`}>
      {t.allDay.length > 0 && (
        <div className="rail-allday" role="group" aria-label="今日の時刻の無い予定">
          {t.allDay.map((it) => (
            <button
              key={`${it.kind}:${it.task.id}`}
              type="button"
              className={`rail-chip ${it.kind}${drag?.kind === "place" && drag.id === it.task.id ? " lifted" : ""}`}
              title={editable ? `${it.task.title}(格子へ運ぶと、時刻を付けられる)` : undefined}
              onPointerDown={(e) => startPlace(e, it.task)}
              onClick={() => pick(it.task)}
            >
              <span className="rail-chip-kind">{it.kind === "due" ? "締切" : "予定"}</span>
              {it.task.title}
            </button>
          ))}
        </div>
      )}
      {t.ready && t.blocks.length === 0 && <p className="rail-empty">今日の時間の予定はありません</p>}
      <div className="rail-scroll" ref={scrollRef}>
        <div
          className="rail-grid"
          ref={gridRef}
          style={{ height: 24 * 60 * PX }}
          onClick={(e) => {
            if (!editable || !t.date || suppress.current) return;
            if ((e.target as HTMLElement).closest(".rail-block, .cal-draft")) return;
            newBlock.open(t.date, newBlockStart(minAt(e.clientY)));
          }}
        >
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="rail-hour" style={{ top: h * 60 * PX }}>
              <span>{h}:00</span>
            </div>
          ))}
          {t.blocks.map((b: RailBlock) => {
            const moving = drag && drag.kind !== "place" && drag.id === b.task.id ? drag : null;
            const start = moving ? moving.start : b.start;
            const end = moving ? moving.end : b.end;
            const live = t.nowMin !== null && !b.done && !b.ghost && b.start <= t.nowMin && t.nowMin < b.end;
            const past = t.nowMin !== null && b.end <= t.nowMin;
            const cls = `rail-block${b.done ? " done" : ""}${b.ghost ? " ghost" : ""}${live ? " live" : ""}${past ? " past" : ""}${moving ? " moving" : ""}`;
            const style = {
              top: start * PX,
              height: Math.max((end - start) * PX - 2, 16),
              left: `calc(36px + (100% - 38px) * ${b.lane / b.lanes})`,
              width: `calc((100% - 38px) / ${b.lanes} - 2px)`,
            };
            const label = `${hm(b.start)}–${hm(b.end)} ${b.task.title}`;
            // 次の日へまたがる予定は、ここでは動かさない(その日の 24:00 で切って描いているため、終わりが縮んでしまう)
            const canEdit = editable && !(b.task.timeBlockEnd && t.date && !b.task.timeBlockEnd.startsWith(t.date));
            return b.ghost ? (
              <div key={b.task.id} className={cls} style={style} title={`${label}(繰り返しの先の回)`}>
                <span className="rail-time">{hm(b.start)}</span> {b.task.title}
              </div>
            ) : (
              <button
                key={b.task.id}
                type="button"
                className={cls}
                style={style}
                title={canEdit ? `${label}(運ぶと時刻を、下端を引くと長さを変えられる)` : label}
                onPointerDown={canEdit ? (e) => startMove(e, b) : undefined}
                onClick={() => pick(b.task)}
              >
                <span className="rail-time">{moving ? `${hm(start)}–${hm(end)}` : hm(start)}</span>{" "}
                {/* 今日やるの番号(#1477)。番号の順と時間枠の順が食い違うと、見て気づける */}
                <TodayNoBadge task={b.task} day={todayDay} />
                {b.task.title}
                {canEdit && (
                  <span
                    className="rail-block-resize"
                    aria-hidden
                    onPointerDown={(e) => startResize(e, b)}
                    onClick={(e) => e.stopPropagation()}
                  />
                )}
              </button>
            );
          })}
          {drag?.kind === "place" && drag.inside && (
            <div className="rail-block rail-drop" style={{ top: drag.start * PX, height: Math.max((drag.end - drag.start) * PX - 2, 16), left: 36, right: 2 }} aria-hidden>
              <span className="rail-time">
                {hm(drag.start)}–{hm(drag.end)}
              </span>{" "}
              {drag.title}
            </div>
          )}
          {t.nowMin !== null && <div className="rail-now" style={{ top: t.nowMin * PX }} aria-hidden />}
          {newBlock.at && (
            <NewBlockDraftForm d={newBlock} className="rail-new" style={{ top: newBlock.at.startMin * PX, minHeight: NEW_BLOCK_MIN * PX }} />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * 秘書の窓を開け閉めするボタン(#1179。#1371 で受付を秘書にまとめた)。開いている間は押した印を付け、押すと閉じる。
 * place: top = 右の列の上(横長)・side = たたんだ列(縦書き)・strip = 狭い PC の上の1行の右
 */
function ChatButton({ place }: { place: "top" | "side" | "strip" }) {
  const open = useChatOpen();
  const name = useSecretaryName();
  return (
    <button
      type="button"
      className={place === "side" ? "rail-chat-side" : `rail-chat rail-chat-${place}`}
      aria-label={`${name}と話す`}
      aria-pressed={open}
      title={open ? `${name}の窓を閉じる` : `${name}と話す`}
      onClick={() => toggleChat()}
    >
      {place !== "side" && (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 5h16v11h-9l-4 3.5V16H4z" />
        </svg>
      )}
      {place === "top" ? `${name}と話す` : name}
      <ChiefAskCount />
    </button>
  );
}

/** 広い画面の右の列 */
function Rail() {
  const t = useToday(true);
  const [open, setOpen] = useState(true);
  const chatOpen = useChatOpen();
  const both = useMedia(BOTH_MQ);
  // 受付に場所を譲っている間は、たたんだ事を端末に覚えない(受付を閉じると、元に戻る)
  const yields = railYields(chatOpen, !!both);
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
  if (!open || yields) {
    return (
      <aside className="today-rail closed" aria-label="今日のタイムライン(たたんである)">
        <ChatButton place="side" />
        <button
          type="button"
          className="rail-reopen"
          onClick={() => {
            if (yields) toggleChat(false);
            toggle(true);
          }}
          aria-label={yields ? "秘書の窓を閉じて、今日のタイムラインを開く" : "今日のタイムラインを開く"}
          title={yields ? "秘書の窓を閉じて、今日の予定を出す" : undefined}
        >
          今日の予定
        </button>
      </aside>
    );
  }
  return (
    <aside className="today-rail" aria-label="今日のタイムライン">
      <div className="rail-chat-row">
        <ChatButton place="top" />
      </div>
      <div className="rail-head">
        <span className="rail-title">{t.date ? dayTitle(t.date) : "今日"}</span>
        <Link href="/timeline?mode=day" className="rail-link">
          タイムライン
        </Link>
        <button type="button" className="rail-close" onClick={() => toggle(false)} aria-label="今日のタイムラインをたたむ" title="たたむ">
          ›
        </button>
      </div>
      <RailDay t={t} editable />
    </aside>
  );
}

/** 狭い画面とスマホの1行。押すと、下から今日のタイムラインが開く。PC は右に受付のボタンを置く(スマホは右下の丸いボタン) */
function Strip({ phone }: { phone: boolean }) {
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
      <div className="today-strip-row">
        <button type="button" className="today-strip" onClick={() => setSheet(true)} aria-haspopup="dialog">
          <span className="today-strip-label">今日</span>
          <span className="today-strip-text">{text}</span>
          {t.allDay.length > 0 && <span className="today-strip-n">終日 {t.allDay.length}</span>}
        </button>
        {!phone && <ChatButton place="strip" />}
      </div>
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
  return <Strip phone={!!phone} />;
}
