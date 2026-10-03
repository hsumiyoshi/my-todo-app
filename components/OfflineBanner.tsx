"use client";

import { useEffect, useState } from "react";
import { flushQueue, QUEUE_EVENT, readQueue } from "./taskActions";

/**
 * オフライン中・送信待ちがある時だけ上部に出す帯。
 * 送信待ちは、つながった時・画面に戻った時・15秒ごとに送り直す
 */
export default function OfflineBanner() {
  const [online, setOnline] = useState(true);
  const [pending, setPending] = useState(0);

  useEffect(() => {
    const update = () => {
      setOnline(navigator.onLine);
      setPending(readQueue().length);
    };
    const retry = () => {
      update();
      void flushQueue();
    };
    update();
    void flushQueue();
    // オフラインでもアプリを開けるよう、プッシュ未設定でもService Workerは登録する
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    window.addEventListener("online", retry);
    window.addEventListener("offline", update);
    window.addEventListener(QUEUE_EVENT, update);
    const onVisible = () => {
      if (!document.hidden) retry();
    };
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => {
      if (readQueue().length > 0) void flushQueue();
    }, 15000);
    return () => {
      window.removeEventListener("online", retry);
      window.removeEventListener("offline", update);
      window.removeEventListener(QUEUE_EVENT, update);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, []);

  if (online && pending === 0) return null;
  return (
    <div className="offline-banner" role="status">
      {!online && <span>オフライン: 最後に読み込んだ内容を表示中</span>}
      {pending > 0 && (
        <>
          <span>送信待ち {pending}件</span>
          <button className="ghost-btn" onClick={() => void flushQueue()}>
            今すぐ送る
          </button>
        </>
      )}
    </div>
  );
}
