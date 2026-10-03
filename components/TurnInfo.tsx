"use client";

import type { ApiTask } from "./types";

/** 行の「判断待ち」表示から質問箱の該当質問を開くためのイベント(detail: { taskId }) */
export const OPEN_QUESTION_EVENT = "todo:open-question";

const CLAIM_TTL_MS = 24 * 3600_000;

/** 作業中(claim が有効)なら「作業中: セッション名」。一覧で誰が手を付けているかを見せる */
export function ClaimChip({ task }: { task: ApiTask }) {
  if (!task.claimedBy || !task.claimedAt || task.status === "done") return null;
  if (Date.now() - new Date(task.claimedAt).getTime() >= CLAIM_TTL_MS) return null;
  const who = task.claimedBy.replace(/^ai:/, "");
  return (
    <span className="chip chip-claimed" title={`${who} が作業中(24時間で自動失効)`}>
      作業中: {who}
    </span>
  );
}

/**
 * 判断待ち・他者待ちの行に「何を待っているか」を2行目で出す。
 * 判断待ちはタップで質問箱の該当質問を開く(ベルを探す往復をなくす)
 */
export function WaitingLine({ task }: { task: ApiTask }) {
  if (!task.waitingFor) return null;
  if (task.status === "waiting") {
    return (
      <button
        type="button"
        className="waiting-line question"
        title="質問箱で回答する"
        onClick={(e) => {
          e.stopPropagation();
          window.dispatchEvent(new CustomEvent(OPEN_QUESTION_EVENT, { detail: { taskId: task.id } }));
        }}
      >
        ❓ {task.waitingFor.replace(/^質問:\s*/, "")}
      </button>
    );
  }
  if (task.status === "waiting_ext") {
    return <span className="waiting-line">⏳ {task.waitingFor}</span>;
  }
  return null;
}
