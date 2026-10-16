"use client";

import { useEffect, useState } from "react";

const b64ToUint8 = (b64: string) => {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

/** 「なぜ」と返りの通知を受け取る。iPhone はホーム画面に追加したアプリでだけ使える */
export default function PushToggle() {
  const [state, setState] = useState<"unknown" | "unsupported" | "off" | "on" | "nokey">("unknown");
  const [key, setKey] = useState<string | null>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      setState("unsupported");
      return;
    }
    void navigator.serviceWorker.register("/sw.js").then(async (reg) => {
      const res = await fetch("/api/push").then((r) => r.json()).catch(() => ({ publicKey: null }));
      if (!res.publicKey) return setState("nokey");
      setKey(res.publicKey);
      const sub = await reg.pushManager.getSubscription();
      setState(sub ? "on" : "off");
    });
  }, []);

  const enable = async () => {
    if (!key) return;
    const perm = await Notification.requestPermission();
    if (perm !== "granted") return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(key) });
    await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
    setState("on");
  };

  if (state === "unknown" || state === "on" || state === "nokey") return null;
  if (state === "unsupported") return <p className="hint">通知を受け取るには、ホーム画面に追加して開いてください。</p>;
  return (
    <button type="button" className="btn push-btn" onClick={() => void enable()}>
      「なぜ」と返りを通知で受け取る
    </button>
  );
}
