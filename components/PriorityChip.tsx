"use client";

import { PRIORITY_COLORS, PRIORITY_LABELS, PRIORITY_NONE_LABEL } from "./types";

interface Props {
  priority: number | null;
  onChange: (priority: number | null) => void;
}

/**
 * 優先度チップ(ホームと一覧の行。PC だけに出す)。押すと選択肢が開き、P0〜P3 となしから選べる(#1365)。
 * 前は「P1 を付ける・外す」の切り替えだけで、P0・P2・P3 は詳細でしか付けられなかった。
 * 見た目は「P1」の小さな札のままにし、上に透明の select を重ねる(選択肢は詳細と同じ名前)。
 * 選び直すまで値は変わらないので、押し間違えても無言で外れない
 */
export default function PriorityChip({ priority, onChange }: Props) {
  const has = priority !== null && priority in PRIORITY_COLORS;
  return (
    <span
      className={`prio-chip prio-pick ${has ? "" : "prio-none"}`}
      style={has ? { color: PRIORITY_COLORS[priority!], borderColor: "currentColor" } : undefined}
    >
      {has ? `P${priority}` : "P–"}
      <select
        aria-label="優先度"
        title="優先度を選ぶ"
        value={has ? String(priority) : ""}
        // 行を押した時の動き(詳細を開く)に渡さない
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onChange={(e) => {
          e.stopPropagation();
          const v = e.target.value;
          const next = v === "" ? null : Number(v);
          if (next !== (has ? priority : null)) onChange(next);
        }}
      >
        <option value="">{PRIORITY_NONE_LABEL}</option>
        {Object.entries(PRIORITY_LABELS).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </span>
  );
}
