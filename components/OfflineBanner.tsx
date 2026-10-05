"use client";

import { useEffect, useState } from "react";
import { flushQueue, isFlushing, isOtherTabSending, QUEUE_EVENT, readQueue } from "./taskActions";

/**
 * オフライン中・送信待ちがある時だけ上部に出す帯。
 * 送信待ちは、つながった時・画面に戻った時・15秒ごとに送り直す
 */
/** これより長く残った送信待ちだけを「送信待ち」として見せる */
const STUCK_MS = 3000;
/** 送っている最中の物は、応答の打ち切り(8秒)を過ぎるまで数えない */
const SENDING_MS = 9500;

export default function OfflineBanner() {
  const [online, setOnline] = useState(true);
  const [pending, setPending] = useState(0);
  const [otherTab, setOtherTab] = useState(false);

  useEffect(() => {
    // 積んだばかりで送っている最中の物は数えない(回線が生きていても毎回帯が出て、圏外かと迷った)
    const update = () => {
      setOnline(navigator.onLine);
      setOtherTab(isOtherTabSending());
      // 圏外の時は全部数える(送れないことがはっきりしている)
      const queue = readQueue();
      // 先頭を送っている最中(打ち切り前)なら、列は動いている。後ろの物も「送信待ち」と数えない
      const head = queue[0];
      const moving =
        navigator.onLine &&
        !!head?.sending &&
        !head.maybeSent &&
        !!head.sendingAt &&
        Date.now() - Date.parse(head.sendingAt) < SENDING_MS;
      setPending(
        queue.filter((q) => {
          if (!navigator.onLine) return true;
          if (moving) return false;
          const age = Date.now() - Date.parse(q.at);
          // 遅い回線で送っている最中に帯が出て、「今すぐ送る」を押しても何も起きなかった
          // このタブが送っている最中は、後ろの項目も打ち切りの長さまで数えない
          // 打ち切りの後の再送は、一度「送信待ち」と数えた物なので数え続ける(再送のたびに帯が点滅していた)
          if (q.maybeSent) return true;
          return age > (q.sending || isFlushing() ? SENDING_MS : STUCK_MS);
        }).length
      );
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
          {/* 別のタブ(Safari と PWA など)が送信の役を持つ間は、このタブからは送れない。押しても何も起きないと迷った */}
          <span>送信待ち {pending}件{otherTab && online ? "(別のタブが送信中です。そのタブを開くか閉じると送れます)" : ""}</span>
          <button className="ghost-btn" onClick={() => void flushQueue()}>
            今すぐ送る
          </button>
        </>
      )}
    </div>
  );
}
