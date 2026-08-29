"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { ASSIGNEE_KEY, ASSIGNEE_OPTIONS } from "./Sidebar";
import StatusIcon from "./StatusIcon";
import { usePolling } from "./usePolling";
import { STATUS_LABELS, STATUS_ORDER } from "./types";

/** モバイル専用: 左下のステータスボタン+下から出るステータス一覧シート */
export default function MobileNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [assignee, setAssignee] = useState("all");

  const current = pathname.slice(1);
  const isStats = current === "stats";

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

  // ページ遷移でシートを閉じる
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  return (
    <>
      <button className="status-fab" onClick={() => setOpen(true)} aria-label="ステータスを切り替え">
        {isStats ? (
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M2.5 13.5v-4M6.5 13.5v-8M10.5 13.5v-5.5M14 13.5V2.5" strokeLinecap="round" />
          </svg>
        ) : (
          <StatusIcon status={current} size={16} />
        )}
        <span>{isStats ? "統計" : STATUS_LABELS[current] ?? current}</span>
        {!isStats && counts[current] !== undefined && counts[current] > 0 && (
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
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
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
            {STATUS_ORDER.map((status) => (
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
          </div>
        </div>
      )}
    </>
  );
}
