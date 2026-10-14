"use client";

import { shortcutKey } from "./keys";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import AutoTextarea from "./AutoTextarea";
import CommentBody from "./CommentBody";
import AttentionBell from "./AttentionBell";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, isModalOpen, OFFLINE_LOADING, showToast } from "./taskActions";
import TaskModal from "./TaskModal";
import { revealAboveBar } from "./useKeyboardInset";
import { usePolling } from "./usePolling";
import { actorInfo, type ApiActivity, type ApiTask } from "./types";

/** 検収キュー: AIが完了にしたタスクを受け入れ条件と完了報告を見比べて承認/差し戻し */
export default function ReviewView() {
  const router = useRouter();
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  // 自動承認(繰り返し・受け入れ条件ありのAIタスク)。折りたたんで見せ、必要なら差し戻す
  const [autoApproved, setAutoApproved] = useState<ApiTask[]>([]);
  const [autoOpen, setAutoOpen] = useState(false);
  const [reports, setReports] = useState<Record<string, ApiActivity | null>>({});
  const [lastRejects, setLastRejects] = useState<Record<string, string | null>>({});
  const [viewing, setViewing] = useState<ApiTask | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  // 差し戻し理由の入力中カード(prompt()ではなくインラインの複数行入力)
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  // 連打ガード(stale closure対策でrefに持つ)
  const busyRef = useRef(false);
  /** 承認・差し戻しの後、次のカードの操作ボタンをトーストより上に出す */
  const revealNext = useRef(false);
  useEffect(() => {
    if (!revealNext.current || !tasks) return;
    revealNext.current = false;
    const next = document.querySelector<HTMLElement>(".review-card.first .review-actions");
    if (next) requestAnimationFrame(() => revealAboveBar(next, ".app-toasts:not(.top)", 16));
  }, [tasks]);
  const lastActionAt = useRef(0);

  // 電波が無いと fetch が失敗する。「読み込み中…」のまま止めず、取れなかったことを出す
  const [offline, setOffline] = useState(false);
  const load = useCallback(async () => {
    let res: Response;
    try {
      res = await fetch("/api/review");
    } catch {
      setOffline(true);
      return;
    }
    setOffline(false);
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    if (!res.ok) return;
    const body = await res.json();
    const list: ApiTask[] = body.tasks;
    setTasks(list);
    setAutoApproved(body.autoApproved ?? []);
    // 各タスクの最後のAIコメント(完了報告)を取る
    const entries = await Promise.all(
      list.map(async (t) => {
        try {
          const r = await fetch(`/api/tasks/${t.id}`);
          if (!r.ok) return [t.id, null] as const;
          const activity: ApiActivity[] = (await r.json()).activity;
          // 完了報告(種類 report のコメント)を優先する。完了後の補足コメントで報告が隠れないように。
          // 判定は種類で行い、本文の絵文字は見ない(6回目に kind を入れた。古い記録は移行で種類が付いている)
          const aiComments = activity.filter((a) => a.action === "comment" && a.actor.startsWith("ai:"));
          const kindOf = (a: ApiActivity) => {
            try {
              return String(JSON.parse(a.detail ?? "{}").kind ?? "");
            } catch {
              return "";
            }
          };
          const isReport = (a: ApiActivity) => kindOf(a) === "report";
          const report = aiComments.find(isReport) ?? aiComments[0] ?? null;
          // やり直しの検収では、前回の差し戻し理由と見比べたい(activity は新しい順)
          const lastReject = activity.find((a) => a.action === "comment" && kindOf(a) === "reject");
          let rejectText: string | null = null;
          try {
            rejectText = lastReject
              ? String(JSON.parse(lastReject.detail ?? "{}").text ?? "")
                  .replace(/^🔙 差し戻し:\s*/, "")
                  .split("\n")[0]
              : null;
          } catch {
            rejectText = null;
          }
          return [t.id, report, rejectText] as const;
        } catch {
          return [t.id, null, null] as const;
        }
      })
    );
    setReports(Object.fromEntries(entries.map(([id, r]) => [id, r])));
    setLastRejects(Object.fromEntries(entries.map(([id, , why]) => [id, why ?? null])));
  }, [router]);

  useEffect(() => {
    load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);

  usePolling(load);

  const approve = async (task: ApiTask) => {
    // 連打・処理中・直後500msは受け付けない(見ていない次のカードの誤承認防止)
    const now = Date.now();
    if (busyRef.current || now - lastActionAt.current < 500) return;
    busyRef.current = true;
    lastActionAt.current = now;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetchWithTimeout(`/api/review/${task.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      });
      if (!res.ok) {
        setNotice((await res.json().catch(() => null))?.error ?? "承認に失敗しました");
      } else {
        revealNext.current = true;
        // 誤承認(特に a キーの連打)を戻せるようにする
        showToast({
          id: "review",
          text: `#${task.seq} を承認しました`,
          action: {
            label: "取り消す",
            run: async () => {
              let timedOut = false;
              const r = await fetchWithTimeout(`/api/review/${task.id}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "undo" }),
              }).catch((err) => {
                timedOut = err instanceof DOMException && err.name === "AbortError";
                return null;
              });
              if (!r) {
                // 打ち切りは届いているかもしれない。一覧を読み直して確かめてもらう
                showToast({
                  text: timedOut
                    ? "応答がありません。取り消しが届いたか、一覧を読み直しました"
                    : "通信できず取り消せませんでした。つながってから、タスクの詳細の「検収済み」から戻せます",
                  tone: "error",
                });
                void load();
              } else if (!r.ok) {
                showToast({ text: (await r.json().catch(() => null))?.error ?? "取り消せませんでした", tone: "error" });
              }
              window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
            },
          },
        });
      }
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    } catch {
      // 電波が無いと fetch が投げる。無反応にせず、押し直せることを伝える
      showToast({ text: "オフラインのため承認できませんでした。つながってから押し直してください", tone: "error" });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const submitReject = async (task: ApiTask) => {
    if (busyRef.current) return;
    busyRef.current = true;
    lastActionAt.current = Date.now();
    setBusy(true);
    setNotice("");
    try {
      const res = await fetchWithTimeout(`/api/review/${task.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reject", reason: rejectReason }),
      });
      if (!res.ok) {
        setNotice((await res.json().catch(() => null))?.error ?? "差し戻しに失敗しました");
      } else {
        setRejectingId(null);
        setRejectReason("");
        revealNext.current = true;
        showToast({ id: "review", text: `#${task.seq} を差し戻しました。理由は次のAIセッションに渡ります` });
      }
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    } catch {
      // 書いた理由は入力欄に残したまま(押し直せば送れる)
      showToast({ text: "オフラインのため差し戻せませんでした。理由は残してあります。つながってから押し直してください", tone: "error" });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // キーボード: a=先頭を承認 r=先頭の差し戻しフォームを開く
  const tasksRef = useRef<ApiTask[] | null>(null);
  tasksRef.current = tasks;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // モーダルを開いている間は、裏の画面のキー操作を止める(一番上の層だけがキーを受ける)
      if (isModalOpen()) return;
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const first = tasksRef.current?.[0];
      if (!first) return;
      const key = shortcutKey(e);
      if (key === "a") {
        e.preventDefault();
        approve(first);
      } else if (key === "r") {
        e.preventDefault();
        setRejectingId(first.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">検収</h1>
        <div className="header-tools">
          <AttentionBell />
          <span className="review-hint">
            <span className="keycap">A</span> 承認 <span className="keycap">R</span> 差し戻し(先頭)
          </span>
        </div>
      </div>
      {notice && <div className="review-notice">{notice}</div>}
      {tasks === null ? (
        <div className="empty">{offline ? OFFLINE_LOADING : "読み込み中…"}</div>
      ) : tasks.length === 0 ? (
        <div className="empty">検収待ちはありません 🎉</div>
      ) : (
        tasks.map((task, i) => {
          const report = reports[task.id];
          return (
            <div key={task.id} className={`review-card ${i === 0 ? "first" : ""}`}>
              <button className="review-title" onClick={() => setViewing(task)}>
                <span className="task-id">#{task.seq}</span> {task.title}
                {task.completedBy && (
                  <span className={`actor-badge ${actorInfo(task.completedBy).kind}`} title={task.completedBy ?? undefined}>
                    {actorInfo(task.completedBy).label}
                  </span>
                )}
                {task.completedAt && (
                  <span className="comment-time">
                    {new Date(task.completedAt).toLocaleString("ja-JP", {
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}{" "}
                    完了
                  </span>
                )}
                {task.completedAt && <WaitBadge since={task.completedAt} />}
              </button>
              <div className="review-columns">
                <div className="review-col">
                  <div className="section-heading">受け入れ条件</div>
                  {task.acceptance ? (
                    <CommentBody text={task.acceptance} />
                  ) : (
                    <div className="review-none">(受け入れ条件なし)</div>
                  )}
                </div>
                <div className="review-col">
                  <div className="section-heading">AIの完了報告</div>
                  {lastRejects[task.id] && (
                    <div className="review-last-reject" title="前回の差し戻し理由">
                      前回の差し戻し: {lastRejects[task.id]}
                    </div>
                  )}
                  {report ? (
                    <CommentBody
                      text={(() => {
                        try {
                          // 見出し「AIの完了報告」と重なるので、本文先頭の「✅ 完了報告」は外す
                          return String(JSON.parse(report.detail ?? "{}").text ?? "").replace(/^✅ 完了報告\n?/, "");
                        } catch {
                          return "";
                        }
                      })()}
                    />
                  ) : (
                    <div className="review-none">(報告コメントなし — 履歴を確認)</div>
                  )}
                </div>
              </div>
              {rejectingId === task.id ? (
                <div className="reject-form">
                  <AutoTextarea
                    autoFocus
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="差し戻し理由(複数行可・AIへのフィードバックとして全文が次のセッションに渡ります)"
                    minHeight={56}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setRejectingId(null);
                        setRejectReason("");
                      }
                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        submitReject(task);
                      }
                    }}
                  />
                  <div className="review-actions">
                    <button
                      className="ghost-btn"
                      onClick={() => {
                        setRejectingId(null);
                        setRejectReason("");
                      }}
                    >
                      キャンセル
                    </button>
                    <button className="btn danger" disabled={busy} onClick={() => submitReject(task)}>
                      差し戻す
                    </button>
                  </div>
                </div>
              ) : (
                <div className="review-actions">
                  <button className="btn approve" disabled={busy} onClick={() => approve(task)}>
                    ✓ 承認
                  </button>
                  <button className="btn danger" disabled={busy} onClick={() => setRejectingId(task.id)}>
                    差し戻し
                  </button>
                </div>
              )}
            </div>
          );
        })
      )}
      {autoApproved.length > 0 && (
        <section className="auto-approved">
          <button className="auto-approved-toggle" onClick={() => setAutoOpen((v) => !v)}>
            {autoOpen ? "▾" : "▸"} 自動承認 {autoApproved.length}件(直近7日・繰り返しで受け入れ条件ありのAIタスク)
          </button>
          {autoOpen &&
            autoApproved.map((task) => (
              <div key={task.id} className="auto-approved-row">
                <button className="review-title" onClick={() => setViewing(task)}>
                  <span className="task-id">#{task.seq}</span> {task.title}
                </button>
                {rejectingId === task.id ? (
                  <div className="reject-form auto-reject">
                    <AutoTextarea
                      autoFocus
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="差し戻し理由(次のセッションに全文が渡ります)"
                      minHeight={48}
                    />
                    <div className="review-actions">
                      <button
                        className="ghost-btn"
                        onClick={() => {
                          setRejectingId(null);
                          setRejectReason("");
                        }}
                      >
                        キャンセル
                      </button>
                      <button className="btn danger" disabled={busy} onClick={() => submitReject(task)}>
                        差し戻す
                      </button>
                    </div>
                  </div>
                ) : (
                  <button className="btn danger" disabled={busy} onClick={() => setRejectingId(task.id)}>
                    差し戻す
                  </button>
                )}
              </div>
            ))}
        </section>
      )}
      {viewing && <TaskModal id={viewing.id} initial={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

/** 完了から何時間待たせているか。24時間を超えたら強調する(検収は人間が律速) */
function WaitBadge({ since }: { since: string }) {
  const hours = (Date.now() - new Date(since).getTime()) / 3600000;
  const label = hours < 1 ? "1時間未満" : hours < 48 ? `${Math.floor(hours)}時間` : `${Math.floor(hours / 24)}日`;
  return <span className={`wait-badge ${hours >= 24 ? "late" : ""}`}>完了から {label}</span>;
}
