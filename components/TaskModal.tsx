"use client";

import { useEffect, useRef } from "react";
import TaskDetail from "./TaskDetail";
import { TOAST_CLEAR_EVENT } from "./taskActions";
import type { ApiTask } from "./types";

export default function TaskModal({
  id,
  initial,
  onClose,
}: {
  id: string;
  initial?: ApiTask;
  onClose: () => void;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // 開いた時点で前の画面のトーストを消す(モーダルの中身の上に残って読む邪魔になる)
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(TOAST_CLEAR_EVENT));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, []);

  // ソフトウェアキーボード対策: キーボードの高さ分だけ下に余白を足し、
  // フォーカスした入力欄をキーボードの上まで自動スクロールする
  // (iOSはキーボードが出てもレイアウトが縮まないため、対策なしだと入力欄が隠れる)
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const vv = window.visualViewport;

    const onViewportChange = () => {
      if (!vv) return;
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      overlay.style.paddingBottom = inset > 0 ? `${inset}px` : "";
      // 固定表示のコメント入力バーがキーボードの真上に座れるよう高さを配る
      overlay.style.setProperty("--kb-inset", `${inset}px`);
    };
    vv?.addEventListener("resize", onViewportChange);
    vv?.addEventListener("scroll", onViewportChange);

    const onFocusIn = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      if (!["TEXTAREA", "INPUT"].includes(el.tagName)) return;
      // キーボードのアニメーション完了後にインセットを再計測する
      // (iOSはresizeイベントの発火タイミングが揺れるため保険をかける)
      setTimeout(onViewportChange, 350);
      // コメント欄は入力中キーボード上に固定表示されるのでスクロール不要
      if (el.closest(".comment-box")) return;
      // キーボードのアニメーション完了を待ってから見える位置へ
      setTimeout(() => {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
      }, 300);
    };
    overlay.addEventListener("focusin", onFocusIn);

    return () => {
      vv?.removeEventListener("resize", onViewportChange);
      vv?.removeEventListener("scroll", onViewportChange);
      overlay.removeEventListener("focusin", onFocusIn);
    };
  }, []);

  // 下スワイプで閉じる(スクロールが最上部のときだけドラッグを開始)
  useEffect(() => {
    const panel = panelRef.current;
    const overlay = overlayRef.current;
    if (!panel || !overlay) return;

    let startY = 0;
    let startX = 0;
    let dragging = false;
    // 指が縦に一定以上動いてから初めてパネルを動かす。それまでは何も止めない
    let following = false;
    let atTop = false;
    let atBottom = false;
    /** スワイプで閉じる操作を始めない場所(文字の長押し・選択・ペーストを優先する) */
    const EDITABLE = "input, textarea, select, [contenteditable='true'], .comment-box";
    const START_SLOP = 10;

    const onTouchStart = (e: TouchEvent) => {
      dragging = false;
      following = false;
      // 入力欄の上では始めない。指のわずかなぶれで preventDefault すると、
      // iOS の長押し(カーソル移動・選択・ペーストのメニュー)が効かなくなる
      if ((e.target as HTMLElement).closest?.(EDITABLE)) return;
      // 文字を選択中も始めない(選択範囲のつまみを動かす操作と取り合わない)
      if (window.getSelection()?.toString()) return;
      atTop = overlay.scrollTop <= 2;
      atBottom = overlay.scrollTop + overlay.clientHeight >= overlay.scrollHeight - 2;
      if (!atTop && !atBottom) return;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      dragging = true;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!dragging) return;
      const dy = e.touches[0].clientY - startY;
      const dx = e.touches[0].clientX - startX;
      if (!following) {
        // 縦に十分動き、横より縦が大きい時だけスワイプとみなす(長押し中のぶれは無視)
        if (Math.abs(dy) < START_SLOP || Math.abs(dy) < Math.abs(dx)) return;
        if (!((dy > 0 && atTop) || (dy < 0 && atBottom))) {
          dragging = false;
          return;
        }
        following = true;
        panel.style.transition = "none";
      }
      // 最上部からの下スワイプ / 最下部からの上スワイプで追従
      if ((dy > 0 && atTop) || (dy < 0 && atBottom)) {
        e.preventDefault();
        panel.style.transform = `translateY(${dy * 0.9}px)`;
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!dragging) return;
      dragging = false;
      if (!following) return;
      following = false;
      const dy = e.changedTouches[0].clientY - startY;
      panel.style.transition = "transform 0.2s ease";
      if (dy > 110 && atTop) {
        panel.style.transform = "translateY(100%)";
        setTimeout(() => onCloseRef.current(), 160);
      } else if (dy < -110 && atBottom) {
        panel.style.transform = "translateY(-100%)";
        setTimeout(() => onCloseRef.current(), 160);
      } else {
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
  }, []);

  return (
    <div
      className="modal-overlay"
      ref={overlayRef}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="modal-panel" ref={panelRef}>
        <div className="modal-grip" />
        <button className="modal-close" aria-label="閉じる" onClick={onClose}>
          ×
        </button>
        <TaskDetail id={id} initial={initial} onClose={onClose} />
      </div>
    </div>
  );
}
