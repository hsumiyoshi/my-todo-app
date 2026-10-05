"use client";

import { useEffect, useState } from "react";
import { flushQueue, QUEUE_EVENT, readQueue } from "./taskActions";

/**
 * オフライン中・送信待ちがある時だけ上部に出す帯。
 * 送信待ちは、つながった時・画面に戻った時・15秒ごとに送り直す
 */
/** これより長く残った送信待ちだけを「送信待ち」として見せる */
const STUCK_MS = 3000;

export default function OfflineBanner() {
  const [online, setOnline] = useState(true);
  const [pending, setPending] = useState(0);

  useEffect(() => {
    // 積んだばかりで送っている最中の物は数えない(回線が生きていても毎回帯が出て、圏外かと迷った)
    const update = () => {
      setOnline(navigator.onLine);
      // 圏外の時は全部数える(送れないことがはっきりしている)
      setPending(readQueue().filter((q) => !navigator.onLine || Date.now() - Date.parse(q.at) > STUCK_MS).length);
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
    // 積んだ物が残り続けた時に帯を出すため、少し後に数え直す
    const recount = setInterval(update, STUCK_MS);
    return () => {
      window.removeEventListener("online", retry);
      window.removeEventListener("offline", update);
      window.removeEventListener(QUEUE_EVENT, update);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
      clearInterval(recount);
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
