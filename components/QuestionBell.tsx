"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import { actorInfo } from "./types";

interface Question {
  id: number;
  taskId: string;
  askedBy: string;
  text: string;
  options: string[];
  createdAt: string;
  taskSeq?: number | null;
  taskTitle?: string | null;
}

/** ❓質問箱: AIからの判断要求に1キー/1クリックで回答する */
export default function QuestionBell() {
  const [questions, setQuestions] = useState<Question[]>([]);
  const [open, setOpen] = useState(false);
  const [freeText, setFreeText] = useState("");
  const [viewing, setViewing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/questions");
      if (res.ok) setQuestions((await res.json()).questions);
    } catch {
      // ベストエフォート
    }
  }, []);

  useEffect(() => {
    load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);

  usePolling(load);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const answer = async (q: Question, text: string) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/questions/${q.id}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: text }),
      });
      if (res.ok) {
        setFreeText("");
        window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      }
    } finally {
      setBusy(false);
    }
  };

  const current = questions[0];

  return (
    <div className="bell-wrap" ref={ref}>
      <button
        className="bell-btn"
        title="AIからの質問(回答するとタスクが自動でTodoに戻る)"
        onClick={() => setOpen((v) => !v)}
      >
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.5 6a2.5 2.5 0 1 1 3.4 2.33c-.55.21-.9.72-.9 1.31V10" />
          <circle cx="8" cy="12.6" r="0.4" fill="currentColor" />
          <rect x="1.8" y="1.8" width="12.4" height="12.4" rx="3.4" />
        </svg>
        {questions.length > 0 && (
          <span className="bell-badge question">{questions.length > 9 ? "9+" : questions.length}</span>
        )}
      </button>
      {open && (
        <div className="bell-panel question-panel">
          <div className="bell-panel-head">
            <span>質問箱({questions.length})</span>
          </div>
          {!current ? (
            <div className="empty">未回答の質問はありません</div>
          ) : (
            <div className="question-body">
              <button
                className="question-task"
                onClick={() => {
                  setViewing(current.taskId);
                  setOpen(false);
                }}
              >
                <span className="task-id">#{current.taskSeq}</span> {current.taskTitle}
              </button>
              <div className="question-meta">
                <span className={`actor-badge ${actorInfo(current.askedBy).kind}`}>
                  {actorInfo(current.askedBy).label}
                </span>
                からの質問
              </div>
              <div className="question-text">{current.text}</div>
              {current.options.length > 0 && (
                <div className="question-options">
                  {current.options.map((opt, i) => (
                    <button
                      key={i}
                      className="question-option"
                      disabled={busy}
                      onClick={() => answer(current, opt)}
                    >
                      <span className="keycap">{i + 1}</span> {opt}
                    </button>
                  ))}
                </div>
              )}
              <div className="question-free">
                <input
                  value={freeText}
                  onChange={(e) => setFreeText(e.target.value)}
                  placeholder={current.options.length ? "または自由に回答…" : "回答を入力…"}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) answer(current, freeText);
                    // 選択肢の1-9キー回答
                    const n = Number(e.key);
                    if (
                      !freeText &&
                      n >= 1 &&
                      n <= current.options.length &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      answer(current, current.options[n - 1]);
                    }
                  }}
                />
              </div>
              {questions.length > 1 && (
                <div className="question-rest">ほか {questions.length - 1} 件が待機中</div>
              )}
            </div>
          )}
        </div>
      )}
      {viewing && <TaskModal id={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
