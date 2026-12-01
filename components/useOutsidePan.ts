"use client";

import { useEffect, type RefObject } from "react";
import { PHONE_MQ } from "./phone";
import { isModalOpen } from "./taskActions";

/**
 * スマホのタイムライン(日・週)で、時刻の枠の外から縦に払った指を、枠の送りに使う(#652 の続き)。
 * スマホの依存図(図を出している時)も、同じ作りなので使う(#660)。
 *
 * 日と週は、時刻の枠だけが動き、画面(ページ)は動かない(#370・#652)。
 * 画面が動かないと、枠の外から縦に払った指を、iPhone は画面全体を引き伸ばす動きに使う。
 * 引き伸ばしが戻るまでの間は、枠の中を払っても枠が動かない。続けて払うと、戻らないまま固まって見えた
 * (利用者:「領域外スワイプすると固まって上下スワイプできなくなる」)。
 * 枠の外から始めた縦の指の動きは、ブラウザに渡さず、枠を同じだけ送る。画面のどこを払っても、時刻が動く。
 *
 * PC の大きさの画面で指を使う端末(iPad)も、日と週では同じにする(`wide`。#992)。
 * #992 で、PC の大きさの画面でも日と週の画面(ページ)を動かさなくしたため、iPad でも同じ固まり方が起き得る。
 * 依存図は、PC の大きさでは今までどおり(画面が動く作りのまま)。
 *
 * 触らない指
 * - 枠が隠れている時・画面(ページ)そのものが動く時の指(ページの送りを、ブラウザに任せる)
 * - 枠の中から始めた指(ブラウザが、枠を送る)
 * - 縦に送れる別の箱の中から始めた指(その箱を、ブラウザが送る)
 * - 横に動いた指(前後の週へめくる・候補の帯を横に送る)
 * - 入力欄・つまみ・開いている小さな窓(と、その後ろの透明な受け)・モーダルの上の指
 */

/** 指の動きを縦か横か決めるまでの遊び(px)。これより小さい動きは、タップとして触らない */
export const PAN_SLOP = 4;
const SKIP =
  "input, textarea, select, [contenteditable], .drag-grip, .block-resize, .popover, .attention-pop, [role='dialog'], [role='menu'], [class*='backdrop'], [class*='sheet']";

/** 縦に送れる箱の中か(その箱が、指の動きを自分で受ける) */
function inVerticalScroller(target: Element): boolean {
  for (let n: Element | null = target; n && n !== document.documentElement; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight + 1) return true;
  }
  return false;
}

export function useOutsidePan(scrollRef: RefObject<HTMLElement | null>, opts: { wide?: boolean } = {}) {
  const wide = !!opts.wide;
  useEffect(() => {
    // carry は、まだ送っていない端数(送りの位置は整数に丸まるので、小さな動きを足し込んでから送る)
    let s: { x: number; y: number; lastY: number; carry: number; vertical: boolean | null } | null = null;
    const start = (e: TouchEvent) => {
      s = null;
      const el = scrollRef.current;
      const target = e.target instanceof Element ? e.target : null;
      if (!el || !target || e.touches.length !== 1) return;
      if ((!wide && !window.matchMedia(PHONE_MQ).matches) || isModalOpen()) return;
      // 枠が隠れている時と、画面(ページ)そのものが動く時は、触らない(ページの送りを、ブラウザに任せる)
      if (el.clientHeight === 0 || document.documentElement.scrollHeight > window.innerHeight + 1) return;
      if (el.contains(target) || target.closest(SKIP) || inVerticalScroller(target)) return;
      const t = e.touches[0];
      s = { x: t.clientX, y: t.clientY, lastY: t.clientY, carry: 0, vertical: null };
    };
    const move = (e: TouchEvent) => {
      const el = scrollRef.current;
      if (!s || !el) return;
      if (e.touches.length !== 1) {
        s = null;
        return;
      }
      const t = e.touches[0];
      if (s.vertical === null) {
        const dx = Math.abs(t.clientX - s.x);
        const dy = Math.abs(t.clientY - s.y);
        if (Math.max(dx, dy) < PAN_SLOP) return;
        s.vertical = dy > dx;
      }
      if (!s.vertical) return;
      // ブラウザに渡さない(画面全体の引き伸ばしを始めさせない)
      if (e.cancelable) e.preventDefault();
      // 予定を指で運んでいる間は、枠を送らない(運ぶ側が、枠の端で送る。components/placeMode.tsx)
      if (!document.querySelector(".drag-ghost")) {
        s.carry += s.lastY - t.clientY;
        const whole = Math.trunc(s.carry);
        if (whole !== 0) {
          el.scrollTop += whole;
          s.carry -= whole;
        }
      }
      s.lastY = t.clientY;
    };
    const end = () => {
      s = null;
    };
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchmove", move, { passive: false });
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", end);
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
    };
  }, [scrollRef, wide]);
}
