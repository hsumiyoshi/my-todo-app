"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import type { EmbedProps } from "./bellTypes";
import type { ApiTask } from "./types";

function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function fmtDate(date: string): string {
  return date.slice(5).replace("-", "/");
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

type PushState =
  | "unsupported" // ブラウザ非対応(iOSでホーム画面追加前を含む)
  | "unavailable" // サーバーにVAPID鍵が未設定
  | "denied"
  | "off"
  | "on"
  | "busy";

/** ⏰リマインダー: 締切接近・浮上待ちタスクの一覧と、プッシュ通知のオン/オフ */
export default function ReminderBell({ embedded = false, visible = false, onClose, onRequestOpen, onCount }: EmbedProps = {}) {
  const [dueSoon, setDueSoon] = useState<ApiTask[]>([]);
  const [upcoming, setUpcoming] = useState<ApiTask[]>([]);
  const [openState, setOpenState] = useState(false);
  const open = embedded ? visible : openState;
  const setOpen = (v: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof v === "function" ? v(open) : v;
    if (!embedded) setOpenState(next);
    else if (next) onRequestOpen?.();
    else onClose?.();
  };
  const [viewing, setViewing] = useState<ApiTask | null>(null);
  const [pushState, setPushState] = useState<PushState>("unsupported");
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/reminders");
      if (res.ok) {
        const data = await res.json();
        setDueSoon(data.dueSoon ?? []);
        setUpcoming(data.upcoming ?? []);
      }
    } catch {
      // リマインダーはベストエフォート
    }
  }, []);

  useEffect(() => {
    load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);

  usePolling(load);

  // Service Worker登録と購読状態の把握
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      setPushState("unsupported");
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const reg = await navigator.serviceWorker.register("/sw.js");
        const keyRes = await fetch("/api/push/key");
        const key = keyRes.ok ? (await keyRes.json()).key : null;
        if (cancelled) return;
        if (!key) {
          setPushState("unavailable");
          return;
        }
        if (Notification.permission === "denied") {
          setPushState("denied");
          return;
        }
        const sub = await reg.pushManager.getSubscription();
        if (!cancelled) setPushState(sub ? "on" : "off");
      } catch {
        if (!cancelled) setPushState("unsupported");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // 埋め込み時は親(AttentionBell)が外側クリックとEscapeを受け持つ
    if (!open || embedded) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const togglePush = async () => {
    if (pushState !== "on" && pushState !== "off") return;
    const turnOn = pushState === "off";
    setPushState("busy");
    try {
      const reg = await navigator.serviceWorker.ready;
      if (turnOn) {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          setPushState(permission === "denied" ? "denied" : "off");
          return;
        }
        const keyRes = await fetch("/api/push/key");
        const key = (await keyRes.json()).key as string;
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(key) as BufferSource,
        });
        await fetch("/api/push/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(sub.toJSON()),
        });
        setPushState("on");
      } else {
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await fetch("/api/push/subscribe", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ endpoint: sub.endpoint }),
          });
          await sub.unsubscribe();
        }
        setPushState("off");
      }
    } catch {
      setPushState(turnOn ? "off" : "on");
    }
  };

  const today = todayLocal();
  // バッジは「今日まで」(締切が今日以前)だけを数える。3日以内の全件だと常時点灯して意味を失う
  const badge = dueSoon.filter((t) => t.dueDate !== null && t.dueDate <= today).length;
  const isIphoneBrowser =
    typeof navigator !== "undefined" &&
    /iPhone|iPad/.test(navigator.userAgent) &&
    typeof window !== "undefined" &&
    !window.matchMedia("(display-mode: standalone)").matches;

  const renderRow = (task: ApiTask, date: string | null, overdue: boolean) => (
    <button
      key={task.id}
      className="bell-item"
      onClick={() => {
        setViewing(task);
        setOpen(false);
      }}
    >
      <span className="bell-body">
        <span className="bell-line1">
          <span className="task-id">#{task.seq}</span> {task.title}
        </span>
        {date && (
          <span className={`bell-time ${overdue ? "overdue" : ""}`}>
            {overdue ? `締切超過 ${fmtDate(date)}` : fmtDate(date)}
          </span>
        )}
      </span>
    </button>
  );


  useEffect(() => {
    onCount?.(badge);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [badge]);
  return (
    <div className="bell-wrap" ref={ref}>
      {!embedded && (
      <button
          className="bell-btn"
          title="リマインダー(締切接近・浮上待ち)"
          onClick={() => setOpen((v) => !v)}
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="8" cy="8.5" r="5.5" />
            <path d="M8 5.5V8.5l2 1.5" />
            <path d="M2.5 3.5 4 2M13.5 3.5 12 2" />
          </svg>
          {badge > 0 && <span className="bell-badge reminder">{badge > 99 ? "99+" : badge}</span>}
        </button>
      )}
      {open && (
        <div className={`bell-panel ${embedded ? "embedded" : ""}`}>
          <div className="bell-panel-head">
            <span>リマインダー</span>
          </div>
          <div className="bell-list">
            {dueSoon.length === 0 && upcoming.length === 0 && (
              <div className="empty">締切接近・浮上待ちのタスクはありません</div>
            )}
            {dueSoon.length > 0 && (
              <div className="bell-section">締切接近(3日以内)</div>
            )}
            {dueSoon.map((task) =>
              renderRow(task, task.dueDate, task.dueDate !== null && task.dueDate < today)
            )}
            {upcoming.length > 0 && <div className="bell-section">浮上待ち(Backlogで予定日・締切待ち)</div>}
            {upcoming.map((task) => renderRow(task, task.scheduledDate ?? task.dueDate, false))}
          </div>
          <div className="bell-panel-foot">
            {pushState === "on" || pushState === "off" || pushState === "busy" ? (
              <button className="ghost-btn" onClick={togglePush} disabled={pushState === "busy"}>
                {pushState === "busy"
                  ? "設定中…"
                  : pushState === "on"
                    ? "プッシュ通知を無効にする"
                    : "プッシュ通知を有効にする"}
              </button>
            ) : pushState === "denied" ? (
              <span className="push-hint">通知がブラウザ設定でブロックされています</span>
            ) : pushState === "unavailable" ? (
              <span className="push-hint">サーバーの通知設定が未構成です</span>
            ) : isIphoneBrowser ? (
              <span className="push-hint">
                iPhoneは 共有 → ホーム画面に追加 したアプリから通知を有効にできます
              </span>
            ) : (
              <span className="push-hint">このブラウザはプッシュ通知に未対応です</span>
            )}
          </div>
        </div>
      )}
      {viewing && <TaskModal id={viewing.id} initial={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
