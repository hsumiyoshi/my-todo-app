"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { usePolling } from "./usePolling";
import StatusIcon from "./StatusIcon";
import { STATUS_LABELS, STATUS_ORDER } from "./types";

export const ASSIGNEE_KEY = "todo:assignee";

export const ASSIGNEE_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "human", label: "自分" },
  { value: "ai", label: "AI" },
];

export default function Sidebar() {
  const pathname = usePathname();
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [assignee, setAssignee] = useState("all");

  const load = async () => {
    try {
      // 件数もリストと同じ担当者フィルターで数える
      let filter = "all";
      try {
        filter = localStorage.getItem(ASSIGNEE_KEY) ?? "all";
      } catch {
        // ストレージ不可なら全部
      }
      const params = filter !== "all" ? `?assignee_type=${filter}` : "";
      const res = await fetch(`/api/counts${params}`);
      if (res.ok) setCounts((await res.json()).counts);
    } catch {
      // 件数はベストエフォート表示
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

  usePolling(load);

  const changeAssignee = (value: string) => {
    setAssignee(value);
    try {
      localStorage.setItem(ASSIGNEE_KEY, value);
    } catch {
      // 保存できなくてもこのセッション中は効かせる
    }
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <span className="brand-mark">
          <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 8.5 6.5 12 13 4.5" />
          </svg>
        </span>
        <span className="brand-name">my-todo</span>
      </div>
      <nav className="sidebar-nav">
        {STATUS_ORDER.map((status) => (
          <Link
            key={status}
            href={`/${status}`}
            className={`nav-item ${pathname === `/${status}` ? "active" : ""}`}
          >
            <StatusIcon status={status} size={14} />
            <span className="nav-label">{STATUS_LABELS[status]}</span>
            {counts[status] !== undefined && counts[status] > 0 && (
              <span className="nav-count">{counts[status]}</span>
            )}
          </Link>
        ))}
        <Link
          href="/stats"
          className={`nav-item stats-link ${pathname === "/stats" ? "active" : ""}`}
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M2.5 13.5v-4M6.5 13.5v-8M10.5 13.5v-5.5M14 13.5V2.5" strokeLinecap="round" />
          </svg>
          <span className="nav-label">統計</span>
        </Link>
      </nav>
      <div className="assignee-filter">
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
      <div
        className="sidebar-foot"
        title="g+i/b/t/d/w/e/o/a/s でビュー移動、j/k 選択、x 完了、s ステータス(Shift+Sで逆)、1-4 優先度、e 詳細、c コピー"
      >
        <span className="keycap">N</span> 追加 <span className="keycap">F</span> 検索{" "}
        <span className="keycap">G</span>+<span className="keycap">T</span> 移動
      </div>
    </aside>
  );
}
