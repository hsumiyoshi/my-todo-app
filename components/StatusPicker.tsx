"use client";

import { useEffect, useRef, useState } from "react";
import { STATUS_DOT, STATUS_LABELS, STATUS_ORDER } from "./types";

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

  const spec = STATUS_DOT[status] ?? STATUS_DOT.todo;
  const done = status === "done";

  const dotEl = done ? (
    <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8.5 6.5 12 13 4.5" />
    </svg>
  ) : (
    <span
      className={`status-dot ${spec.hollow || spec.dashed ? "hollow" : ""} ${
        spec.dashed ? "dashed" : ""
      }`}
      style={{ color: spec.color }}
    />
  );

  return (
    <span className="status-picker" ref={ref} onClick={(e) => e.stopPropagation()}>
      {withLabel ? (
        <button className="meta-chip" onClick={() => setOpen((v) => !v)}>
          {done ? (
            <span className="check checked" style={{ width: 14, height: 14 }}>
              {dotEl}
            </span>
          ) : (
            dotEl
          )}
          {STATUS_LABELS[status] ?? status}
        </button>
      ) : (
        <button
          className={`check ${done ? "checked" : ""}`}
          aria-label="ステータスを変更"
          title={STATUS_LABELS[status] ?? status}
          onClick={() => setOpen((v) => !v)}
        >
          {dotEl}
        </button>
      )}
      {open && (
        <div className="popover">
          {STATUS_ORDER.map((s) => {
            const d = STATUS_DOT[s];
            return (
              <button
                key={s}
                className={`popover-item ${s === status ? "current" : ""}`}
                onClick={() => {
                  setOpen(false);
                  if (s !== status) onChange(s);
                }}
              >
                <span
                  className={`status-dot ${d.hollow || d.dashed ? "hollow" : ""} ${
                    d.dashed ? "dashed" : ""
                  }`}
                  style={{ color: d.color }}
                />
                {STATUS_LABELS[s]}
                {s === status && <span className="popover-check">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
}
