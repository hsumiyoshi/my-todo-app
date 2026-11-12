"use client";

import { shortcutKey } from "./keys";
import AttentionBell from "./AttentionBell";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import QuickAdd from "./QuickAdd";
import TaskList from "./TaskList";
import { STATUS_LABELS } from "./types";
import { isModalOpen } from "./taskActions";

export default function StatusView({ status }: { status: string }) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = !!query.trim();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // モーダルを開いている間は、裏の画面のキー操作を止める(一番上の層だけがキーを受ける)
      if (isModalOpen()) return;
      if (
        shortcutKey(e) === "f" &&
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
          <AttentionBell />
        </div>
      </div>
      <QuickAdd />
      {/* 一覧はリストのみ。タイムラインは /timeline に分けた */}
      <TaskList status={status} query={query} />
    </>
  );
}
