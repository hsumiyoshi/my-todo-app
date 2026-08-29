"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import CommentBody from "./CommentBody";
import QuestionBell from "./QuestionBell";
import { REFRESH_EVENT } from "./QuickAdd";
import StatusIcon from "./StatusIcon";
import { STATUS_LABELS, type ApiTask } from "./types";

function addDays(base: Date, days: number): string {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

/** 今週の金曜(既に金曜以降なら翌週金曜) */
function thisFriday(): string {
  const now = new Date();
  const diff = (5 - now.getDay() + 7) % 7 || 7;
  return addDays(now, diff);
}

/** 週次レビュー: Backlog・待ち・停滞を1件ずつ棚卸しする */
export default function WeeklyReview() {
  const router = useRouter();
  const [queue, setQueue] = useState<ApiTask[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [decided, setDecided] = useState(0);

  const load = useCallback(async () => {
    const res = await fetch("/api/tasks?status=backlog,waiting,waiting_ext");
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    if (res.ok) {
      const today = new Date().toLocaleDateString("sv-SE");
      const tasks: ApiTask[] = ((await res.json()).tasks as ApiTask[])
        // 浮上待ち(予定日が未来)は既に判断済みなので毎週蒸し返さない
        .filter((t) => !(t.status === "backlog" && t.scheduledDate && t.scheduledDate > today));
      // 触っていない順(古い順)に棚卸しする
      tasks.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
      setQueue(tasks);
      setIdx(0);
      setDecided(0);
    }
  }, [router]);

  useEffect(() => {
    load();
  }, [load]);

  const current = queue?.[idx] ?? null;

  const [notice, setNotice] = useState("");
  const act = async (action: "keep" | "thisweek" | "archive" | "defer") => {
    if (!current || !queue) return;
    setNotice("");
    if (action !== "keep") {
      // 棚卸し中に裏で状態が変わっている可能性がある(doneをtodoに巻き戻さない)
      const check = await fetch(`/api/tasks/${current.id}`).then((r) => (r.ok ? r.json() : null));
      if (!check || check.task.status !== current.status) {
        setNotice(
          `#${current.seq} は棚卸し中に状態が変わっていたためスキップしました(現在: ${
            STATUS_LABELS[check?.task.status] ?? "不明"
          })`
        );
        setIdx((v) => v + 1);
        return;
      }
    }
    if (action === "thisweek") {
      await fetch(`/api/tasks/${current.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "todo", dueDate: thisFriday(), waitingFor: "" }),
      });
    } else if (action === "archive") {
      await fetch(`/api/tasks/${current.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "archived" }),
      });
    } else if (action === "defer") {
      await fetch(`/api/tasks/${current.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "backlog",
          scheduledDate: addDays(new Date(), 14),
        }),
      });
    }
    if (action !== "keep") {
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      setDecided((v) => v + 1);
    }
    setIdx((v) => v + 1);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "1") act("keep");
      else if (e.key === "2") act("thisweek");
      else if (e.key === "3") act("defer");
      else if (e.key === "4") act("archive");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, queue]);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">週次レビュー</h1>
        <div className="header-tools">
          {queue && queue.length > 0 && (
            <span className="weekly-progress">
              {Math.min(idx + 1, queue.length)} / {queue.length}
            </span>
          )}
          <QuestionBell />
        </div>
      </div>
      {notice && <div className="review-notice">{notice}</div>}
      {queue === null ? (
        <div className="empty">読み込み中…</div>
      ) : queue.length === 0 ? (
        <div className="empty">棚卸し対象(Backlog・待ち)はありません 🎉</div>
      ) : !current ? (
        <div className="empty">
          棚卸し完了 🎉({decided}件を動かしました)
          <div style={{ marginTop: 12 }}>
            <button className="btn" onClick={() => router.push("/")}>
              ホライズンへ
            </button>
          </div>
        </div>
      ) : (
        <div className="weekly-card">
          <div className="weekly-status">
            <StatusIcon status={current.status} size={14} />
            {STATUS_LABELS[current.status]}
            {current.waitingFor && <span className="weekly-waiting">{current.waitingFor}</span>}
          </div>
          <h2 className="weekly-title">
            <span className="task-id">#{current.seq}</span> {current.title}
          </h2>
          {current.description && (
            <div className="weekly-desc">
              <CommentBody text={current.description} />
            </div>
          )}
          <div className="weekly-meta">
            {current.dueDate && <span>期限 {current.dueDate}</span>}
            {current.tags.map((t) => (
              <span key={t} className="chip">
                #{t}
              </span>
            ))}
            <span className="weekly-age">
              最終更新: {new Date(current.updatedAt).toLocaleDateString("ja-JP")}
            </span>
          </div>
          <div className="weekly-actions">
            <button className="btn" onClick={() => act("keep")}>
              <span className="keycap">1</span> このまま
            </button>
            <button className="btn primary" onClick={() => act("thisweek")}>
              <span className="keycap">2</span> 今週やる
            </button>
            <button className="btn" onClick={() => act("defer")}>
              <span className="keycap">3</span> 2週間寝かす
            </button>
            <button className="btn danger" onClick={() => act("archive")}>
              <span className="keycap">4</span> Archive
            </button>
          </div>
        </div>
      )}
    </>
  );
}
