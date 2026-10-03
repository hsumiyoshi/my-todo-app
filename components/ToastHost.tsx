"use client";

import { useEffect, useRef, useState } from "react";
import { TOAST_EVENT, type ToastSpec } from "./taskActions";

/** 画面下の共通トースト(完了の取り消し・送信失敗・送信待ちの通知) */
export default function ToastHost() {
  const [toast, setToast] = useState<ToastSpec | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onToast = (e: Event) => {
      const next = (e as CustomEvent<ToastSpec>).detail;
      setToast(next);
      if (timer.current) clearTimeout(timer.current);
      // 取り消し付きとエラーは少し長めに出す
      timer.current = setTimeout(() => setToast(null), next.action || next.tone === "error" ? 6000 : 4000);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  if (!toast) return null;
  return (
    <div className={`app-toast ${toast.tone === "error" ? "error" : ""}`} role={toast.tone === "error" ? "alert" : "status"}>
      <span>{toast.text}</span>
      {toast.action && (
        <button
          className="ghost-btn"
          onClick={() => {
            toast.action!.run();
            setToast(null);
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button className="qa-toast-close" aria-label="閉じる" onClick={() => setToast(null)}>
        ×
      </button>
    </div>
  );
}
