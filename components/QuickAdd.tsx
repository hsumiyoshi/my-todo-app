"use client";

import { useEffect, useRef, useState } from "react";

export const REFRESH_EVENT = "todo:refresh";

export default function QuickAdd() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);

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
    <>
      <form
        className="quick-add"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="タスクを追加してEnter(n キーでフォーカス)"
          disabled={saving}
        />
      </form>
      <p className="hint">記法: #タグ / due:2026-09-01・due:today・due:tomorrow / sched:today → インボックスに入ります</p>
    </>
  );
}
