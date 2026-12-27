"use client";

import { useEffect, useRef, type RefObject } from "react";

/** スワイプで閉じる操作を始めない場所(文字の長押し・選択・ペーストを優先する) */
const EDITABLE = "input, textarea, select, [contenteditable='true'], .comment-box";
const START_SLOP = 8;
// 閉じる距離は短めにする(70px でも「閉じる幅が長い」と言われた。#201)
const CLOSE_DISTANCE = 50;
const FLICK_DISTANCE = 20;
const FLICK_VELOCITY = 0.35;

/**
 * 指で下へ払って閉じる。タスクの窓と、その上に重ねる報告・質問の面(#1758)で同じ動きにする。
 * panel は指に付いて動く物、scroller は中身を送る物(いちばん上まで送ってある時だけ始める)
 */
export function useSwipeToClose(
  opts: {
    panel: RefObject<HTMLElement | null>;
    scroller: RefObject<HTMLElement | null>;
    /** 払った時に、そのまま閉じてよいか。だめな時は元の所へ戻し、onRefused を呼ぶ */
    canSlideAway?: () => boolean;
    /** 下まで送り終えた後に呼ぶ */
    onSlidAway: () => void;
    onRefused?: () => void;
  },
  /** panel と scroller を後から作る時に、作り終えた印を渡す(その時に付け直す) */
  ready?: unknown
) {
  const { panel: panelRef, scroller: scrollerRef } = opts;
  const calls = useRef(opts);
  calls.current = opts;
  useEffect(() => {
    const panel = panelRef.current;
    const scroller = scrollerRef.current;
    if (!panel || !scroller) return;

    let startY = 0;
    let startX = 0;
    // 素早く弾いた時も閉じるよう、指の速さを見る(距離だけだと強く弾かないと閉じなかった)
    let lastY = 0;
    let lastT = 0;
    let startT = 0;
    let velocity = 0;
    let dragging = false;
    // 指が縦に一定以上動いてから初めてパネルを動かす。それまでは何も止めない
    let following = false;
    let atTop = false;

    const onTouchStart = (e: TouchEvent) => {
      dragging = false;
      following = false;
      // 書いている最中の入力欄の上では始めない。指のわずかなぶれで preventDefault すると、
      // iOS の長押し(カーソル移動・選択・ペーストのメニュー)が効かなくなる。
      // 書いていない欄の上からは始めてよい(詳細の上半分は題名・説明・日付の欄で、そこから払っても閉じなかった。#201)。
      // 縦に START_SLOP 動くまでは何も止めないので、止まったままの長押しとは取り合わない
      const editable = (e.target as HTMLElement).closest?.(EDITABLE);
      if (editable && (editable === document.activeElement || editable.contains(document.activeElement))) return;
      // 文字を選択中も始めない(選択範囲のつまみを動かす操作と取り合わない)
      if (window.getSelection()?.toString()) return;
      // 送れる欄(下に留めた返事)を途中まで送ってある時は、その欄を戻す指の動きを取らない
      const inner = (e.target as HTMLElement).closest?.(".reply-dock-body");
      if (inner && inner.scrollTop > 2) return;
      // 閉じるのは最上部からの下スワイプだけ。最下部の上スワイプは iOS の慣性スクロールの
      // 行き止まりで払う動作と区別できず、読んでいる途中で閉じてしまう
      atTop = scroller.scrollTop <= 2;
      if (!atTop) return;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      lastY = startY;
      lastT = e.timeStamp;
      startT = e.timeStamp;
      velocity = 0;
      dragging = true;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!dragging) return;
      const dy = e.touches[0].clientY - startY;
      const dx = e.touches[0].clientX - startX;
      if (!following) {
        // 縦に十分動き、横より縦が大きい時だけスワイプとみなす(長押し中のぶれは無視)
        if (Math.abs(dy) < START_SLOP || Math.abs(dy) < Math.abs(dx)) return;
        if (!(dy > 0 && atTop)) {
          dragging = false;
          return;
        }
        following = true;
        panel.style.transition = "none";
      }
      // 最上部からの下スワイプで追従(指と同じだけ動かし、軽く感じるようにする)
      if (dy > 0 && atTop) {
        e.preventDefault();
        panel.style.transform = `translateY(${dy}px)`;
      }
      const y = e.touches[0].clientY;
      const dt = e.timeStamp - lastT;
      if (dt > 0) velocity = (y - lastY) / dt;
      lastY = y;
      lastT = e.timeStamp;
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!dragging) return;
      dragging = false;
      if (!following) return;
      following = false;
      const dy = e.changedTouches[0].clientY - startY;
      panel.style.transition = "transform 0.2s ease";
      // 閉じる条件: 50px 以上引いた、または 20px 以上を素早く弾いた(0.35px/ms 以上)。
      // 速さは最後の動きと、払い全体の平均の速い方で見る(最後の1回の動きだけだと、指を離す直前に緩むと閉じなかった)
      // (110px → 70px → 50px と短くしてきた。続けて次のタスクへ移る時に重かった)
      const avg = e.timeStamp > startT ? dy / (e.timeStamp - startT) : 0;
      const speed = Math.max(velocity, avg);
      const enough = atTop && (dy > CLOSE_DISTANCE || (dy > FLICK_DISTANCE && speed > FLICK_VELOCITY));
      if (enough && (calls.current.canSlideAway?.() ?? true)) {
        panel.style.transform = "translateY(100%)";
        setTimeout(() => calls.current.onSlidAway(), 120);
      } else {
        // 払って下へ送った窓の上には、聞く物を出せない。戻してから聞く
        if (enough) calls.current.onRefused?.();
        panel.style.transform = "translateY(0)";
        // アニメーション完了後にtransformを完全に外す。残しておくと(単位行列でも)
        // パネルがfixed要素のcontaining blockになり、iOSでキーボード上の
        // コメント入力バーの位置が狂う
        setTimeout(() => {
          panel.style.transform = "";
          panel.style.transition = "";
        }, 220);
      }
    };

    panel.addEventListener("touchstart", onTouchStart, { passive: true });
    panel.addEventListener("touchmove", onTouchMove, { passive: false });
    panel.addEventListener("touchend", onTouchEnd);
    panel.addEventListener("touchcancel", onTouchEnd);
    return () => {
      panel.removeEventListener("touchstart", onTouchStart);
      panel.removeEventListener("touchmove", onTouchMove);
      panel.removeEventListener("touchend", onTouchEnd);
      panel.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [panelRef, scrollerRef, ready]);
}
