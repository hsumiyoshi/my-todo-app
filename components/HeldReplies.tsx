"use client";

import { useEffect } from "react";
import { dropReply, readKept, resendIn, settled, tabId } from "./heldReply";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, showToast } from "./taskActions";

/** 前のページで押し、届いていない返事を送り直す(components/heldReply.ts)。どのページを開いても動くよう、いちばん外に置く */
export default function HeldReplies() {
  useEffect(() => {
    const tab = tabId();
    const busy = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      clearTimeout(timer);
      let next = Infinity;
      for (const k of readKept()) {
        const wait = resendIn(k, Date.now(), tab);
        if (wait === null || busy.has(k.taskId)) continue;
        if (wait > 0) {
          next = Math.min(next, wait);
          continue;
        }
        busy.add(k.taskId);
        try {
          const res = await fetchWithTimeout(`/api/review/${k.taskId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(k.body) });
          if (settled(res.status)) dropReply(k.taskId, k.at);
          if (res.ok) {
            showToast({ text: `${k.seq === null ? "タスク" : `#${k.seq}`} に「${k.label}」で返しました(前の画面で押した返事)` });
            window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
          }
        } catch {
          // 電波が無い。控えは残し、つながった時か、次に開いた時に送る
        } finally {
          busy.delete(k.taskId);
        }
      }
      if (next !== Infinity) timer = setTimeout(() => void run(), next);
    };
    const seen = () => {
      if (document.visibilityState === "visible") void run();
    };
    void run();
    window.addEventListener("online", seen);
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", seen);
      document.removeEventListener("visibilitychange", seen);
    };
  }, []);
  return null;
}
