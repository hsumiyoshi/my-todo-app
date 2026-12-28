"use client";

import { useCallback, useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { showToast } from "./taskActions";
import { useLayer } from "./useLayer";
import type { ApiTask } from "./types";

/**
 * 一覧で選んだタスクをまとめる(#397)。タスク一覧と、今日の始めの「全体を見渡す」で使う。
 * 同じ物は1つにし(lib/merge.ts の mergeTasks)、関連する物は計画として束ねる(bundleTasks)。
 * 済み・Archive・判断待ち・AI担当は選べない(台帳も断る)
 */

/** 選べるタスクか */
export function canPick(t: Pick<ApiTask, "status" | "assigneeType">): boolean {
  return !["done", "archived", "waiting"].includes(t.status) && t.assigneeType !== "ai";
}

/** 選ぶ状態(選んでいる間は、行を押すと開かずに選ぶ) */
export function usePick() {
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const toggle = useCallback((id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])), []);
  const stop = useCallback(() => {
    setPicking(false);
    setPicked([]);
  }, []);
  return { picking, start: () => setPicking(true), stop, picked, toggle };
}

/** 選ぶのを始める・やめるボタン */
export function PickToggle({ picking, onStart, onStop }: { picking: boolean; onStart: () => void; onStop: () => void }) {
  return (
    <button className={`link-btn merge-toggle ${picking ? "on" : ""}`} onClick={picking ? onStop : onStart}>
      {picking ? "選ぶのをやめる" : "まとめる物を選ぶ"}
    </button>
  );
}

/** 行の頭のチェック。選べない行は理由を出す */
export function PickBox({ task, picked, onToggle }: { task: ApiTask; picked: boolean; onToggle: () => void }) {
  const ok = canPick(task);
  return (
    <input
      type="checkbox"
      className="merge-check"
      checked={picked}
      disabled={!ok}
      title={ok ? "まとめる物に選ぶ" : "済み・判断待ち・AI担当の物は選べません"}
      aria-label={`#${task.seq} をまとめる物に選ぶ`}
      onClick={(e) => e.stopPropagation()}
      onChange={onToggle}
    />
  );
}

interface Plan {
  kind: string;
  title: string;
  parentId: string | null;
  parentSeq: number | null;
}

/** 選んだ数と「まとめる」を出す、画面下の帯。押すと、まとめ方を選ぶ窓を開く */
export function MergeBar({ tasks, picked, onDone, className = "merge-bar" }: { tasks: ApiTask[]; picked: string[]; onDone: () => void; className?: string }) {
  const [open, setOpen] = useState(false);
  const selected = picked.map((id) => tasks.find((t) => t.id === id)).filter((t): t is ApiTask => !!t);
  return (
    <>
      <div className={className} role="region" aria-label="まとめる">
        <span>{selected.length}件を選んでいます</span>
        <button className="btn primary" disabled={selected.length === 0} onClick={() => setOpen(true)}>
          まとめる
        </button>
      </div>
      {open && (
        <MergeDialog
          selected={selected}
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            onDone();
          }}
        />
      )}
    </>
  );
}

function MergeDialog({ selected, onClose, onDone }: { selected: ApiTask[]; onClose: () => void; onDone: () => void }) {
  const isTop = useLayer(true);
  const [mode, setMode] = useState<"same" | "bundle">(selected.length >= 2 ? "same" : "bundle");
  // 残す1件は、先に作った物(番号の小さい物)を初めに選んでおく
  const [keepId, setKeepId] = useState(() => [...selected].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))[0]?.id ?? "");
  const [target, setTarget] = useState<"new" | string>("new");
  const [title, setTitle] = useState("");
  const [plans, setPlans] = useState<Plan[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTop()) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isTop, onClose]);
  // 入れられる計画は、走っている計画のうち親タスクの物(【名前】の計画は題名を書き換えることになるので出さない)
  useEffect(() => {
    void fetch("/api/plans")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setPlans(((d?.plans ?? []) as Plan[]).filter((p) => p.kind === "parent" && p.parentId && !selected.some((t) => t.id === p.parentId))))
      .catch(() => {});
  }, [selected]);

  const keep = selected.find((t) => t.id === keepId);
  const others = selected.filter((t) => t.id !== keepId);
  const earliestDue = selected.map((t) => t.dueDate).filter((d): d is string => !!d).sort()[0];

  const submit = async () => {
    setBusy(true);
    setError("");
    const ids = selected.map((t) => t.id);
    const body = mode === "same" ? { keepId, ids } : target === "new" ? { ids, title } : { ids, parentId: target };
    const res = await fetch(`/api/tasks/${mode === "same" ? "merge" : "bundle"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { error?: string; parent?: { seq: number; title: string } } | null;
    setBusy(false);
    if (!res?.ok) return setError(data?.error ?? "まとめられませんでした。電波を確かめてください");
    showToast({
      id: "merge",
      text:
        mode === "same"
          ? `#${keep?.seq} に${others.length}件を統合しました`
          : `${selected.length}件を計画「${data?.parent?.title ?? title}」に束ねました`,
    });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    onDone();
  };

  return (
    <div className="qad-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="qad-card merge-dialog" role="dialog" aria-label="まとめ方を選ぶ">
        <div className="qad-head">
          <span>{selected.length}件をまとめる</span>
        </div>
        <div className="merge-modes" role="radiogroup" aria-label="まとめ方">
          <button
            role="radio"
            aria-checked={mode === "same"}
            className={`chip-btn ${mode === "same" ? "on" : ""}`}
            disabled={selected.length < 2}
            onClick={() => setMode("same")}
          >
            同じ物として1つにする
          </button>
          <button role="radio" aria-checked={mode === "bundle"} className={`chip-btn ${mode === "bundle" ? "on" : ""}`} onClick={() => setMode("bundle")}>
            計画として束ねる
          </button>
        </div>
        {mode === "same" ? (
          <>
            <p className="merge-note">残す1件を選びます。ほかの説明・タグ・リンクを写し、締切は早い方{earliestDue ? `(${earliestDue})` : ""}にします。ほかは「#N に統合」と書いて Archive します。</p>
            <ul className="merge-list">
              {selected.map((t) => (
                <li key={t.id}>
                  <label>
                    <input type="radio" name="merge-keep" checked={keepId === t.id} onChange={() => setKeepId(t.id)} />
                    #{t.seq} {t.title}
                  </label>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p className="merge-note">選んだ物を、計画の中のタスク(子タスク)にします。どのタスクも残ります。</p>
            <ul className="merge-list">
              <li>
                <label>
                  <input type="radio" name="merge-target" checked={target === "new"} onChange={() => setTarget("new")} />
                  新しい計画
                </label>
                {target === "new" && (
                  <input className="merge-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="計画の名前(例: 引っ越し)" maxLength={200} autoFocus />
                )}
              </li>
              {plans.map((p) => (
                <li key={p.parentId}>
                  <label>
                    <input type="radio" name="merge-target" checked={target === p.parentId} onChange={() => setTarget(p.parentId!)} />
                    #{p.parentSeq} {p.title}
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
        {error && (
          <p className="merge-error" role="alert">
            {error}
          </p>
        )}
        <div className="merge-actions">
          <button className="btn primary" disabled={busy || (mode === "bundle" && target === "new" && !title.trim())} onClick={() => void submit()}>
            {busy ? "まとめています…" : mode === "same" ? "1つにする" : "束ねる"}
          </button>
          <button className="btn" onClick={onClose} disabled={busy}>
            やめる
          </button>
        </div>
      </div>
    </div>
  );
}
