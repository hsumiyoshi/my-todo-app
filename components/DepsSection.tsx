"use client";

import { useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { STATUS_LABELS } from "./types";
import { openTask } from "./taskActions";

export interface DepTask {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  resolved: boolean;
}

export interface TaskDeps {
  prerequisites: DepTask[];
  dependents: DepTask[];
}

/**
 * タスク詳細の「前提」と「このタスクを待っている」。
 * 書き込むのは主に業務側のAI(MCP の set_dependencies)。人間も番号で足し外しできる
 */
export default function DepsSection({ taskId, deps, onChanged }: { taskId: string; deps: TaskDeps; onChanged: () => void }) {
  const [ref, setRef] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (refs: string[]) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/tasks/${taskId}/deps`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dependsOn: refs }),
      });
      if (!res.ok) {
        setError(((await res.json().catch(() => null))?.error as string | undefined) ?? "保存できませんでした");
        return false;
      }
      onChanged();
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      return true;
    } catch {
      setError("保存できませんでした。電波の良い所でやり直してください");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const current = deps.prerequisites.map((p) => p.id);
  const add = async () => {
    const v = ref.trim();
    if (!v) return;
    if (await save([...current, v])) setRef("");
  };
  const open = deps.prerequisites.filter((p) => !p.resolved).length;

  return (
    <div className="deps">
      <div className="section-heading">
        前提({deps.prerequisites.length})
        {open > 0 && <span className="deps-open">🔒 {open}件が終わるまで着手できない</span>}
      </div>
      {deps.prerequisites.map((p) => (
        <DepRow key={p.id} t={p}>
          <button
            className="dep-remove"
            title="前提から外す"
            aria-label={`#${p.seq} を前提から外す`}
            disabled={saving}
            onClick={() => void save(current.filter((id) => id !== p.id))}
          >
            ×
          </button>
        </DepRow>
      ))}
      {/* iPhone の数字キーボードには改行キーが無いので、追加のボタンを置く(Enter でしか追加できなかった) */}
      <div className="subtask-add deps-add">
        <input
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          placeholder="+ 前提を番号で追加(例: 22)"
          inputMode="numeric"
          enterKeyHint="done"
          disabled={saving}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) void add();
          }}
        />
        <button type="button" className="btn small deps-add-btn" disabled={saving || !ref.trim()} onClick={() => void add()}>
          追加
        </button>
        {error && (
          <div className="question-notice" role="alert">
            {error}
          </div>
        )}
      </div>
      {deps.dependents.length > 0 && (
        <>
          <div className="section-heading deps-sub">このタスクを待っている({deps.dependents.length})</div>
          {deps.dependents.map((d) => (
            <DepRow key={d.id} t={d} />
          ))}
        </>
      )}
    </div>
  );
}

function DepRow({ t, children }: { t: DepTask; children?: React.ReactNode }) {
  return (
    <div className={`subtask-row dep-row ${t.resolved ? "done" : ""}`}>
      <span className="dep-mark" aria-hidden>
        {t.resolved ? "✓" : "⏳"}
      </span>
      {t.seq !== null && <span className="task-id">#{t.seq}</span>}
      <button className="subtask-title subtask-open" title="開く" onClick={() => openTask(t.id)}>
        {t.title}
      </button>
      <span className="dep-status">{STATUS_LABELS[t.status] ?? t.status}</span>
      {children}
    </div>
  );
}
