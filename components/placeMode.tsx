"use client";

import { useEffect, useState } from "react";

/**
 * 指でのタイムライン操作。細かいドラッグが難しいスマホ向けに、
 * 「長押しで選ぶ → 置きたい時刻をタップ」でも時間枠を置けるようにする。
 */

/** 長押しと見なす時間と、指がぶれてよい距離 */
const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP = 10;

/**
 * 指で長押ししたら onLong を呼ぶ要素用のハンドラ。マウスは対象外(右クリックやドラッグに任せる)。
 * 指が動いた(スクロールした)時は取りやめる。長押しの後に来る click は onFired で抑える
 */
export function longPressHandlers(onLong: () => void, onFired: () => void) {
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") return;
      const x = e.clientX;
      const y = e.clientY;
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
      }, LONG_PRESS_MS);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    // 長押しで出る端末のメニュー(リンクのプレビューなど)を出さない
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  };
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

/** タップした位置を、その30分の枠の頭の時刻にする(丸めると押した枠の次に置かれる) */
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
