"use client";

import AttentionBell from "./AttentionBell";
import QuickAdd from "./QuickAdd";
import TaskList from "./TaskList";

/** タグ絞り込みビュー(未完了タスクをタグで横断) */
export default function TagView({ tag }: { tag: string }) {
  return (
    <>
      <div className="page-header">
        <h1 className="view-title">#{tag}</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <QuickAdd />
      <TaskList status="" tag={tag} />
    </>
  );
}
