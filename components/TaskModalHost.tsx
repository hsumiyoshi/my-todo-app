"use client";

import { useEffect, useState } from "react";
import TaskModal from "./TaskModal";
import type { ApiTask } from "./types";
import { OPEN_TASK_EVENT } from "./taskActions";

/** openTask(id) を受けて、今いる画面の上にタスクのモーダルを開く(別ページへ遷移しない) */
export default function TaskModalHost() {
  const [id, setId] = useState<string | null>(null);
  const [initial, setInitial] = useState<ApiTask | undefined>(undefined);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; initial?: ApiTask }>).detail;
      setInitial(d.initial);
      setId(d.id);
    };
    window.addEventListener(OPEN_TASK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_TASK_EVENT, onOpen);
  }, []);
  if (!id) return null;
  return <TaskModal id={id} initial={initial} onClose={() => setId(null)} />;
}
