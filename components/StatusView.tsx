"use client";

import { useEffect, useState } from "react";
import QuickAdd from "./QuickAdd";
import TaskList from "./TaskList";
import TimelinePane from "./TimelinePane";
import TaskModal from "./TaskModal";
import { STATUS_LABELS, type ApiTask } from "./types";

const SPLIT_KEY = "todo:timeline-split";

export default function StatusView({ status }: { status: string }) {
  const [split, setSplit] = useState(false);
  const [editing, setEditing] = useState<ApiTask | null>(null);

  useEffect(() => {
    try {
      setSplit(localStorage.getItem(SPLIT_KEY) === "1");
    } catch {
      // ストレージ不可の環境では常にリスト単独表示から始める
    }
  }, []);

  const toggleSplit = () => {
    const next = !split;
    setSplit(next);
    try {
      localStorage.setItem(SPLIT_KEY, next ? "1" : "0");
    } catch {
      // 保存できなくても表示は切り替える
    }
  };

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">{STATUS_LABELS[status] ?? status}</h1>
        <div className="seg-control">
          <button className={split ? "" : "on"} onClick={() => split && toggleSplit()}>
            リスト
          </button>
          <button className={split ? "on" : ""} onClick={() => !split && toggleSplit()}>
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4">
              <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
              <path d="M8 2.5v11" />
            </svg>
            タイムライン
          </button>
        </div>
      </div>
      <QuickAdd />
      <div className={`split-layout ${split ? "split" : ""}`}>
        <div className="split-list">
          <TaskList status={status} onEdit={setEditing} />
        </div>
        {split && (
          <div className="split-timeline">
            <TimelinePane onEdit={setEditing} />
          </div>
        )}
      </div>
      {editing && (
        <TaskModal id={editing.id} initial={editing} onClose={() => setEditing(null)} />
      )}
    </>
  );
}
