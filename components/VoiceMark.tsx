"use client";

import React, { useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, showToast } from "./taskActions";

/** 一覧の行に出す、印の付いた目印 */
export function VoiceSign({ on }: { on?: boolean }) {
  return on ? (
    <span className="voice-sign" role="img" aria-label="声で話す" title="「声で話す」の印の付いた物">
      🎙
    </span>
  ) : null;
}

/**
 * 「声で話す」の印(#1852)。画面で答えづらい質問と報告に付けておき、声の会話でまとめて話す。
 * 返事待ちのまま残る。答えるか、AI に何か書くと、外さなくても消える(lib/voiceMark.ts)
 */
export default function VoiceMark({ task, on, onChanged }: { task: { id: string; seq: number | null }; on: boolean; onChanged?: (on: boolean) => void }) {
  const [shown, setShown] = useState(on);
  const [busy, setBusy] = useState(false);
  useEffect(() => setShown(on), [on, task.id]);

  const press = async () => {
    if (busy) return;
    const next = !shown;
    // 押した手応えを先に返す。送れなければ元に戻す
    setShown(next);
    setBusy(true);
    try {
      const res = await fetchWithTimeout(`/api/tasks/${task.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voice: next }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? String(res.status));
      onChanged?.(next);
      showToast({ text: next ? `#${task.seq} に「声で話す」の印を付けました。返事待ちのまま残り、次の声の会話でまとめて話せます` : `#${task.seq} の「声で話す」の印を外しました` });
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    } catch (e) {
      setShown(!next);
      showToast({ text: e instanceof Error && e.name === "Error" ? `印を変えられませんでした: ${e.message}` : "通信できませんでした。印は変わっていません", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`voice-mark${shown ? " on" : ""}`}
      aria-pressed={shown}
      title={shown ? "印を外します" : "画面で答えづらい時に、印だけを付けます。返事待ちのまま残り、声の会話でまとめて話せます"}
      onClick={() => void press()}
    >
      <span aria-hidden="true">🎙</span> 声で話す{shown ? " ✓" : ""}
    </button>
  );
}
