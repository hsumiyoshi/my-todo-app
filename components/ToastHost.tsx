"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TOAST_EVENT, type ToastSpec } from "./taskActions";

interface Shown {
  key: string;
  spec: ToastSpec;
}

const MAX_TOASTS = 3;

/**
 * 画面下の共通トースト(完了の取り消し・追加・送信失敗・送信待ち)。
 * 最大3枚まで積む。同じ id のトーストは置き換える(連続完了は1枚にまとめて全件取り消せる)
 */
export default function ToastHost() {
  const [toasts, setToasts] = useState<Shown[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const dismiss = (key: string) => {
    const t = timers.current.get(key);
    if (t) clearTimeout(t);
    timers.current.delete(key);
    setToasts((list) => list.filter((x) => x.key !== key));
  };

  useEffect(() => {
    let seq = 0;
    const onToast = (e: Event) => {
      const spec = (e as CustomEvent<ToastSpec>).detail;
      const key = spec.id ?? `t${++seq}`;
      setToasts((list) => {
        const rest = list.filter((x) => x.key !== key);
        return [...rest, { key, spec }].slice(-MAX_TOASTS);
      });
      const old = timers.current.get(key);
      if (old) clearTimeout(old);
      // 取り消し付きとエラーは少し長めに出す
      const ms = spec.action || spec.tone === "error" ? 6000 : 4000;
      timers.current.set(key, setTimeout(() => dismiss(key), ms));
    };
    window.addEventListener(TOAST_EVENT, onToast);
    const all = timers.current;
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      for (const t of all.values()) clearTimeout(t);
    };
  }, []);

  // 画面下に固定した判断バー(Inbox整理・週次レビュー)があれば、その上に出す。
  // バーの上にトーストが重なると、次の判断ボタンが押せなくなる
  const [lift, setLift] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (toasts.length === 0) return;
    const bar = document.querySelector<HTMLElement>(".process-actions, .weekly-card .weekly-actions");
    if (!bar || getComputedStyle(bar).position !== "fixed") {
      setLift(null);
      return;
    }
    setLift(window.innerHeight - bar.getBoundingClientRect().top + 8);
  }, [toasts]);

  if (toasts.length === 0) return null;
  return (
    <div className="app-toasts" style={lift !== null ? { bottom: lift } : undefined}>
      {toasts.map(({ key, spec }) => (
        <div
          key={key}
          className={`app-toast ${spec.tone === "error" ? "error" : ""}`}
          role={spec.tone === "error" ? "alert" : "status"}
        >
          <span>{spec.text}</span>
          {spec.action && (
            <button
              className="ghost-btn"
              onClick={() => {
                spec.action!.run();
                dismiss(key);
              }}
            >
              {spec.action.label}
            </button>
          )}
          <button className="toast-close" aria-label="閉じる" onClick={() => dismiss(key)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
