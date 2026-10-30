"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import { REFRESH_EVENT } from "./QuickAdd";
import { openTask, showToast } from "./taskActions";
import { KIND_LABELS, KINDS, type Suggestion } from "@/lib/suggest/model";

/**
 * AIのおすすめ(#401)。AIが選んだ、今あるタスクのリマインドと、まだ無いことの提案に1件ずつ答える。
 * 通知から開くことが多いので、理由と次の一歩を1件ずつ読めば答えられるようにする
 */

const BUTTONS: Record<Suggestion["kind"], { action: string; label: string; primary?: boolean }[]> = {
  remind: [
    { action: "today", label: "今日やる", primary: true },
    { action: "later", label: "後で" },
    { action: "dismiss", label: "要らない" },
  ],
  new: [
    { action: "task", label: "タスクにする", primary: true },
    { action: "dismiss", label: "要らない" },
  ],
};

const DONE_TEXT: Record<string, (s: Suggestion, seq?: number | null) => string> = {
  today: (s) => `${s.task?.seq ? `#${s.task.seq}` : s.title} を今日やる物にしました`,
  later: () => "後でにしました。また出すことがあります",
  dismiss: () => "要らないにしました。しばらく出しません",
  task: (_s, seq) => `タスクにしました${seq ? `(#${seq})` : ""}`,
};

export default function SuggestView() {
  const router = useRouter();
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/suggestions").catch(() => null);
    if (res?.status === 401) return router.push("/login");
    if (!res?.ok) return setFailed(true);
    setFailed(false);
    setItems(((await res.json()) as { suggestions: Suggestion[] }).suggestions);
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  const answer = async (s: Suggestion, action: string) => {
    setBusy(s.id);
    const res = await fetch(`/api/suggestions/${s.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { error?: string; task?: { seq: number | null } | null } | null;
    setBusy(null);
    if (!res?.ok) {
      showToast({ text: data?.error ?? "答えを送れませんでした。電波を確かめてください", tone: "error" });
      return;
    }
    showToast({ text: DONE_TEXT[action](s, data?.task?.seq) });
    setItems((prev) => (prev ?? []).filter((x) => x.id !== s.id));
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">AIのおすすめ</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <p className="suggest-intro">AIが、今あるタスクと、繰り返しの間隔・去年の今ごろから選びました。1件ずつ答えてください。</p>
      {failed && (
        <p className="suggest-error" role="alert">
          読み込めませんでした。電波を確かめてください
        </p>
      )}
      {items && items.length === 0 && <p className="empty">今はおすすめがありません。AIが毎日、材料を見て選びます</p>}
      {items &&
        KINDS.map((kind) => {
          const list = items.filter((s) => s.kind === kind);
          if (list.length === 0) return null;
          return (
            <section key={kind} className="suggest-section" aria-label={KIND_LABELS[kind]}>
              <h2 className="suggest-head">{KIND_LABELS[kind]}</h2>
              <ul className="suggest-list">
                {list.map((s) => (
                  <li key={s.id} className={`suggest-item ${kind}`}>
                    <div className="suggest-title">
                      {s.taskId ? (
                        <button type="button" className="link-btn" onClick={() => openTask(s.taskId!)}>
                          {s.task?.seq ? `#${s.task.seq} ` : ""}
                          {s.title}
                        </button>
                      ) : (
                        s.title
                      )}
                      {s.task?.dueDate && <span className="suggest-due">締切 {s.task.dueDate}</span>}
                    </div>
                    <p className="suggest-reason">{s.reason}</p>
                    {s.step && <p className="suggest-step">次の一歩: {s.step}</p>}
                    <div className="suggest-actions">
                      {BUTTONS[kind].map((b) => (
                        <button
                          key={b.action}
                          type="button"
                          className={`btn small ${b.primary ? "primary" : ""}`}
                          disabled={busy === s.id}
                          onClick={() => void answer(s, b.action)}
                        >
                          {b.label}
                        </button>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
    </>
  );
}

/** ホームの1行。答え待ちのおすすめがある時だけ出す */
export function SuggestLink() {
  const [count, setCount] = useState(0);
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/suggestions");
      if (res.ok) setCount(((await res.json()) as { suggestions: Suggestion[] }).suggestions.length);
    } catch {
      // 読めなければ出さない
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);
  if (count === 0) return null;
  return (
    <Link className="suggest-link" href="/suggest">
      AIのおすすめ {count}件 →
    </Link>
  );
}
