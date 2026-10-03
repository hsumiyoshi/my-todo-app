"use client";

import { useEffect, useRef, useState } from "react";
import ActivityBell from "./ActivityBell";
import QuestionBell from "./QuestionBell";
import ReminderBell from "./ReminderBell";
import Link from "next/link";
import QuickAdd from "./QuickAdd";
import TaskList from "./TaskList";
import TimelinePane from "./TimelinePane";
import TaskModal from "./TaskModal";
import { STATUS_LABELS, type ApiTask } from "./types";

const VIEW_MODE_KEY = "todo:view-mode";

type ViewMode = "list" | "split" | "timeline";

export default function StatusView({ status }: { status: string }) {
  const [mode, setMode] = useState<ViewMode>("list");
  const [editing, setEditing] = useState<ApiTask | null>(null);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = !!query.trim();

  useEffect(() => {
    try {
      // モバイルでは表示切替を出さないので、デスクトップで選んだ分割/タイムラインを持ち込まない
      if (window.matchMedia("(max-width: 700px)").matches) return;
      const saved = localStorage.getItem(VIEW_MODE_KEY);
      if (saved === "list" || saved === "split" || saved === "timeline") setMode(saved);
      else if (localStorage.getItem("todo:timeline-split") === "1") setMode("split"); // 旧設定の引き継ぎ
    } catch {
      // ストレージ不可の環境では常にリスト表示から始める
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

  const changeMode = (next: ViewMode) => {
    setMode(next);
    try {
      localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      // 保存できなくても表示は切り替える
    }
  };

  return (
    <>
      <div className={`page-header ${searching ? "searching" : ""}`}>
        <h1 className="view-title">
          {searching ? `検索: ${query.trim()}` : STATUS_LABELS[status] ?? status}
        </h1>
        <div className="header-tools">
          {status === "inbox" && !searching && (
            <Link href="/process" className="btn primary process-start" title="1件ずつ次の行動を決めて振り分ける(g→p)">
              整理する
            </Link>
          )}
          {/* label にしておくと、モバイルで虫眼鏡だけ見えている時もタップで入力欄にフォーカスする */}
          <label className="search-box" aria-label="検索">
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
              placeholder="検索"
              title="タイトル・説明・コメントを検索。#12 でID指定"
            />
            {query && (
              <button className="search-clear" onClick={() => setQuery("")} aria-label="クリア">
                ×
              </button>
            )}
          </label>
          <div className="seg-control">
            <button className={mode === "list" ? "on" : ""} onClick={() => changeMode("list")}>
              リスト
            </button>
            <button className={mode === "split" ? "on" : ""} onClick={() => changeMode("split")}>
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4">
                <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
                <path d="M8 2.5v11" />
              </svg>
              分割
            </button>
            <button className={mode === "timeline" ? "on" : ""} onClick={() => changeMode("timeline")}>
              タイムライン
            </button>
          </div>
          <QuestionBell />
          <ReminderBell />
          <ActivityBell />
        </div>
      </div>
      <QuickAdd />
      <div className={`split-layout ${mode === "split" && !searching ? "split" : ""}`}>
        {(mode !== "timeline" || searching) && (
          <div className="split-list">
            <TaskList status={status} query={query} />
          </div>
        )}
        {mode !== "list" && !searching && (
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
