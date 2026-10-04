"use client";

import { useState } from "react";
import AttentionBell from "./AttentionBell";
import TaskModal from "./TaskModal";
import TimelinePane from "./TimelinePane";
import type { ApiTask } from "./types";

/**
 * タイムライン(タイムブロッキング)専用ページ。
 * 以前は全ステータス一覧に「リスト/分割/タイムライン」の切替があったが、1か所にまとめた
 */
export default function TimelineView() {
  const [editing, setEditing] = useState<ApiTask | null>(null);
  return (
    <>
      <div className="page-header">
        <h1 className="view-title">タイムライン</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <TimelinePane onEdit={setEditing} />
      {editing && <TaskModal id={editing.id} initial={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
