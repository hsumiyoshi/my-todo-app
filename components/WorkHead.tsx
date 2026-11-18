"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { getJson } from "./taskActions";
import { todayLocal } from "./dates";
import type { ApiTask } from "./types";
import { nextWorkTask, WORK_BACK_KEY, WORK_REOPEN_KEY, workHref } from "@/lib/workMode";

/**
 * 作業モード(#743)の頭。「戻る」で、作業モードに入る前の画面と、このタスクの窓に戻る。
 * 「完了にする」の後は「今日の次のタスクへ」で、今日の予定の順に次のタスクを作業モードで開く
 */

/** 作業モードに入る。戻る先(今の画面)を、そのタブに覚えてから移る */
export function enterWork(router: ReturnType<typeof useRouter>, task: { id: string; seq: number | null }) {
  try {
    sessionStorage.setItem(WORK_BACK_KEY, `${location.pathname}${location.search}`);
  } catch {
    // 覚えられない時は、戻るでホームへ
  }
  router.push(workHref(task));
}

export default function WorkHead({
  task,
  status,
  canComplete,
  onComplete,
}: {
  task: ApiTask;
  status: string;
  canComplete: boolean;
  onComplete: () => void;
}) {
  const router = useRouter();
  const [next, setNext] = useState<"idle" | "finding" | "none">("idle");
  const back = () => {
    let to = "/";
    try {
      to = sessionStorage.getItem(WORK_BACK_KEY) || "/";
      // 戻った先で、このタスクの窓を開く(TaskModalHost が読む)
      sessionStorage.setItem(WORK_REOPEN_KEY, task.id);
    } catch {
      // 覚えられない時は、窓は開かない
    }
    router.push(to);
  };
  const goNext = async () => {
    setNext("finding");
    const r = (await getJson("/api/tasks?view=horizon")) as { tasks?: ApiTask[] } | null;
    const list = r?.tasks ?? [];
    // 今のタスクは、済みにした後は一覧に無いので、足して順の中の位置を決める
    const found = nextWorkTask(list.some((t) => t.id === task.id) ? list : [...list, { ...task, status }], todayLocal(), task.id);
    if (!found) {
      setNext("none");
      return;
    }
    setNext("idle");
    router.push(workHref(found));
  };
  const done = status === "done";
  return (
    <div className="work-head">
      <button type="button" className="ghost-btn work-back" onClick={back}>
        ← 戻る
      </button>
      <span className="work-label">作業モード</span>
      <span className="work-head-actions">
        {canComplete && !done && (
          <button type="button" className="btn small primary work-complete" onClick={onComplete}>
            完了にする
          </button>
        )}
        {done && (
          <button type="button" className="btn small primary work-next" onClick={() => void goNext()} disabled={next === "finding"}>
            今日の次のタスクへ
          </button>
        )}
      </span>
      {next === "none" && (
        <p className="work-next-none" role="status">
          今日の残りのタスクはありません
        </p>
      )}
    </div>
  );
}
