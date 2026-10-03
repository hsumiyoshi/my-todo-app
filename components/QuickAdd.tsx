"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { parseQuickInput } from "@/lib/quickparse";
import { STATUS_LABELS } from "./types";

export const REFRESH_EVENT = "todo:refresh";

/** 追加時に選べる置き場。判断待ちは ask_human 専用、Done は追加時に使わないので外す */
export const ADD_STATUSES = ["inbox", "backlog", "todo", "doing", "waiting_ext"] as const;

/**
 * 実際に入る置き場。サーバーと同じ優先順で決める:
 * 本文の status: > 追加先の選択 > @ai なら Todo > Inbox
 */
export function effectiveAddStatus(quick: string, picked: string | null): string {
  // 日付は置き場の判定に使わないので固定値でよい
  const parsed = parseQuickInput(quick, "2000-01-01");
  return parsed.status ?? picked ?? (parsed.assigneeType === "ai" ? "todo" : "inbox");
}

export interface AddedInfo {
  id: string;
  seq: number | null;
  status: string;
}

/**
 * クイック記法でタスクを1件追加する。デスクトップの上部入力とモバイルの追加モーダルで共用。
 * 成功時は一覧を再読込させ、追加先を返す。失敗時は利用者向けの日本語メッセージを返す
 */
export async function submitQuickAdd(
  quick: string,
  status: string | null = null
): Promise<{ ok: true; added: AddedInfo } | { ok: false; error: string }> {
  try {
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(status ? { quick, status } : { quick }),
    });
    if (res.ok) {
      const data = await res.json();
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      return { ok: true, added: { id: data.task.id, seq: data.task.seq, status: data.task.status } };
    }
    const err = (await res.json().catch(() => null))?.error as string | undefined;
    return {
      ok: false,
      error:
        err === "title is required"
          ? "タイトルが空です(記法だけでは登録できません)"
          : err?.startsWith("invalid dueDate")
            ? "期限の日付が不正です(YYYY-MM-DD / today / tomorrow)"
            : err?.startsWith("invalid scheduledDate")
              ? "予定日の日付が不正です(YYYY-MM-DD / today / tomorrow)"
              : err ?? "追加に失敗しました",
    };
  } catch {
    return { ok: false, error: "オフラインのため追加できませんでした(入力は保持しています)" };
  }
}

export default function QuickAdd() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [focused, setFocused] = useState(false);
  // 追加直後のフィードバック(どこに入ったか見えないと不安になるため)
  const [added, setAdded] = useState<AddedInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 追加先。null は自動(Inbox / @ai なら Todo)。続けて同じ所へ入れられるよう追加後も保持する
  const [picked, setPicked] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  const submit = async () => {
    const quick = value.trim();
    if (!quick || saving) return;
    setSaving(true);
    // 前回の成功トーストが残ったままだと失敗時に「追加された」と誤認する
    setAdded(null);
    setError(null);
    const result = await submitQuickAdd(quick, picked);
    if (result.ok) {
      setValue("");
      setAdded(result.added);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setAdded(null), 5000);
    } else {
      setError(result.error);
    }
    setSaving(false);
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
        <select
          className="qa-status"
          value={picked ?? ""}
          onChange={(e) => setPicked(e.target.value || null)}
          aria-label="追加先"
          title="追加先"
          disabled={saving}
        >
          <option value="">自動({STATUS_LABELS[effectiveAddStatus(value, null)]})</option>
          {ADD_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </form>
      {focused && (
        <p className="qa-hint">
          <span>#タグ</span>
          <span>due:tomorrow</span>
          <span>sched:today</span>
          <span>@ai(AI委任→Todo直行)</span>
          <span>p1</span>
          <span>status:todo</span>
          <span>every:week(繰り返し)</span>
          <span>ac:受け入れ条件(最後に書く)</span>
        </p>
      )}
      {/\s@ai(\s|$)|^@ai(\s|$)/.test(value) && !/\sac[::]/.test(value) && (
        <p className="qa-ac-hint">ac: で受け入れ条件を書くと、検収で判断しやすくなります(任意)</p>
      )}
      {error && (
        <div className="qa-toast error" role="alert">
          <span>{error}</span>
          <button className="qa-toast-close" aria-label="閉じる" onClick={() => setError(null)}>
            ×
          </button>
        </div>
      )}
      {added && (
        <div className="qa-toast" role="status">
          <span>
            #{added.seq} を{STATUS_LABELS[added.status] ?? added.status}に追加しました
          </span>
          <button className="ghost-btn" onClick={() => router.push(`/tasks/${added.id}`)}>
            開く
          </button>
          <button className="qa-toast-close" aria-label="閉じる" onClick={() => setAdded(null)}>
            ×
          </button>
        </div>
      )}
    </div>
  );
}
