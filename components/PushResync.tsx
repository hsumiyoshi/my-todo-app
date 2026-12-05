"use client";

import { useEffect } from "react";

/** 送り直した時刻を端末に覚える鍵と、間隔(6時間に1回) */
const KEY = "push-resync-at";
const EVERY_MS = 6 * 60 * 60 * 1000;

/**
 * この端末の通知の届け先を、サーバーへ送り直す(#1122)。画面には何も出さない。
 * 届け先が無効だと言われると、サーバーは届け先を外す。端末の側は「通知: オン」のままなので、
 * 人間は気付かないまま通知が届かなくなっていた。端末が届け先を持っていれば、開いた時に送り直して戻す。
 * 通知を許していない端末・届け先を持たない端末では、何もしない
 */
export default function PushResync() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      const last = Number(localStorage.getItem(KEY) ?? 0);
      if (Date.now() - last < EVERY_MS) return;
    } catch {
      // 覚えられない端末でも、送り直しはする
    }
    let alive = true;
    (async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (!alive || !sub) return;
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sub.toJSON()),
      });
      if (res.ok) {
        try {
          localStorage.setItem(KEY, String(Date.now()));
        } catch {
          // 次に開いた時に、また送り直す
        }
      }
    })().catch(() => {
      // 送り直せなくても、次に開いた時にまたする
    });
    return () => {
      alive = false;
    };
  }, []);
  return null;
}
