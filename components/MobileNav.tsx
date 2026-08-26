"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import StatusIcon from "./StatusIcon";
import { usePolling } from "./usePolling";
import { STATUS_LABELS, STATUS_ORDER } from "./types";

/** モバイル専用: 左下のステータスボタン+下から出るステータス一覧シート */
export default function MobileNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<Record<string, number>>({});

  const current = pathname.slice(1);
  const isStats = current === "stats";

  const load = async () => {
    try {
      const res = await fetch("/api/counts");
      if (res.ok) setCounts((await res.json()).counts);
    } catch {
      // 件数はベストエフォート
    }
  };

  useEffect(() => {
    load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, []);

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
      </button>

      {open && (
        <div className="sheet-overlay" onClick={() => setOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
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
