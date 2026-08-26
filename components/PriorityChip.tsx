"use client";

import { nextPriority, PRIORITY_COLORS } from "./types";

interface Props {
  priority: number | null;
  onChange: (priority: number | null) => void;
}

/** P0〜P3チップ。クリックで なし→P1→P2→P3→P0→なし と巡回 */
export default function PriorityChip({ priority, onChange }: Props) {
  const has = priority !== null && priority in PRIORITY_COLORS;
  return (
    <button
      className={`prio-chip ${has ? "" : "prio-none"}`}
      style={has ? { color: PRIORITY_COLORS[priority!], borderColor: "currentColor" } : undefined}
      title="優先度を変更(クリックで巡回)"
      onClick={(e) => {
        e.stopPropagation();
        onChange(nextPriority(priority));
      }}
    >
      {has ? `P${priority}` : "P–"}
    </button>
  );
}
