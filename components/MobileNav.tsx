"use client";

import TextSizeToggle from "./TextSize";
import PushToggle from "./PushToggle";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PALETTE_EVENT } from "./CommandPalette";
import { REFRESH_EVENT } from "./QuickAdd";
import { ASSIGNEE_KEY, ASSIGNEE_OPTIONS } from "./Sidebar";
import StatusIcon from "./StatusIcon";
import AttentionBell, { OPEN_ATTENTION_EVENT } from "./AttentionBell";
import { usePolling } from "./usePolling";
import { NAV_STATUSES, STATUS_LABELS } from "./types";
import { DESKTOP_MQ } from "./phone";

/** モバイル専用: 右下のメニューボタン+下から出るステータス一覧シート(外側タップ・下スワイプで閉じる) */
export default function MobileNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [assignee, setAssignee] = useState("all");

  // 要対応(AIの質問・更新履歴)の件数。スマホでは右上のベルを出さず、このメニューに置く(#206)
  const [attention, setAttention] = useState({ question: 0, activity: 0 });
  const current = pathname.slice(1);
  const isStats = current === "stats";
  const isHorizon = pathname === "/";
  const isWeekly = current === "weekly";
  // AIの報告(完了にするか選ぶ前)の数。質問と合わせて「あなたの番」として出す(#268)
  const [reportCount, setReportCount] = useState(0);
  // 画面の見出しと同じ名前にする(ボタンの名前と見出しが違うと、今どこにいるか迷う)
  const PAGE_LABELS: Record<string, string> = {
    stats: "統計",
    weekly: "週次レビュー",
    start: "今日の始め",
    ai: "AI",
    process: "Inbox整理",
    timeline: "タイムライン",
    gantt: "ガント",
    deps: "依存図",
    okaeshi: "お返し帳",
    bookmarks: "ブックマーク",
    lifeplan: "ライフプラン",
    suggest: "AIのおすすめ",
    voice: "聞き取り",
    lifelog: "記録庫",
  };
  const fabLabel = isHorizon
    ? "ホライズン"
    : PAGE_LABELS[current] ??
      (pathname.startsWith("/tags/")
        ? `#${decodeURIComponent(pathname.slice(6))}`
        : // タスク詳細などビュー以外のページでは、パスをそのまま出さず汎用名にする
          STATUS_LABELS[current] ?? "メニュー");

  const load = async () => {
    // デスクトップでは非表示。件数はサイドバーが取るので二重に取らない
    if (window.matchMedia(DESKTOP_MQ).matches) return;
    try {
      // 件数もリストと同じ担当者フィルターで数える
      let filter = "all";
      try {
        filter = localStorage.getItem(ASSIGNEE_KEY) ?? "all";
      } catch {
        // ストレージ不可なら全部
      }
      // 滞留の数は使わないので、サーバーに数えさせない(#457)
      const params = filter !== "all" ? `?assignee_type=${filter}&stale=0` : "?stale=0";
      const res = await fetch(`/api/counts${params}`);
      if (res.ok) {
        const data = await res.json();
        setCounts(data.counts);
        setReportCount(data.review ?? 0);
      }
    } catch {
      // 件数はベストエフォート
    }
  };

  useEffect(() => {
    try {
      setAssignee(localStorage.getItem(ASSIGNEE_KEY) ?? "all");
    } catch {
      // 保存不可環境では常に全部
    }
    load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, []);

  const changeAssignee = (value: string) => {
    setAssignee(value);
    try {
      localStorage.setItem(ASSIGNEE_KEY, value);
    } catch {
      // 保存できなくてもこのセッション中は効かせる
    }
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    // ステータス選択と同じく、選んだらシートを閉じる(挙動の一貫性)
    setOpen(false);
  };

  usePolling(load);

  // シートを下にスワイプして閉じる(つまみの見た目どおりに動かす)
  const sheetRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; dy: number; t: number; v: number } | null>(null);

  const onSheetTouchStart = (e: React.TouchEvent) => {
    // 中身をスクロール中は引き下げに使わない
    if ((sheetRef.current?.scrollTop ?? 0) > 0) return;
    drag.current = { y: e.touches[0].clientY, dy: 0, t: Date.now(), v: 0 };
  };

  const onSheetTouchMove = (e: React.TouchEvent) => {
    const d = drag.current;
    const el = sheetRef.current;
    if (!d || !el) return;
    const dy = Math.max(0, e.touches[0].clientY - d.y);
    const now = Date.now();
    // 直近の指の速さ(px/ms)。素早く払った時だけ短い距離でも閉じる
    d.v = (dy - d.dy) / Math.max(1, now - d.t);
    d.dy = dy;
    d.t = now;
    el.style.transition = "none";
    el.style.transform = d.dy > 0 ? `translateY(${d.dy}px)` : "";
  };

  const onSheetTouchEnd = () => {
    const d = drag.current;
    const el = sheetRef.current;
    drag.current = null;
    if (!d || !el || d.dy === 0) return;
    el.style.transition = "transform 0.18s ease-out";
    if (d.dy > 80 || (d.dy > 30 && d.v > 0.5)) {
      el.style.transform = "translateY(100%)";
      setTimeout(() => setOpen(false), 180);
    } else {
      el.style.transform = "";
    }
  };

  // ページ遷移でシートを閉じる
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  const turnCount = attention.question + reportCount;

  return (
    <>
      <AttentionBell inMenu onCounts={setAttention} />
      <button
        className="status-fab"
        onClick={() => setOpen(true)}
        aria-label={`ビューを切り替え${turnCount > 0 ? `(あなたの番 ${turnCount}件)` : ""}`}
      >
        {/* あなたの番(AIの質問と報告)があれば、メニューのボタンに件数を出す(右上のベルの代わり) */}
        {turnCount > 0 && <span className="fab-alert">{turnCount > 99 ? "99+" : turnCount}</span>}
        {STATUS_LABELS[current] ? (
          <StatusIcon status={current} size={16} />
        ) : (
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
            <path d="M2 11.5c2-4.5 4-7 6-7s4 2.5 6 7" />
            <path d="M2 13.5h12" />
          </svg>
        )}
        <span>{fabLabel}</span>
        {STATUS_LABELS[current] && counts[current] !== undefined && counts[current] > 0 && (
          <span className="nav-count">{counts[current]}</span>
        )}
        {assignee !== "all" && (
          <span className="fab-filter">
            {ASSIGNEE_OPTIONS.find((o) => o.value === assignee)?.label}
          </span>
        )}
      </button>

      {open && (
        <div className="sheet-overlay" onClick={() => setOpen(false)}>
          <div
            ref={sheetRef}
            className="sheet"
            onClick={(e) => e.stopPropagation()}
            onTouchStart={onSheetTouchStart}
            onTouchMove={onSheetTouchMove}
            onTouchEnd={onSheetTouchEnd}
            onTouchCancel={onSheetTouchEnd}
          >
            <div className="sheet-handle" />
            <div className="sheet-assignee">
              <span className="assignee-label">担当</span>
              <div className="seg-control">
                {ASSIGNEE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    className={assignee === opt.value ? "on" : ""}
                    onClick={() => changeAssignee(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            {/* よく使う画面を先頭の2列に置き、シートを開いた瞬間に全部見えるようにする */}
            <div className="sheet-grid">
            {/* 要対応(AIの質問と更新履歴)。スマホでは右上のベルの代わりにここから開く(#206) */}
            <button
              className="sheet-item"
              onClick={() => {
                setOpen(false);
                window.dispatchEvent(new CustomEvent(OPEN_ATTENTION_EVENT));
              }}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 2a4 4 0 0 0-4 4v2.5L2.5 11h11L12 8.5V6a4 4 0 0 0-4-4Z" />
                <path d="M6.5 13.5a1.5 1.5 0 0 0 3 0" />
              </svg>
              <span className="sheet-label">質問と履歴</span>
              {attention.question > 0 ? (
                <span className="nav-count review">{attention.question}</span>
              ) : (
                attention.activity > 0 && <span className="bell-dot-unread" aria-label="未読の履歴あり" />
              )}
            </button>
            {/* 検索はよく使うので先頭に */}
            <button
              className="sheet-item"
              onClick={() => {
                setOpen(false);
                window.dispatchEvent(new CustomEvent(PALETTE_EVENT));
              }}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="7" cy="7" r="4.5" />
                <path d="m10.5 10.5 3 3" strokeLinecap="round" />
              </svg>
              <span className="sheet-label">検索</span>
            </button>
            <Link
              href="/"
              className={`sheet-item ${isHorizon ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                <path d="M2 11.5c2-4.5 4-7 6-7s4 2.5 6 7" />
                <path d="M2 13.5h12" />
              </svg>
              <span className="sheet-label">ホライズン</span>
            </Link>
            <Link
              href="/start"
              className={`sheet-item ${current === "start" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="8" cy="9" r="3" />
                <path d="M8 2.5v1.5M3 9H1.8M14.2 9H13M4.4 5.4l-.9-.9M11.6 5.4l.9-.9M2 13.5h12" />
              </svg>
              <span className="sheet-label">今日の始め</span>
            </Link>
            <Link
              href="/ai"
              className={`sheet-item ${current === "ai" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
                <path d="M5.5 7h.01M8 7h.01M10.5 7h.01" />
              </svg>
              <span className="sheet-label">AI</span>
              {turnCount > 0 && <span className="nav-count review">{turnCount}</span>}
            </Link>
            <Link
              href="/weekly"
              className={`sheet-item ${isWeekly ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="3" width="12" height="11" rx="2" />
                <path d="M2 6.5h12M5.5 3V1.8M10.5 3V1.8" />
              </svg>
              <span className="sheet-label">週次レビュー</span>
            </Link>
            <Link
              href="/stats"
              className={`sheet-item ${isStats ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4">
                <path d="M2.5 13.5v-4M6.5 13.5v-8M10.5 13.5v-5.5M14 13.5V2.5" strokeLinecap="round" />
              </svg>
              <span className="sheet-label">統計</span>
            </Link>
            <Link
              href="/timeline"
              className={`sheet-item ${current === "timeline" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                <circle cx="8" cy="8" r="6" />
                <path d="M8 4.5V8l2.5 1.5" />
              </svg>
              <span className="sheet-label">タイムライン</span>
            </Link>
            <Link
              href="/gantt"
              className={`sheet-item ${current === "gantt" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <path d="M2 3.5h6M5 8h7M8 12.5h6" />
              </svg>
              <span className="sheet-label">ガント</span>
            </Link>
            <Link
              href="/deps"
              className={`sheet-item ${current === "deps" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <rect x="1.5" y="2" width="5" height="4" rx="1" />
                <rect x="9.5" y="10" width="5" height="4" rx="1" />
                <path d="M6.5 4h2.5a1.5 1.5 0 0 1 1.5 1.5V10" />
              </svg>
              <span className="sheet-label">依存図</span>
            </Link>
            <Link
              href="/reference"
              className={`sheet-item ${current === "reference" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 2.5h7.5a2 2 0 0 1 2 2v9H5a2 2 0 0 1-2-2z" /><path d="M3 11.5a2 2 0 0 1 2-2h7.5M6 5.5h4" />
              </svg>
              <span className="sheet-label">リファレンス</span>
            </Link>
            <Link
              href="/bookmarks"
              className={`sheet-item ${current === "bookmarks" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 1.5h8v13L8 11.5l-4 3z" />
              </svg>
              <span className="sheet-label">ブックマーク</span>
            </Link>
            <Link
              href="/okaeshi"
              className={`sheet-item ${current === "okaeshi" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="6.5" width="12" height="7.5" rx="1" /><path d="M1.5 6.5h13M8 6.5V14M8 6.5C6.8 4 4 3.6 4 5s2.6 1.5 4 1.5zM8 6.5C9.2 4 12 3.6 12 5s-2.6 1.5-4 1.5z" />
              </svg>
              <span className="sheet-label">お返し帳</span>
            </Link>
            <Link
              href="/lifeplan"
              className={`sheet-item ${current === "lifeplan" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M1.5 8h13M4 5.5v5M8 4v8M12 5.5v5" />
              </svg>
              <span className="sheet-label">ライフプラン</span>
            </Link>
            <Link
              href="/suggest"
              className={`sheet-item ${current === "suggest" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 1.5a4.5 4.5 0 0 0-2.5 8.2V11.5h5V9.7A4.5 4.5 0 0 0 8 1.5zM6 13.5h4" />
              </svg>
              <span className="sheet-label">AIのおすすめ</span>
            </Link>
            <Link
              href="/voice"
              className={`sheet-item ${current === "voice" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <rect x="5.5" y="1.5" width="5" height="8" rx="2.5" /><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" />
              </svg>
              <span className="sheet-label">聞き取り</span>
            </Link>
            <Link
              href="/lifelog"
              className={`sheet-item ${current === "lifelog" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M2 6h12M5.5 1.5v2M10.5 1.5v2M5 9h2M9 9h2M5 11.5h2" />
              </svg>
              <span className="sheet-label">記録庫</span>
            </Link>
            <Link
              href="/security"
              className={`sheet-item ${current === "security" ? "active" : ""}`}
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 1.5 13 3.5v4c0 3.2-2.2 5.6-5 7-2.8-1.4-5-3.8-5-7v-4z" />
                <path d="M5.8 8.1 7.4 9.7 10.4 6.4" />
              </svg>
              <span className="sheet-label">守り</span>
            </Link>
            </div>
            <div className="sheet-heading">ステータス</div>
            <div className="sheet-grid">
            {NAV_STATUSES.map((status) => (
              <Link
                key={status}
                href={`/${status}`}
                className={`sheet-item ${current === status ? "active" : ""}`}
                onClick={() => setOpen(false)}
              >
                <StatusIcon status={status} size={16} />
                <span className="sheet-label">{STATUS_LABELS[status]}</span>
                {counts[status] !== undefined && counts[status] > 0 && (
                  <span className="nav-count">{counts[status]}</span>
                )}
              </Link>
            ))}
            </div>
            <div className="sheet-push">
              <PushToggle className="sheet-item" />
              <TextSizeToggle className="sheet-item" />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
