"use client";

import { useEffect, useRef, useState } from "react";
import StatusIcon from "./StatusIcon";
import { STATUS_LABELS, STATUS_ORDER } from "./types";

interface Props {
  status: string;
  onChange: (status: string) => void;
  /** true でラベル付きチップとして描画(モーダル用) */
  withLabel?: boolean;
}

/** 行頭の丸ボタン。クリックでステータス選択ポップオーバーを開く */
export default function StatusPicker({ status, onChange, withLabel }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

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

  return (
    <span className="status-picker" ref={ref} onClick={(e) => e.stopPropagation()}>
      {withLabel ? (
        <button className="meta-chip" onClick={() => setOpen((v) => !v)}>
          <StatusIcon status={status} size={13} />
          {STATUS_LABELS[status] ?? status}
        </button>
      ) : (
        <button
          className="status-btn"
          aria-label="ステータスを変更"
          title={STATUS_LABELS[status] ?? status}
          onClick={() => setOpen((v) => !v)}
        >
          <StatusIcon status={status} size={15} />
        </button>
      )}
      {open && (
        <div className="popover">
          {STATUS_ORDER.map((s) => (
            <button
              key={s}
              className={`popover-item ${s === status ? "current" : ""}`}
              onClick={() => {
                setOpen(false);
                if (s !== status) onChange(s);
              }}
            >
              <StatusIcon status={s} size={13} />
              {STATUS_LABELS[s]}
              {s === status && <span className="popover-check">✓</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
