"use client";

import { useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, jaError, showToast } from "./taskActions";

/**
 * 待ちにする欄(#460)。あなたの番の項目が待っている手続きを書くか、既にあるタスクの番号を書く。
 * 手続きは自分の担当のタスクになり、予定日・締切を付けるとその日のホライズンとタイムラインに出る。
 * 手続きを完了にすると、元の項目があなたの番に戻る
 */
export default function WaitForm({ taskId, seq, onDone, onCancel }: { taskId: string; seq: number | null; onDone: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [ref, setRef] = useState("");
  const [scheduledDate, setScheduledDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const byRef = ref.trim() !== "";

  const send = async () => {
    if (busy) return;
    if (!byRef && !title.trim()) {
      setNotice("何を待っているかを書くか、待つタスクの番号を書いてください");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const res = await fetchWithTimeout(`/api/tasks/${taskId}/wait`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(byRef ? { ref: ref.trim() } : { title: title.trim(), scheduledDate, dueDate }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(jaError(data.error ?? `HTTP ${res.status}`));
        return;
      }
      showToast({ id: "wait", text: `#${seq} を「待っている」に移しました。#${data.procedure.seq} が終わると戻ります` });
      window.dispatchEvent(new Event(REFRESH_EVENT));
      onDone();
    } catch {
      setNotice("送れませんでした。電波の良い所でもう一度押してください");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wait-ask">
      <input
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="何を待っている?(例: 住宅ローンの事前審査の結果を見る)"
        aria-label="待っている手続き"
        disabled={byRef}
      />
      <div className="wait-dates">
        <label>
          予定日
          <input type="date" value={scheduledDate} onChange={(e) => setScheduledDate(e.target.value)} disabled={byRef} />
        </label>
        <label>
          締切
          <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} disabled={byRef} />
        </label>
      </div>
      <input
        type="text"
        inputMode="numeric"
        value={ref}
        onChange={(e) => setRef(e.target.value)}
        placeholder="既にあるタスクを待つなら番号(例: #470)"
        aria-label="待つタスクの番号"
      />
      <div className="wait-ask-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={send}>
          待ちにする
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          やめる
        </button>
      </div>
      <p className="wait-hint">待つ手続きは自分のタスクとして作ります。手続きを完了にすると、#{seq} があなたの番に戻ります。AIが新しく書いた時も戻ります</p>
      {notice && (
        <div className="question-notice" role="status">
          {notice}
        </div>
      )}
    </div>
  );
}
