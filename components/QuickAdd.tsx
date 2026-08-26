"use client";

import { useEffect, useRef, useState } from "react";

export const REFRESH_EVENT = "todo:refresh";

export default function QuickAdd() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "n" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const submit = async () => {
    const quick = value.trim();
    if (!quick || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quick }),
      });
      if (res.ok) {
        setValue("");
        window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="quick-add-wrap">
      <form
        className="quick-add"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <svg className="qa-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M8 3v10M3 8h10" />
        </svg>
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            // IME変換確定のEnterで誤登録しない
            if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
          }}
          placeholder="タスクを追加…"
          disabled={saving}
        />
        {!focused && !value && <span className="keycap qa-key">N</span>}
      </form>
      <button
        className="fab"
        aria-label="タスクを追加"
        onClick={() => {
          inputRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
          inputRef.current?.focus();
        }}
      >
        <svg viewBox="0 0 16 16" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M8 3v10M3 8h10" />
        </svg>
      </button>
      {focused && (
        <p className="qa-hint">
          <span>#タグ</span>
          <span>due:today / due:2026-09-01</span>
          <span>sched:today</span>
          <span>proj:名前</span>
          <span>Enterでインボックスへ</span>
        </p>
      )}
    </div>
  );
}
