"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TOAST_CLEAR_EVENT, TOAST_DISMISS_EVENT, TOAST_EVENT, UNDO_TOAST_MS, type ToastSpec } from "./taskActions";

interface Shown {
  key: string;
  spec: ToastSpec;
}

const MAX_TOASTS = 3;

/** 画面下に固定され、トーストと重なりうる物 */
const BOTTOM_FIXED = ".process-actions, .weekly-card .weekly-actions, .attention-pop.open, .popover.status-sheet";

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
      const ms = spec.action || spec.tone === "error" ? UNDO_TOAST_MS : 4000;
      // 進行中の知らせは結果で置き換わるまで残す(念のため30秒で消す)
      timers.current.set(key, setTimeout(() => dismiss(key), spec.sticky ? 30_000 : ms));
    };
    // モーダルを開いたら消す(取り消しは一覧に戻ってからでは遅いが、詳細を読む邪魔をしない方を取る)
    const onClear = () => {
      for (const t of timers.current.values()) clearTimeout(t);
      timers.current.clear();
      setToasts([]);
    };
    const onDismiss = (e: Event) => {
      const key = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (key) dismiss(key);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    window.addEventListener(TOAST_CLEAR_EVENT, onClear);
    window.addEventListener(TOAST_DISMISS_EVENT, onDismiss);
    const all = timers.current;
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      window.removeEventListener(TOAST_CLEAR_EVENT, onClear);
      window.removeEventListener(TOAST_DISMISS_EVENT, onDismiss);
      for (const t of all.values()) clearTimeout(t);
    };
  }, []);

  // 画面下に固定した物(判断バー・質問の箱・長押しシート)があれば、その上に出す。
  // 重なると、次の判断ボタンや回答の選択肢を押すつもりで「取り消す」を押してしまう
  const [lift, setLift] = useState<{ bottom: number; above: boolean } | null>(null);
  useLayoutEffect(() => {
    if (toasts.length === 0) return;
    const measure = () => {
      let top = Infinity;
      let above = false;
      for (const el of document.querySelectorAll<HTMLElement>(BOTTOM_FIXED)) {
        const r = el.getBoundingClientRect();
        if (r.height === 0 || getComputedStyle(el).position !== "fixed") continue;
        if (r.top < top) {
          top = r.top;
          // 判断バーより手前の重なり(質問の箱・シート)はトーストも手前に出す
          above = !el.matches(".process-actions, .weekly-actions");
        }
      }
      // 箱が背の高い時は画面上部へ飛ばさず、ヘッダの下で止める
      const next = top === Infinity ? null : { bottom: Math.min(window.innerHeight - top + 8, window.innerHeight - 120), above };
      setLift((prev) =>
        prev?.bottom === next?.bottom && prev?.above === next?.above ? prev : next
      );
    };
    measure();
    // 表示中にバーが消える・縮む・箱が開くことがあるので測り直す
    const timer = setInterval(measure, 300);
    return () => clearInterval(timer);
  }, [toasts]);

  if (toasts.length === 0) return null;
  const render = ({ key, spec }: Shown) => (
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
            // 先に消してから実行する(実行中に出し直した同じ id のトーストを消さないように)
            dismiss(key);
            spec.action!.run();
          }}
        >
          {spec.action.label}
        </button>
      )}
      {spec.action2 && (
        <button
          className="ghost-btn"
          onClick={() => {
            dismiss(key);
            spec.action2!.run();
          }}
        >
          {spec.action2.label}
        </button>
      )}
      <button className="toast-close" aria-label="閉じる" onClick={() => dismiss(key)}>
        ×
      </button>
    </div>
  );
  // 失敗は画面上部に出す。下に積むと判断バーや質問の箱と競り合い、見落とす
  const errors = toasts.filter((t) => t.spec.tone === "error" && !t.spec.action);
  const rest = toasts.filter((t) => !errors.includes(t));
  return (
    <>
      {errors.length > 0 && <div className="app-toasts top">{errors.map(render)}</div>}
      {rest.length > 0 && (
        <div
          className="app-toasts"
          style={lift ? { bottom: lift.bottom, ...(lift.above ? { zIndex: 120 } : {}) } : undefined}
        >
          {rest.map(render)}
        </div>
      )}
    </>
  );
}
