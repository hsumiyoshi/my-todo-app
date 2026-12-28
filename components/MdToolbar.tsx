"use client";

import { type RefObject } from "react";
import { applyMd, MD_BUTTONS, type MdAction } from "@/lib/mdEdit";

/**
 * 書く欄の上の書式ボタン(#806 の D)。押すと、選んだ所に Markdown の記号を付け外しする。
 * ボタンを押しても書く欄からフォーカスを外さない(説明の欄はフォーカスが外れると読む表示に戻り、ボタンごと消えるため)。
 * onPreview を渡すと「見た目」の切り替えを出す。見た目の間は、書式のボタンを押せない
 */
export default function MdToolbar({
  target,
  value,
  onChange,
  preview,
  onPreview,
  locked,
}: {
  target: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  preview?: boolean;
  onPreview?: (on: boolean) => void;
  /** 送っている間。書き足した分は届かないので、押せなくする */
  locked?: boolean;
}) {
  const apply = (action: MdAction) => {
    const el = target.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const r = applyMd(action, value, start, end);
    onChange(r.value);
    // 書き換えが画面に入ってから、カーソルを置き直す
    requestAnimationFrame(() => {
      const t = target.current;
      if (!t) return;
      t.focus();
      t.setSelectionRange(r.start, r.end);
    });
  };
  const keep = (e: React.SyntheticEvent) => e.preventDefault();
  return (
    <div className="md-toolbar" role="toolbar" aria-label="書式">
      {MD_BUTTONS.map((b) => (
        <button
          key={b.action}
          type="button"
          className={`md-btn md-${b.action}`}
          aria-label={b.name}
          title={b.name}
          disabled={!!preview || locked}
          onPointerDown={keep}
          onMouseDown={keep}
          onClick={() => apply(b.action)}
        >
          {b.label}
        </button>
      ))}
      {onPreview && (
        <button
          type="button"
          className="md-btn md-preview-toggle"
          aria-pressed={!!preview}
          onPointerDown={keep}
          onMouseDown={keep}
          onClick={() => onPreview(!preview)}
        >
          {preview ? "書く" : "見た目"}
        </button>
      )}
    </div>
  );
}
