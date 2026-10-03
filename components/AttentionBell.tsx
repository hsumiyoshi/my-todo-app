"use client";

import { useEffect, useRef, useState } from "react";
import ActivityBell from "./ActivityBell";
import QuestionBell from "./QuestionBell";
import ReminderBell from "./ReminderBell";

type Tab = "question" | "reminder" | "activity";

const TABS: { id: Tab; label: string }[] = [
  { id: "question", label: "質問" },
  { id: "reminder", label: "締切" },
  { id: "activity", label: "履歴" },
];

/**
 * 「要対応」ベル: 質問・締切リマインダー・更新履歴を1つにまとめる。
 * バッジは人間が判断すべき件数(未回答の質問+今日までの締切)だけ。
 * 更新履歴は件数を数えず、未読がある時だけ小さな点を出す(常時赤いバッジは意味を失うため)
 */
export default function AttentionBell() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("question");
  const [counts, setCounts] = useState<Record<Tab, number>>({ question: 0, reminder: 0, activity: 0 });
  const ref = useRef<HTMLDivElement>(null);

  const setCount = (id: Tab) => (n: number) =>
    setCounts((c) => (c[id] === n ? c : { ...c, [id]: n }));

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

  const toggle = () => {
    if (!open) {
      // 開く時は「判断が要る物」があるタブを先に見せる
      setTab(counts.question > 0 ? "question" : counts.reminder > 0 ? "reminder" : "activity");
    }
    setOpen((v) => !v);
  };

  const badge = counts.question + counts.reminder;
  const embed = (id: Tab) => ({
    embedded: true,
    visible: open && tab === id,
    onClose: () => setOpen(false),
    onRequestOpen: () => {
      setTab(id);
      setOpen(true);
    },
    onCount: setCount(id),
  });

  return (
    <div className="bell-wrap attention-bell" ref={ref}>
      <button
        className="bell-btn"
        title="要対応(AIからの質問・今日までの締切・更新履歴)"
        aria-label={`要対応${badge > 0 ? ` ${badge}件` : ""}`}
        onClick={toggle}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2a4 4 0 0 0-4 4v2.5L2.5 11h11L12 8.5V6a4 4 0 0 0-4-4Z" />
          <path d="M6.5 13.5a1.5 1.5 0 0 0 3 0" />
        </svg>
        {badge > 0 ? (
          <span className={`bell-badge ${counts.question > 0 ? "question" : "reminder"}`}>
            {badge > 99 ? "99+" : badge}
          </span>
        ) : (
          counts.activity > 0 && <span className="bell-dot-unread" aria-hidden />
        )}
      </button>
      {open && (
        <div className="attention-tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? "on" : ""}
              onClick={() => setTab(t.id)}
            >
              {t.label}
              {t.id !== "activity" && counts[t.id] > 0 && <span className="nav-count">{counts[t.id]}</span>}
            </button>
          ))}
        </div>
      )}
      {/* 3つとも常にマウントしておく(件数の取得、通知・行リンクからの呼び出しを受けるため) */}
      <QuestionBell {...embed("question")} />
      <ReminderBell {...embed("reminder")} />
      <ActivityBell {...embed("activity")} />
    </div>
  );
}
