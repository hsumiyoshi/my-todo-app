"use client";

import { useCallback, useEffect, useState } from "react";
import { usePolling } from "./usePolling";
import { openTask } from "./taskActions";
import { actorInfo } from "./types";

interface UrgentAlert {
  id: number;
  taskId: string;
  taskSeq: number | null;
  taskTitle: string;
  actor: string;
  text: string;
  createdAt: string;
}

/** 帯に出す本文は1行目だけ(続きはタスクの履歴で読む) */
const firstLine = (text: string) => text.trim().split("\n").find((l) => l.trim()) ?? "";

const timeOf = (iso: string) =>
  new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * 急ぎの知らせ(#877)の赤い帯。どの画面でも一番上に出し、人間が「見た」を押すまで消さない。
 * 事業AI の取引の知らせが、通知のまとめと「見た」の判定で届かなかった。ベルは頻繁に付くので、もう見られていない。
 * 端末の通知を見逃しても、次にアプリを開いた時に目に入るようにする
 */
export default function AlertBand() {
  const [alerts, setAlerts] = useState<UrgentAlert[]>([]);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/urgent");
      if (!res.ok) return;
      const data = (await res.json()) as { alerts?: UrgentAlert[] };
      setAlerts(data.alerts ?? []);
    } catch {
      // 読めない時は、前の帯を出したままにする(圏外で消えると見逃す)
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  usePolling(load, 15000, { whileEditing: true });

  const seen = async (id: number) => {
    setBusy(id);
    try {
      const res = await fetch(`/api/urgent/${id}/seen`, { method: "POST" });
      if (res.ok || res.status === 404) setAlerts((list) => list.filter((a) => a.id !== id));
    } finally {
      setBusy(null);
    }
  };

  if (!alerts.length) return null;
  return (
    <section className="alert-band" role="alert" aria-label={`急ぎの知らせ ${alerts.length}件`}>
      {alerts.map((a) => (
        <div key={a.id} className="alert-band-item">
          <div className="alert-band-head">
            <span className="alert-band-mark" aria-hidden="true">🚨</span>
            <strong>急ぎ: {actorInfo(a.actor).label}</strong>
            <span className="alert-band-time">{timeOf(a.createdAt)}</span>
          </div>
          <p className="alert-band-text">{firstLine(a.text)}</p>
          <div className="alert-band-actions">
            <button type="button" className="alert-band-open" onClick={() => openTask(a.taskId)}>
              #{a.taskSeq} {a.taskTitle} を開く
            </button>
            <button type="button" className="alert-band-seen" disabled={busy === a.id} onClick={() => void seen(a.id)}>
              見た
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
