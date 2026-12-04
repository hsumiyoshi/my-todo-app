"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 横のスワイプで前後の日・週・月へめくる(タイムラインの日・週・月で共用)。
 * 指で予定を運ぶ操作とぶつからないよう、次の時はめくらない。
 * - 長押し(450ms)の後の動き: 指を置いてから 500ms を過ぎて離したらスワイプとみなさない
 * - 運んでいる間(busy() が true)に動いた指
 * - 横に流れる帯(候補のトレイ)・入力欄・つかみ・つまみから始めた指(ボタンの上は対象。月のマスは札で埋まっている)
 * 横に動いたと分かった指は、ブラウザに渡さない(右へ払うと「戻る」に取られ、前の画面へ戻った)
 */
const SKIP = ".unscheduled-tray, input, textarea, select, .drag-grip, .block-resize, .cal-block-resize, .mini-tl, .place-banner";

/** 指で予定を運んでいる・置き先を待っている間か(画面に出ている印で見る。週・月は部品の中に状態がある) */
export function swipeBusy(): boolean {
  return !!document.querySelector(".drag-ghost, .place-banner, .drop-preview");
}

/** 直前にめくった向き。日表示は日ごとに作り直すので、作り直した側が読む */
let lastSwipe: { dir: "prev" | "next"; at: number } | null = null;

export function useSwipeNav(onPrev: () => void, onNext: () => void, busy: () => boolean = () => false) {
  // めくった向き。中身を少しだけ横から滑り込ませ、めくったことを見せる
  const [slide, setSlide] = useState<{ dir: "prev" | "next"; n: number } | null>(() =>
    lastSwipe && Date.now() - lastSwipe.at < 500 ? { dir: lastSwipe.dir, n: 1 } : null
  );
  const [el, setEl] = useState<HTMLElement | null>(null);
  // 最新の関数を読む(リスナーは要素ごとに1回だけ付ける)
  const fns = useRef({ onPrev, onNext, busy });
  fns.current = { onPrev, onNext, busy };
  const ref = useCallback((node: HTMLElement | null) => setEl(node), []);

  useEffect(() => {
    if (!el) return;
    let s: { x: number; y: number; t: number; cancelled: boolean; horizontal: boolean } | null = null;
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1 || (e.target as HTMLElement).closest(SKIP)) {
        s = null;
        return;
      }
      const t = e.touches[0];
      s = { x: t.clientX, y: t.clientY, t: Date.now(), cancelled: fns.current.busy(), horizontal: false };
    };
    const move = (e: TouchEvent) => {
      if (!s) return;
      if (fns.current.busy()) s.cancelled = true;
      if (s.cancelled) return;
      const t = e.touches[0];
      const dx = Math.abs(t.clientX - s.x);
      const dy = Math.abs(t.clientY - s.y);
      if (!s.horizontal && dx > 10 && dx > dy * 1.5) s.horizontal = true;
      if (s.horizontal && e.cancelable) e.preventDefault();
    };
    const end = (e: TouchEvent) => {
      const g = s;
      s = null;
      if (!g || g.cancelled || fns.current.busy() || Date.now() - g.t > 500) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - g.x;
      const dy = t.clientY - g.y;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 2) return;
      const dir = dx < 0 ? "next" : "prev";
      lastSwipe = { dir, at: Date.now() };
      setSlide((p) => ({ dir, n: (p?.n ?? 0) + 1 }));
      if (dir === "next") fns.current.onNext();
      else fns.current.onPrev();
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", () => (s = null));
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
    };
  }, [el]);

  /** めくった直後だけ付けるクラス(key と一緒に使うと、めくるたびに動きが出る) */
  const slideClass = slide ? `swipe-in-${slide.dir}` : "";
  const slideKey = slide?.n ?? 0;
  return { ref, slideClass, slideKey };
}
