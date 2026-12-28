"use client";

import React, { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import MindMap from "./MindMap";
import { isTopLayer, modalLayer, OPEN_MAP_EVENT, openMap, popLayer, pushLayer, TOAST_CLEAR_EVENT } from "./taskActions";
import { useGoals } from "./useGoals";
import { useSwipeToClose } from "./useSwipeToClose";

/**
 * 今いる画面の上に重ねる窓の枠(頭の地図 #1757・計画の日程 #1776)。
 * タスクを開いてもこの窓の上に重なり、閉じると窓の、見ていた所に戻る。スマホは、下から出るシートになる
 */
export function OverWindow({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const overlay = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const x = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(TOAST_CLEAR_EVENT));
    const from = document.activeElement as HTMLElement | null;
    x.current?.focus({ preventScroll: true });
    modalLayer.open();
    const layer = pushLayer();
    const onKey = (e: KeyboardEvent) => {
      // 秘書の窓(並べて開ける。#1564)の中の Escape は、秘書の窓だけを閉じる
      if ((e.target as Element | null)?.closest?.(".ai-chat")) return;
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229 && isTopLayer(layer)) close.current();
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      modalLayer.close();
      popLayer(layer);
      if (modalLayer.count() === 0) document.body.style.overflow = "";
      from?.focus?.({ preventScroll: true });
    };
  }, []);
  useSwipeToClose({ panel, scroller: overlay, onSlidAway: () => close.current() });
  return (
    <div className="modal-overlay map-overlay" ref={overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-panel map-window" ref={panel} role="dialog" aria-modal="true" aria-label={label}>
        <div className="modal-tools">
          <h2 className="modal-name map-window-name">{label}</h2>
          <button type="button" className="modal-close" ref={x} aria-label="閉じる" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-grip" />
        {children}
      </div>
    </div>
  );
}

/**
 * 頭の地図の窓(#1757 への追加の頼み)。前は別のページへ移ったので、見ていた所へ戻る手間があった。
 * ホームの中で折り畳む形は採らなかった。全部のテーマの計画が並ぶので長く、開くと「今日やる」が下へ押し出される
 */
function MapWindow({ onClose }: { onClose: () => void }) {
  const goals = useGoals();
  return (
    <OverWindow label="頭の地図" onClose={onClose}>
      <MindMap goals={goals} />
    </OverWindow>
  );
}

/** openMap() を受けて窓を開く。窓の中のリンクで別のページへ移ったら閉じる */
export default function MapWindowHost() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(OPEN_MAP_EVENT, on);
    return () => window.removeEventListener(OPEN_MAP_EVENT, on);
  }, []);
  useEffect(() => setOpen(false), [pathname]);
  return open ? <MapWindow onClose={() => setOpen(false)} /> : null;
}

/** 頭の地図を開くリンク。押すと窓で開く。別のタブで開く押し方と、もう地図のページにいる時は、ふつうのリンクのまま */
export function MapLink({ onClick, ...rest }: Omit<ComponentProps<typeof Link>, "href">) {
  const pathname = usePathname();
  return (
    <Link
      {...rest}
      href="/themes"
      onClick={(e) => {
        onClick?.(e);
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0 || pathname === "/themes") return;
        e.preventDefault();
        openMap();
      }}
    />
  );
}
