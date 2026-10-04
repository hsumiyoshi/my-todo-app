"use client";

import AttentionBell from "./AttentionBell";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import CommentBody from "./CommentBody";
import { REFRESH_EVENT } from "./QuickAdd";
import { showToast } from "./taskActions";
import { actorInfo, type ApiTask } from "./types";
import { fmtLong, todayLocal } from "./dates";
import { useKeyboardInset } from "./useKeyboardInset";

type Action = "today" | "todo" | "backlog" | "ai" | "waiting" | "done" | "archive";

const ACTIONS: { key: string; action: Action; label: string; primary?: boolean; danger?: boolean }[] = [
  { key: "1", action: "today", label: "今日やる", primary: true },
  { key: "2", action: "todo", label: "いつでも" },
  { key: "3", action: "backlog", label: "Backlog" },
  { key: "4", action: "ai", label: "AIへ" },
  { key: "5", action: "waiting", label: "他者待ち" },
  { key: "6", action: "done", label: "済んだ" },
  { key: "7", action: "archive", label: "Archive", danger: true },
];

/**
 * Inbox整理: 1件ずつ「次の行動」を決めて振り分ける(GTDの処理ステップ)。
 * タイトルは次の行動が分かる形にその場で書き直せる。2分で終わる物はやって「済んだ」
 */
export default function InboxProcess() {
  const router = useRouter();
  useKeyboardInset();
  const [queue, setQueue] = useState<ApiTask[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [done, setDone] = useState(0);
  const [title, setTitle] = useState("");
  const [acceptance, setAcceptance] = useState("");
  const [waitingFor, setWaitingFor] = useState("");
  const [busy, setBusy] = useState(false);
  // 週次レビューから来た時の戻り先(?return=/weekly?step=1)。同一サイト内のパスだけ受け付ける
  const [returnTo, setReturnTo] = useState<string | null>(null);
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get("return");
    if (r && r.startsWith("/") && !r.startsWith("//")) setReturnTo(r);
  }, []);

  const load = useCallback(async () => {
    const res = await fetch("/api/tasks?status=inbox");
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    if (!res.ok) return;
    const tasks = (await res.json()).tasks as ApiTask[];
    // 入れた順(古い順)に裁く
    tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    setQueue(tasks);
    setIdx(0);
  }, [router]);

  useEffect(() => {
    load();
  }, [load]);

  const current = queue?.[idx] ?? null;

  useEffect(() => {
    setTitle(current?.title ?? "");
    setAcceptance(current?.acceptance ?? "");
    setWaitingFor(current?.waitingFor ?? "");
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (action: Action | "skip") => {
    if (!current || busy) return;
    if (action === "skip") {
      setIdx((v) => v + 1);
      return;
    }
    const patch: Record<string, unknown> = {};
    if (title.trim() && title.trim() !== current.title) patch.title = title.trim();
    if (acceptance.trim() !== (current.acceptance ?? "")) patch.acceptance = acceptance.trim();
    switch (action) {
      case "today":
        Object.assign(patch, { status: "todo", scheduledDate: todayLocal() });
        break;
      case "todo":
        // 日付なしのTodo = いつでも着手できる次の行動(ホームの「いつでも」に出る)
        patch.status = "todo";
        break;
      case "backlog":
        // 予定日が残ると浮上処理ですぐTodoへ戻ってしまう。寝かせる時は日付を外す(週次の「Backlogへ」と同じ)
        Object.assign(patch, { status: "backlog", scheduledDate: null });
        break;
      case "ai":
        // 受け入れ条件は任意。書いてあれば作業指示書に載る
        Object.assign(patch, { status: "todo", assigneeType: "ai" });
        break;
      case "waiting":
        if (!waitingFor.trim()) {
          showToast({ text: "他者待ちにするには「誰の何を待つか」を書いてください", tone: "error" });
          return;
        }
        Object.assign(patch, { status: "waiting_ext", waitingFor: waitingFor.trim() });
        break;
      case "done":
        patch.status = "done";
        break;
      case "archive":
        patch.status = "archived";
        break;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/tasks/${current.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`;
        showToast({ text: `#${current.seq} を振り分けられませんでした: ${err}`, tone: "error" });
        return;
      }
      setDone((v) => v + 1);
      setIdx((v) => v + 1);
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    } catch {
      showToast({ text: "オフラインのため振り分けできませんでした", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const hit = ACTIONS.find((a) => a.key === e.key);
      if (hit) {
        e.preventDefault();
        act(hit.action);
      } else if (e.key === "s") {
        e.preventDefault();
        act("skip");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, title, acceptance, waitingFor, busy]);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">Inbox整理</h1>
        <div className="header-tools">
          {queue && queue.length > 0 && current && (
            <span className="weekly-progress">
              {idx + 1} / {queue.length}
            </span>
          )}
          <AttentionBell />
        </div>
      </div>
      {queue === null ? (
        <div className="empty">読み込み中…</div>
      ) : !current ? (
        <div className="empty">
          {queue.length === 0 ? "Inboxは空です 🎉" : `Inboxゼロ 🎉(${done}件を振り分けました)`}
          <div style={{ marginTop: 12, display: "flex", gap: 8, justifyContent: "center" }}>
            {returnTo && (
              <button className="btn primary" onClick={() => router.push(returnTo)}>
                週次レビューに戻る
              </button>
            )}
            <button className="btn" onClick={() => router.push("/")}>
              ホライズンへ
            </button>
          </div>
        </div>
      ) : (
        <div className="weekly-card process-card">
          <p className="process-hint">次の行動が分かる書き方に直してから振り分ける。2分で済むなら今やって「済んだ」</p>
          <div className="process-title-row">
            <span className="task-id">#{current.seq}</span>
            <input
              className="process-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-label="タイトル"
            />
          </div>
          {current.description && (
            <div className="weekly-desc">
              <CommentBody text={current.description} />
            </div>
          )}
          <div className="weekly-meta">
            {current.scheduledDate && <span>予定 {fmtLong(current.scheduledDate)}</span>}
            {current.dueDate && <span>締切 {fmtLong(current.dueDate)}</span>}
            {current.tags.map((t) => (
              <span key={t} className="chip">
                #{t}
              </span>
            ))}
            <span className="weekly-age">
              追加: {fmtLong(current.createdAt.slice(0, 10))}・{actorInfo(current.createdBy).label}
            </span>
          </div>
          <div className="process-fields">
            <label>
              <span>他者待ちの相手・内容(他者待ちにする時)</span>
              <input
                value={waitingFor}
                onChange={(e) => setWaitingFor(e.target.value)}
                placeholder="例: 税理士から決算資料"
              />
            </label>
            <label>
              <span>受け入れ条件(AIへ渡す時・任意)</span>
              <textarea
                value={acceptance}
                onChange={(e) => setAcceptance(e.target.value)}
                rows={2}
                placeholder="例: テストが通り、スマホ幅で表示が崩れないこと"
              />
            </label>
          </div>
          <div className="weekly-actions process-actions">
            {ACTIONS.map((a) => (
              <button
                key={a.action}
                className={`btn ${a.primary ? "primary" : ""} ${a.danger ? "danger" : ""}`}
                disabled={busy}
                onClick={() => act(a.action)}
              >
                <span className="keycap">{a.key}</span> {a.label}
              </button>
            ))}
            <button className="btn ghost" disabled={busy} onClick={() => act("skip")}>
              <span className="keycap">S</span> 後で
            </button>
          </div>
        </div>
      )}
    </>
  );
}
