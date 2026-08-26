"use client";

import { useEffect, useRef, useState } from "react";
import ActivityBell from "./ActivityBell";
import QuickAdd from "./QuickAdd";
import TaskList from "./TaskList";
import TimelinePane from "./TimelinePane";
import TaskModal from "./TaskModal";
import { STATUS_LABELS, type ApiTask } from "./types";

const SPLIT_KEY = "todo:timeline-split";

export default function StatusView({ status }: { status: string }) {
  const [split, setSplit] = useState(false);
  const [editing, setEditing] = useState<ApiTask | null>(null);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = !!query.trim();

  useEffect(() => {
    try {
      setSplit(localStorage.getItem(SPLIT_KEY) === "1");
    } catch {
      // ストレージ不可の環境では常にリスト単独表示から始める
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "f" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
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
        <h1 className="view-title">
          {searching ? `検索: ${query.trim()}` : STATUS_LABELS[status] ?? status}
        </h1>
        <div className="header-tools">
          <div className="search-box">
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3 3" strokeLinecap="round" />
            </svg>
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setQuery("");
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder="#12 / キーワード"
            />
            {query && (
              <button className="search-clear" onClick={() => setQuery("")} aria-label="クリア">
                ×
              </button>
            )}
          </div>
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
          <ActivityBell />
        </div>
      </div>
      <QuickAdd />
      <div className={`split-layout ${split && !searching ? "split" : ""}`}>
        <div className="split-list">
          <TaskList status={status} query={query} onEdit={setEditing} />
        </div>
        {split && !searching && (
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
