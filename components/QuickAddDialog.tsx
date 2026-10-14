"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import QuickAdd from "./QuickAdd";
import { useLayer } from "./useLayer";

/** N を押した時、上部の追加欄が無い画面で追加の窓を開く(KeyNav が送る) */
export const QUICKADD_OPEN_EVENT = "todo:quickadd-open";

/**
 * PC で上部の追加欄が無い画面(AI・ガント・検収・タイムラインなど)の、追加の窓(#213)。
 * 中身は一覧の上の追加欄と同じ部品で、記法も追加先も同じ。続けて入れられるよう、追加しても閉じない
 */
export default function QuickAddDialog() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const isTop = useLayer(open);

  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(QUICKADD_OPEN_EVENT, on);
    return () => window.removeEventListener(QUICKADD_OPEN_EVENT, on);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTop()) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, isTop]);
  // 画面を移ったら閉じる
  useEffect(() => setOpen(false), [pathname]);

  if (!open) return null;
  return (
    <div className="qad-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="qad-card" role="dialog" aria-label="タスクを追加">
        <div className="qad-head">
          <span>タスクを追加</span>
          <span className="qad-hint">Enter で追加 / Esc で閉じる</span>
        </div>
        <QuickAdd autoFocus />
      </div>
    </div>
  );
}
