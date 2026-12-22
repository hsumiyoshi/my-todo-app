"use client";

import { useRef, useState, type CSSProperties } from "react";
import { submitQuickAdd, toastAdded } from "./QuickAdd";
import { newBlockEnd, newBlockFields } from "@/lib/newBlock";

/**
 * タイムラインの空いた所を押した時の、新しいタスクを書く欄(#1624)。
 * 週の表示・日の表示・右の列の今日のタイムラインで同じ物を使う(決まりは lib/newBlock.ts)。
 * 題名を書いて Enter で足す。何も書かずに離れる・Esc で閉じる。記法(#タグ・@ai・時刻など)も使え、
 * 時刻を書けば押した時刻より記法を優先する。置き場は Todo(人間が足す物は Todo から。#1484)
 */
export type NewBlockAt = { day: string; startMin: number };

export function useNewBlockDraft() {
  const [at, setAt] = useState<NewBlockAt | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Enter を続けて押しても、1件だけ足す
  const busy = useRef(false);
  const open = (day: string, startMin: number) => {
    setAt({ day, startMin });
    setText("");
    setError(null);
  };
  const close = () => setAt(null);
  const submit = async () => {
    if (!at || !text.trim()) return setAt(null);
    if (busy.current) return;
    busy.current = true;
    try {
      const res = await submitQuickAdd(text, "todo", undefined, newBlockFields(at.day, at.startMin));
      if (!res.ok) return setError(res.error);
      setAt(null);
      toastAdded(res.added);
    } finally {
      busy.current = false;
    }
  };
  return { at, text, setText, error, open, close, submit };
}

const hm = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;

export function NewBlockDraftForm({
  d,
  className = "",
  style,
}: {
  d: ReturnType<typeof useNewBlockDraft>;
  className?: string;
  style?: CSSProperties;
}) {
  if (!d.at) return null;
  return (
    <form
      className={`cal-draft ${className}`.trim()}
      style={style}
      onSubmit={(e) => {
        e.preventDefault();
        void d.submit();
      }}
      // 欄の中を押しても、格子の「空いた所を押した」に数えない
      onClick={(e) => e.stopPropagation()}
    >
      <span className="cal-block-time">
        {hm(d.at.startMin)}–{hm(newBlockEnd(d.at.startMin))}
      </span>
      <input
        autoFocus
        aria-label="新しいタスクの題名"
        placeholder="題名(Enterで追加)"
        value={d.text}
        onChange={(e) => d.setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            d.close();
          }
        }}
        onBlur={() => {
          // 何も書かずに離れたら閉じる(書きかけは残す)
          if (!d.text.trim()) d.close();
        }}
      />
      {d.error && <span className="cal-draft-error">{d.error}</span>}
    </form>
  );
}
