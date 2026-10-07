"use client";

import { useEffect, useState } from "react";

/**
 * 指でのタイムライン操作。細かいドラッグが難しいスマホ向けに、
 * 「長押しで選ぶ → 置きたい時刻をタップ」でも時間枠を置けるようにする。
 */

/** 長押しと見なす時間と、指がぶれてよい距離 */
const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP = 10;

/** 指で運んでいる間に、指の少し上へ出す置き先の見出し(指の下は見えないため) */
export interface Ghost {
  x: number;
  y: number;
  title: string;
  /** 例「金 10/9 14:00–15:00」。置けない所では null */
  label: string | null;
}

/** 長押しの後、指を離さずに動かした時の運び方 */
export interface FingerDrag {
  title: string;
  /** 指の位置の置き先を見出しにする(置き先の枠の表示もここで更新する)。置けない所なら null */
  target: (x: number, y: number) => string | null;
  /** 指を離した所に置く */
  drop: (x: number, y: number) => void;
  /** 指を上下の端に寄せた時に送る枠 */
  scrollEl: () => HTMLElement | null;
  setGhost: (g: Ghost | null) => void;
  /** 長押しした時、掴んだ所が要素の上端から何px下か(置いてある予定は、掴んだ所を指の下に保ったまま動かす) */
  grab?: (offsetPx: number) => void;
  /** 運び終えた時の後始末(置き先の枠の表示を消すなど)。moved は指を動かして運んだか(その時は click が来ない) */
  end: (moved: boolean) => void;
}

/**
 * 指を上下の端に寄せている間、枠を送る。深く寄せるほど速い(最大で毎秒およそ4時間分)。
 * 送った時は onScrolled を呼ぶ(置き先の表示を、送った後の位置で作り直す)
 */
export function startEdgeScroll(
  scrollEl: () => HTMLElement | null,
  lastY: () => number | null,
  onScrolled: () => void,
  // 端と見なす幅。startInside は、運び始めから枠の中にいる時(枠の中の物を掴んだ時)
  { edge = 56, startInside = false }: { edge?: number; startInside?: boolean } = {}
) {
  // 指が一度枠に入ってから効かせる(運び始めは枠の上の「終日」や候補にあり、上へ送ってしまっていた)
  let entered = startInside;
  const timer = setInterval(() => {
    const el = scrollEl();
    const y = lastY();
    if (!el || y === null || el.scrollHeight <= el.clientHeight) return;
    const rect = el.getBoundingClientRect();
    if (!entered && y >= rect.top + edge && y <= rect.bottom - edge) entered = true;
    if (!entered) return;
    const depth = y < rect.top + edge ? y - (rect.top + edge) : y > rect.bottom - edge ? y - (rect.bottom - edge) : 0;
    const step = Math.round(Math.max(-1, Math.min(1, depth / edge)) * 6);
    if (step) {
      el.scrollTop += step;
      onScrolled();
    }
  }, 30);
  return () => clearInterval(timer);
}

/**
 * 指で長押ししたら onLong を呼ぶ要素用のハンドラ。マウスは対象外(右クリックやドラッグに任せる)。
 * 長押しの前に指が動いた(スクロールした)時は取りやめる。長押しの後に来る click は onFired で抑える。
 * drag を渡すと、長押しの後に指を離さず動かせば、そのまま運んで離した所に置ける
 */
export function longPressHandlers(onLong: () => void, onFired: () => void, drag?: FingerDrag) {
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") return;
      const x = e.clientX;
      const y = e.clientY;
      const top = (e.currentTarget as HTMLElement).getBoundingClientRect().top;
      const cleanup = () => {
        clearTimeout(timer);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };
      const onMove = (ev: PointerEvent) => {
        if (Math.hypot(ev.clientX - x, ev.clientY - y) > LONG_PRESS_SLOP) cleanup();
      };
      const timer = setTimeout(() => {
        cleanup();
        onFired();
        navigator.vibrate?.(15);
        onLong();
        if (drag) {
          drag.grab?.(y - top);
          followFinger(drag, x, y);
        }
      }, LONG_PRESS_MS);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    // 長押しで出る端末のメニュー(リンクのプレビューなど)を出さない
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  };
}

/** 長押しの後の指を追う。8px 以上動かしてから離したら、その場所に置く(動かさずに離せばタップで置く待ちのまま) */
function followFinger(drag: FingerDrag, x0: number, y0: number) {
  let moved = false;
  let x = x0;
  let y = y0;
  const show = () => drag.setGhost({ x, y, title: drag.title, label: drag.target(x, y) });
  // 運んでいる間は画面をスクロールさせない(指の動きを運ぶ操作に使う)
  const blockScroll = (ev: TouchEvent) => ev.preventDefault();
  const stopScroll = startEdgeScroll(drag.scrollEl, () => (moved ? y : null), show);
  const onMove = (ev: PointerEvent) => {
    x = ev.clientX;
    y = ev.clientY;
    if (!moved && Math.hypot(x - x0, y - y0) < 8) return;
    moved = true;
    show();
  };
  const finish = (drop: boolean) => {
    window.removeEventListener("touchmove", blockScroll);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    stopScroll();
    drag.setGhost(null);
    drag.end(moved);
    if (drop && moved) drag.drop(x, y);
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  window.addEventListener("touchmove", blockScroll, { passive: false });
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
}

/** 運んでいる間、指の少し上に出す置き先の見出し。画面の上端では指の下に出す */
export function DragGhost({ ghost }: { ghost: Ghost }) {
  const above = ghost.y > 110;
  const left = Math.max(8, Math.min(ghost.x - 90, (typeof window === "undefined" ? 400 : window.innerWidth) - 188));
  return (
    <div className={`drag-ghost ${ghost.label ? "" : "nowhere"}`} style={{ left, top: above ? ghost.y - 84 : ghost.y + 36 }} aria-hidden>
      <span className="drag-ghost-when">{ghost.label ?? "ここには置けません"}</span>
      <span className="drag-ghost-title">{ghost.title}</span>
    </div>
  );
}

export interface Placing {
  taskId: string;
  title: string;
  duration: number;
}

/** 置く物を選んでいる間の案内。Esc か「やめる」で取りやめる */
export function PlaceBanner({ placing, onCancel }: { placing: Placing; onCancel: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="place-banner" role="status">
      <span className="place-banner-text">
        「{placing.title}」を置く時刻をタップ({placing.duration}分)
      </span>
      <button type="button" className="btn small" onClick={onCancel}>
        やめる
      </button>
    </div>
  );
}

/** 運んだ先の時刻を、近い方の刻み(15分)にそろえる(掴んだ所の分を引いた後の値を渡す) */
export function roundToSlot(rawMin: number, slot: number, duration: number): number {
  return Math.max(0, Math.min(Math.round(rawMin / slot) * slot, 24 * 60 - Math.min(duration, 24 * 60)));
}

/** タップした位置を、その刻み(15分)の枠の頭の時刻にする(丸めると押した枠の次に置かれる) */
export function floorToSlot(rawMin: number, slot: number, duration: number): number {
  return Math.max(0, Math.min(Math.floor(rawMin / slot) * slot, 24 * 60 - Math.min(duration, 24 * 60)));
}

/** マウスなど細かく指せる端末か(HTML5 のドラッグはこの時だけ使う)。初回の描画では true とみなす */
export function useFinePointer(): boolean {
  const [fine, setFine] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia("(pointer: fine)");
    setFine(mq.matches);
    const onChange = () => setFine(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return fine;
}
