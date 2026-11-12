"use client";

import { shortcutKey } from "./keys";
import AttentionBell from "./AttentionBell";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import QuickAdd, { REFRESH_EVENT } from "./QuickAdd";
import { ASSIGNEE_KEY } from "./Sidebar";
import TaskList from "./TaskList";
import { NAV_STATUSES, STATUS_LABELS } from "./types";
import { isModalOpen, QUEUE_EVENT } from "./taskActions";
import { usePolling } from "./usePolling";
import { ALL_VIEW, OPEN_PLACES } from "@/lib/place";
import { DEFAULT_LIST_ORDER, isListOrder, LIST_ORDER_LABELS, LIST_ORDERS, type ListOrder } from "@/lib/listOrder";

/** 並びの選択を端末に覚える鍵 */
const ORDER_KEY = "todo:tasks:order";
/** 閉じた物の一覧。新しく閉じた順に出すので、並びは選ばせない */
const CLOSED_VIEWS = ["done", "archived"];
/** 絞り込みの札。「すべて」は開いている置き場をまとめて出す */
const FILTERS: { view: string; href: string; label: string }[] = [
  { view: ALL_VIEW, href: "/tasks", label: "すべて" },
  ...NAV_STATUSES.map((s) => ({ view: s as string, href: `/${s}`, label: STATUS_LABELS[s] })),
];

/**
 * タスク一覧(#644)。状態ごとの画面(Inbox・Todo など7つ)を、絞り込みの付いた1つの画面にまとめた。
 * - 絞り込みの札は、今までの道(/inbox など)へのリンクにする。サイドバーの行・ショートカット・古いリンクが、そのまま使える
 * - 並びは「やる順」と「日付順」(lib/listOrder.ts)。選んだ並びは端末に覚える
 * - 探す欄は、絞り込みに関係なく、すべての状態から探す(今までと同じ)
 */
export default function TasksView({ status }: { status: string }) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = !!query.trim();
  const [order, setOrderState] = useState<ListOrder>(DEFAULT_LIST_ORDER);
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    try {
      const saved = localStorage.getItem(ORDER_KEY);
      if (isListOrder(saved)) setOrderState(saved);
    } catch {
      // 覚えが読めなければ、初めの並びのまま
    }
  }, []);
  const setOrder = (o: ListOrder) => {
    setOrderState(o);
    try {
      localStorage.setItem(ORDER_KEY, o);
    } catch {
      // 覚えられなくても、この画面の間は選んだ並びで出す
    }
  };

  // 札に出す件数。一覧と同じ担当の絞りで数える(サイドバーと同じ数になる)
  const loadCounts = useCallback(async () => {
    try {
      let filter = "all";
      try {
        filter = localStorage.getItem(ASSIGNEE_KEY) ?? "all";
      } catch {
        // ストレージ不可なら全部
      }
      const res = await fetch(`/api/counts?stale=0${filter !== "all" ? `&assignee_type=${filter}` : ""}`);
      if (res.ok) setCounts((await res.json()).counts ?? {});
    } catch {
      // 件数は、出せる時だけ出す
    }
  }, []);
  useEffect(() => {
    void loadCounts();
    const on = () => void loadCounts();
    window.addEventListener(REFRESH_EVENT, on);
    window.addEventListener(QUEUE_EVENT, on);
    return () => {
      window.removeEventListener(REFRESH_EVENT, on);
      window.removeEventListener(QUEUE_EVENT, on);
    };
  }, [loadCounts]);
  usePolling(() => void loadCounts());
  // 「すべて」の件数は、開いている置き場の合計(他者待ちは Todo に入っているので、足さない)
  const countOf = (view: string) => (view === ALL_VIEW ? OPEN_PLACES.reduce((n, s) => n + (counts[s] ?? 0), 0) : counts[view]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // モーダルを開いている間は、裏の画面のキー操作を止める(一番上の層だけがキーを受ける)
      if (isModalOpen()) return;
      if (
        shortcutKey(e) === "f" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <div className={`page-header ${searching ? "searching" : ""}`}>
        <h1 className="view-title">{searching ? `検索: ${query.trim()}` : "タスク一覧"}</h1>
        <div className="header-tools">
          {status === "inbox" && !searching && (
            <Link href="/process" className="btn primary process-start" title="1件ずつ次の行動を決めて振り分ける(g→p)">
              整理する
            </Link>
          )}
          {/* label にしておくと、モバイルで虫眼鏡だけ見えている時もタップで入力欄にフォーカスする */}
          <label className="search-box" aria-label="検索">
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3 3" strokeLinecap="round" />
            </svg>
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setQuery("");
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder="検索"
              title="題名・説明・コメントから探す。空白で区切ると、全部の語を含む物。#12 は番号で探す"
            />
            {query && (
              <button className="search-clear" onClick={() => setQuery("")} aria-label="クリア">
                ×
              </button>
            )}
          </label>
          <AttentionBell />
        </div>
      </div>
      {/* 状態の絞り込み。探している間は、すべての状態から探すので、札を薄くする */}
      <div className={`task-filters ${searching ? "dim" : ""}`}>
        <nav className="task-filter-chips" aria-label="状態で絞る">
          {FILTERS.map((f) => {
            const n = countOf(f.view);
            const on = !searching && f.view === status;
            return (
              <Link key={f.view} href={f.href} className={`task-filter ${on ? "on" : ""}`} aria-current={on ? "page" : undefined} data-view={f.view}>
                {f.label}
                {/* 閉じた物は数が多く、出しても役に立たないので数えない */}
                {!CLOSED_VIEWS.includes(f.view) && n !== undefined && n > 0 && <span className="task-filter-count">{n}</span>}
              </Link>
            );
          })}
        </nav>
        {!searching && !CLOSED_VIEWS.includes(status) && (
          <div className="seg-control task-order" role="tablist" aria-label="並び">
            {LIST_ORDERS.map((o) => (
              <button key={o} type="button" role="tab" aria-selected={order === o} className={order === o ? "on" : ""} onClick={() => setOrder(o)}>
                {LIST_ORDER_LABELS[o]}
              </button>
            ))}
          </div>
        )}
      </div>
      <QuickAdd />
      {/* 一覧はリストのみ。タイムラインは /timeline に分けた */}
      <TaskList status={status} query={query} order={order} />
    </>
  );
}
