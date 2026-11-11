"use client";

import { useEffect, useState } from "react";
import TaskModal from "./TaskModal";
import type { ApiTask } from "./types";
import { backModalState, OPEN_TASK_EVENT, openModalState, openTask, queueNeighbors, type ModalState } from "./taskActions";

const CLOSED: ModalState = { id: null, queue: [], trail: [] };

/** openTask(id) を受けて、今いる画面の上にタスクのモーダルを開く(別ページへ遷移しない) */
export default function TaskModalHost() {
  // 開いているタスク・続けて進める並び(#632)・番号から開く前に見ていたタスク(#633)
  const [state, setState] = useState<ModalState>(CLOSED);
  const [initial, setInitial] = useState<ApiTask | undefined>(undefined);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; initial?: ApiTask; queue?: string[]; stack?: boolean }>).detail;
      setInitial(d.initial);
      setState((s) => openModalState(s, d));
    };
    window.addEventListener(OPEN_TASK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_TASK_EVENT, onOpen);
  }, []);
  if (!state.id) return null;
  const near = queueNeighbors(state.queue, state.id);
  // 移る時も openTask を通す(画面の行き来の記録に、開いた数として残る)
  const go = (to: string | null) => (to ? () => openTask(to, undefined, state.queue) : null);
  return (
    <TaskModal
      id={state.id}
      initial={initial}
      onClose={() => setState(CLOSED)}
      nav={near.total > 0 && (near.prev || near.next) ? { prev: go(near.prev), next: go(near.next), at: near.at, total: near.total } : undefined}
      onBack={
        state.trail.length > 0
          ? () => {
              setInitial(undefined);
              setState(backModalState);
            }
          : undefined
      }
    />
  );
}
