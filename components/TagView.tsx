"use client";

import ActivityBell from "./ActivityBell";
import QuestionBell from "./QuestionBell";
import QuickAdd from "./QuickAdd";
import ReminderBell from "./ReminderBell";
import TaskList from "./TaskList";

/** タグ絞り込みビュー(未完了タスクをタグで横断) */
export default function TagView({ tag }: { tag: string }) {
  return (
    <>
      <div className="page-header">
        <h1 className="view-title">#{tag}</h1>
        <div className="header-tools">
          <QuestionBell />
          <ReminderBell />
          <ActivityBell />
        </div>
      </div>
      <QuickAdd />
      <TaskList status="" tag={tag} />
    </>
  );
}
