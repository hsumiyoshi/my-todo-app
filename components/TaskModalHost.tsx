"use client";

import { useEffect, useState } from "react";
import TaskModal from "./TaskModal";
import type { ApiTask } from "./types";
import { OPEN_TASK_EVENT, openTask, queueNeighbors } from "./taskActions";

/** openTask(id) を受けて、今いる画面の上にタスクのモーダルを開く(別ページへ遷移しない) */
export default function TaskModalHost() {
  const [id, setId] = useState<string | null>(null);
  const [initial, setInitial] = useState<ApiTask | undefined>(undefined);
  // 続けて進める並び(#632)。並びを渡さずに開いた時は外す(前の並びの「次へ」が残らないように)
  const [queue, setQueue] = useState<string[]>([]);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; initial?: ApiTask; queue?: string[] }>).detail;
      setInitial(d.initial);
      setQueue(d.queue ?? []);
      setId(d.id);
    };
    window.addEventListener(OPEN_TASK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_TASK_EVENT, onOpen);
  }, []);
  if (!id) return null;
  const near = queueNeighbors(queue, id);
  // 移る時も openTask を通す(画面の行き来の記録に、開いた数として残る)
  const go = (to: string | null) => (to ? () => openTask(to, undefined, queue) : null);
  return (
    <TaskModal
      id={id}
      initial={initial}
      onClose={() => setId(null)}
      nav={near.total > 0 && (near.prev || near.next) ? { prev: go(near.prev), next: go(near.next), at: near.at, total: near.total } : undefined}
    />
  );
}
