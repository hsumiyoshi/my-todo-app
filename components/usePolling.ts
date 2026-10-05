"use client";

import { useEffect, useRef } from "react";

/**
 * 15秒ポーリングで他クライアント(AI含む)の変更を取り込む。
 * タブが非表示のとき・入力編集中・ドラッグ中は再取得しない(編集を壊さない)。
 */
export function usePolling(callback: () => void, intervalMs = 15000) {
  const cbRef = useRef(callback);
  cbRef.current = callback;

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.hidden) return;
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      cbRef.current();
    }, intervalMs);
    // アプリに戻った瞬間(朝一・通知から復帰)は待たずに取り直す
    const onVisible = () => {
      if (!document.hidden) cbRef.current();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [intervalMs]);
}
