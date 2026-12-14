"use client";

// React を名前で読み込む(単体テストは JSX を React.createElement に直して動かす。CommentBody と同じ)
import React, { useState } from "react";
import { fetchWithTimeout, openTask, showToast } from "./taskActions";

/** 番号から引いた ID の覚え(同じ番号を何度も引かない)。タスクの ID は変わらない */
const idBySeq = new Map<number, string>();

/**
 * 文の中のタスクの番号(#633)。押すと、そのタスクを今の画面の上に開く。
 * 詳細の中で押した時は、元のタスクへ「戻る」で帰れる(openTask の stack)
 */
export default function TaskRefLink({ seq, id, children }: { seq: number; id?: string; children?: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  // 返事に ID が添えてあれば(#1429)、押した時に番号から引き直さない
  if (id && !idBySeq.has(seq)) idBySeq.set(seq, id);
  const open = async (e: React.MouseEvent) => {
    // 説明の欄は押すと編集に入る。番号を押した時は、編集に入らず開く
    e.stopPropagation();
    e.preventDefault();
    if (busy) return;
    const known = idBySeq.get(seq);
    if (known) return openTask(known, undefined, undefined, { stack: true });
    setBusy(true);
    try {
      const res = await fetchWithTimeout(`/api/tasks/ref?n=${seq}`);
      if (res.status === 404) {
        showToast({ text: `#${seq} のタスクは見つかりません(削除されたか、タスクの番号ではありません)`, tone: "error" });
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const d = (await res.json()) as { id: string };
      idBySeq.set(seq, d.id);
      openTask(d.id, undefined, undefined, { stack: true });
    } catch {
      showToast({ text: `#${seq} を開けませんでした。電波の良い所で、もう一度押してください`, tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="task-ref" onClick={open} title={`タスク #${seq} を開く`} aria-label={`タスク #${seq} を開く`} disabled={busy}>
      {children ?? `#${seq}`}
    </button>
  );
}
