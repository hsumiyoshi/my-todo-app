"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import CommentBody from "./CommentBody";
import { REFRESH_EVENT } from "./QuickAdd";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import { actorInfo, type ApiActivity, type ApiTask } from "./types";

/** 検収キュー: AIが完了にしたタスクを受け入れ条件と完了報告を見比べて承認/差し戻し */
export default function ReviewView() {
  const router = useRouter();
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  const [reports, setReports] = useState<Record<string, ApiActivity | null>>({});
  const [viewing, setViewing] = useState<ApiTask | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/review");
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    if (!res.ok) return;
    const list: ApiTask[] = (await res.json()).tasks;
    setTasks(list);
    // 各タスクの最後のAIコメント(完了報告)を取る
    const entries = await Promise.all(
      list.map(async (t) => {
        try {
          const r = await fetch(`/api/tasks/${t.id}`);
          if (!r.ok) return [t.id, null] as const;
          const activity: ApiActivity[] = (await r.json()).activity;
          const report =
            activity.find((a) => a.action === "comment" && a.actor.startsWith("ai:")) ?? null;
          return [t.id, report] as const;
        } catch {
          return [t.id, null] as const;
        }
      })
    );
    setReports(Object.fromEntries(entries));
  }, [router]);

  useEffect(() => {
    load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);

  usePolling(load);

  const review = async (task: ApiTask, action: "approve" | "reject") => {
    if (busy) return;
    let reason: string | undefined;
    if (action === "reject") {
      reason = window.prompt("差し戻し理由(AIへのフィードバックとしてコメントされます)") ?? undefined;
      if (reason === undefined) return; // キャンセル
    }
    setBusy(true);
    try {
      await fetch(`/api/review/${task.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason }),
      });
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    } finally {
      setBusy(false);
    }
  };

  // キーボード: a=先頭を承認 r=先頭を差し戻し
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const first = tasks?.[0];
      if (!first) return;
      if (e.key === "a") {
        e.preventDefault();
        review(first, "approve");
      } else if (e.key === "r") {
        e.preventDefault();
        review(first, "reject");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks]);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">検収</h1>
        <div className="header-tools">
          <span className="review-hint">
            <span className="keycap">A</span> 承認 <span className="keycap">R</span> 差し戻し(先頭)
          </span>
        </div>
      </div>
      {tasks === null ? (
        <div className="empty">読み込み中…</div>
      ) : tasks.length === 0 ? (
        <div className="empty">検収待ちはありません 🎉</div>
      ) : (
        tasks.map((task, i) => {
          const report = reports[task.id];
          return (
            <div key={task.id} className={`review-card ${i === 0 ? "first" : ""}`}>
              <button className="review-title" onClick={() => setViewing(task)}>
                <span className="task-id">#{task.seq}</span> {task.title}
                {task.completedBy && (
                  <span className={`actor-badge ${actorInfo(task.completedBy).kind}`}>
                    {actorInfo(task.completedBy).label}
                  </span>
                )}
                {task.completedAt && (
                  <span className="comment-time">
                    {new Date(task.completedAt).toLocaleString("ja-JP", {
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}{" "}
                    完了
                  </span>
                )}
              </button>
              <div className="review-columns">
                <div className="review-col">
                  <div className="section-heading">受け入れ条件</div>
                  {task.acceptance ? (
                    <CommentBody text={task.acceptance} />
                  ) : (
                    <div className="review-none">(受け入れ条件なし)</div>
                  )}
                </div>
                <div className="review-col">
                  <div className="section-heading">AIの完了報告</div>
                  {report ? (
                    <CommentBody
                      text={(() => {
                        try {
                          return String(JSON.parse(report.detail ?? "{}").text ?? "");
                        } catch {
                          return "";
                        }
                      })()}
                    />
                  ) : (
                    <div className="review-none">(報告コメントなし — 履歴を確認)</div>
                  )}
                </div>
              </div>
              <div className="review-actions">
                <button className="btn approve" disabled={busy} onClick={() => review(task, "approve")}>
                  ✓ 承認
                </button>
                <button className="btn danger" disabled={busy} onClick={() => review(task, "reject")}>
                  差し戻し
                </button>
              </div>
            </div>
          );
        })
      )}
      {viewing && <TaskModal id={viewing.id} initial={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}
