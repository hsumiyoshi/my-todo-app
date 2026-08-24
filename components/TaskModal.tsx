"use client";

import { useEffect } from "react";
import TaskDetail from "./TaskDetail";
import type { ApiTask } from "./types";

export default function TaskModal({
  id,
  initial,
  onClose,
}: {
  id: string;
  initial?: ApiTask;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [onClose]);

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-panel">
        <button className="modal-close" aria-label="閉じる" onClick={onClose}>
          ×
        </button>
        <TaskDetail id={id} initial={initial} onClose={onClose} />
      </div>
    </div>
  );
}
