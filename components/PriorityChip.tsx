"use client";

import { PRIORITY_COLORS } from "./types";

interface Props {
  priority: number | null;
  onChange: (priority: number | null) => void;
}

/**
 * 優先度チップ。実運用がP1/なしの2値に収束したため、
 * ワンタッチ操作は「P1フラグのトグル」に簡素化(P0/P2/P3は表示と詳細編集で温存)
 */
export default function PriorityChip({ priority, onChange }: Props) {
  const has = priority !== null && priority in PRIORITY_COLORS;
  return (
    <button
      className={`prio-chip ${has ? "" : "prio-none"}`}
      style={has ? { color: PRIORITY_COLORS[priority!], borderColor: "currentColor" } : undefined}
      title={has ? "クリックで優先度を外す(詳細で他段階も設定可)" : "クリックでP1を付ける"}
      onClick={(e) => {
        e.stopPropagation();
        onChange(has ? null : 1);
      }}
    >
      {has ? `P${priority}` : "P–"}
    </button>
  );
}
