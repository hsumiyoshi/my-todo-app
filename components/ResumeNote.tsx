"use client";

import { useState } from "react";
import { noteAuthor, RESUME_NOTE_MAX } from "@/lib/resumeNoteRules";
import type { ApiTask } from "./types";

/** しおりを書く。うまくいけば書いた後のタスク、だめなら理由を返す */
export async function saveResumeNote(id: string, text: string): Promise<{ task: ApiTask } | { error: string }> {
  try {
    const res = await fetch(`/api/tasks/${id}/resume-note`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) return { error: body?.error ?? "しおりを残せませんでした" };
    return { task: body.task as ApiTask };
  } catch {
    return { error: "つながらないため、しおりを残せませんでした" };
  }
}

/** 「12/3」 */
const md = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

/**
 * タスクのしおり(#1122 の B)。「次にやる事」の1行を、窓の題名のすぐ下に出す。
 * 間が空いて開いた時に、どこまでやって次に何をするかを、まず読めるように。
 * 人間の担当の、済んでいないタスクでは、しおりが無くても「しおりを書く」を出す
 */
export default function ResumeNote({ task, onSaved }: { task: ApiTask; onSaved: (t: ApiTask) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = !["done", "archived"].includes(task.status);
  if (!task.resumeNote && !(open && task.assigneeType === "human")) return null;
  const start = () => {
    setText(task.resumeNote ?? "");
    setError(null);
    setEditing(true);
  };
  const save = async (value: string) => {
    setBusy(true);
    const r = await saveResumeNote(task.id, value);
    setBusy(false);
    if ("error" in r) return setError(r.error);
    onSaved(r.task);
    setEditing(false);
  };
  if (editing) {
    return (
      <div className="resume-note editing">
        <label className="resume-note-label" htmlFor={`resume-${task.id}`}>
          しおり(次にやる事)
        </label>
        <input
          id={`resume-${task.id}`}
          className="resume-note-input"
          value={text}
          maxLength={RESUME_NOTE_MAX}
          autoFocus
          placeholder="例: 見積りは2社まで集めた。次は3社目に電話する"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) void save(text);
          }}
        />
        <div className="resume-note-actions">
          <button type="button" className="btn small primary" disabled={busy || !text.trim()} onClick={() => save(text)}>
            残す
          </button>
          {task.resumeNote && (
            <button type="button" className="btn small" disabled={busy} onClick={() => save("")}>
              消す
            </button>
          )}
          <button type="button" className="link-btn" disabled={busy} onClick={() => setEditing(false)}>
            やめる
          </button>
        </div>
        {error && <p className="resume-note-error">{error}</p>}
      </div>
    );
  }
  if (!task.resumeNote) {
    return (
      <button type="button" className="link-btn resume-note-add" onClick={start}>
        ＋ しおり(次にやる事)を書く
      </button>
    );
  }
  return (
    <div className="resume-note" aria-label="しおり">
      <span className="resume-note-label">しおり</span>
      <span className="resume-note-text">{task.resumeNote}</span>
      <span className="resume-note-meta">
        {task.resumeNoteAt ? `${md(task.resumeNoteAt)}・` : ""}
        {noteAuthor(task.resumeNoteBy)}
      </span>
      <button type="button" className="link-btn resume-note-edit" onClick={start}>
        書き直す
      </button>
    </div>
  );
}
