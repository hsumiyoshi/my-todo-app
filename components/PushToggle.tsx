"use client";

import { useEffect, useState } from "react";

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

type PushState =
  | "checking" // 初回描画(サーバーとクライアントで同じ表示にする。ハイドレーション不一致を防ぐ)
  | "unsupported" // ブラウザ非対応(iOSでホーム画面追加前を含む)
  | "unavailable" // サーバーにVAPID鍵が未設定
  | "denied"
  | "off"
  | "on"
  | "busy";

/**
 * プッシュ通知のオン/オフ。以前は締切ベルの下部にあった。
 * ベルを「質問・履歴」に絞ったので、サイドバー(デスクトップ)とメニューシート(モバイル)に置く
 */
export default function PushToggle({ className = "ghost-btn" }: { className?: string }) {
  const [pushState, setPushState] = useState<PushState>("checking");
  // 届け先をサーバーが断った時の理由(#1122。前は断られても「通知: オン」と出していた)
  const [error, setError] = useState<string | null>(null);
  const [isIphoneBrowser, setIsIphoneBrowser] = useState(false);

  useEffect(() => {
    // UA と表示モードはブラウザでしか分からないので、描画後に判定する
    setIsIphoneBrowser(
      /iPhone|iPad/.test(navigator.userAgent) &&
        !window.matchMedia("(display-mode: standalone)").matches
    );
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
        const res = await fetch("/api/push/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(sub.toJSON()),
        });
        if (!res.ok) {
          // サーバーが届け先を断った。端末の側も外して、オフに戻す(オンと出したまま届かない事が無いように)
          setError((await res.json().catch(() => null))?.error ?? "届け先を登録できませんでした");
          await sub.unsubscribe().catch(() => {});
          setPushState("off");
          return;
        }
        setError(null);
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

  // 判定中は場所だけ確保して文言を出さない(「未対応」が一瞬出てから切り替わるちらつきを防ぐ)
  if (pushState === "checking") return <span className="push-hint" aria-hidden />;
  if (pushState === "on" || pushState === "off" || pushState === "busy") {
    return (
      <>
        <button className={className} onClick={togglePush} disabled={pushState === "busy"}>
          {pushState === "busy" ? "設定中…" : pushState === "on" ? "🔔 通知: オン" : "🔕 通知: オフ"}
        </button>
        {error && <span className="push-hint push-error">{error}</span>}
      </>
    );
  }
  return (
    <span className="push-hint">
      {pushState === "denied"
        ? "通知はブラウザ設定でブロック中"
        : pushState === "unavailable"
          ? "通知はサーバー未設定"
          : isIphoneBrowser
            ? "通知はホーム画面に追加したアプリから有効化"
            : "このブラウザは通知に未対応"}
    </span>
  );
}
