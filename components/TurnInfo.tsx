"use client";

import React from "react";
import { NIGHT_QUESTION } from "@/lib/nightRule";
import { isWaitingOn } from "@/lib/place";
import { isReportPending } from "@/lib/transitions";
import { recurLabel } from "@/lib/recur";
import type { ApiTask } from "./types";

/** 行の「判断待ち」表示から質問箱の該当質問を開くためのイベント(detail: { taskId }) */
export const OPEN_QUESTION_EVENT = "todo:open-question";

const CLAIM_TTL_MS = 24 * 3600_000;

/** 作業中(claim が有効)なら「作業中: セッション名」。一覧で誰が手を付けているかを見せる */
export function ClaimChip({ task }: { task: ApiTask }) {
  // AIが報告し、あなたが選ぶのを待っている(#459)。作業中のまま、AIは動かない
  if (isReportPending(task)) {
    return (
      <span className="chip chip-unreviewed" title={task.talk ? "完了した後のやり取りに、AIが答えました。完了にするか選んでください" : "AIが報告しました。完了にするか選んでください(選ぶまで作業中のまま)"}>
        報告待ち
      </span>
    );
  }
  // 完了した後に「AI に送る」で書き、答えを待っている(#1816)
  if (task.talk) {
    return (
      <span className="chip chip-claimed" title="完了した後に、AIへ送りました。答えが届くと「報告待ち」になります">
        完了後のやり取り
      </span>
    );
  }
  const active =
    !!task.claimedBy && !!task.claimedAt && Date.now() - new Date(task.claimedAt).getTime() < CLAIM_TTL_MS;
  // 作業中なのにAIが占有していない(人間が作業中にした等)。AIの順番待ちなので、ホームの件数と同じ「AI待ち」と呼ぶ
  if (task.status === "doing" && task.assigneeType === "ai" && !active) {
    return (
      <span className="chip chip-claimed" title="AIの順番待ち(まだどのセッションも着手していない)。24時間拾われなければ Todo に戻る">
        AI待ち
      </span>
    );
  }
  if (!active || task.status === "done") return null;
  const who = task.claimedBy!.replace(/^ai:/, "");
  // 「claude-code:haruki」の接頭辞は長いだけなので、行では末尾の名前だけ出す
  const short = who.split(":").pop() || who;
  return (
    <span className="chip chip-claimed" title={`${who} が作業中(24時間で自動失効)`}>
      作業中: {short}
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
        {task.waitingFor === NIGHT_QUESTION ? "🌙" : "❓"} {task.waitingFor.replace(/^質問:\s*/, "")}
      </button>
    );
  }
  // 他者待ちは「Todo + 待ち相手」で持つ(lib/place.ts)
  if (isWaitingOn(task)) {
    return (
      <span className="waiting-line">
        ⏳ {!!task.waitDays && <b className="waiting-days">{task.waitDays}日</b>} {task.waitingFor}
      </span>
    );
  }
  return null;
}

/** 繰り返しタスクの印(↻ 毎週 など) */
export function RecurChip({ task }: { task: ApiTask }) {
  // 完了済みの元タスクには出さない(続きは次回分が引き継ぐ)
  if (!task.recur || task.status === "done" || task.status === "archived") return null;
  // 曜日指定・第N◯曜日も「毎週 月・水・金」「毎月 第2火曜」と出す(#473)
  const label = recurLabel(task.recur);
  return (
    <span className="chip chip-recur" title="完了すると次回分が予定日付きで作られる(AIの報告は、完了にした時)">
      ↻ {label}
    </span>
  );
}
