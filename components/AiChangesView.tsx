"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";
import { REFRESH_EVENT } from "./QuickAdd";
import { useSecretaryName } from "./secretaryName";

/** サーバーの AiChangeItem と同じ形(lib/aiChanges.ts) */
interface AiChange {
  key: string;
  /** clone_answer は、クローン(#1261 の段3)が人間の代わりに質問に答えた物 */
  kind: "task_add" | "task_change" | "task_delete" | "note_add" | "note_delete" | "clone_answer";
  at: string;
  actor: string;
  actorLabel: string;
  taskId?: string;
  seq?: number | null;
  title: string;
  noteId?: number;
  date?: string;
  source?: { conversationId: number; date: string; title: string };
  seenAt: string | null;
  note: string | null;
  text: string;
  beforeUnknown?: true;
  gone?: true;
}

const NOTE_MAX = 300;
const pad = (n: number) => String(n).padStart(2, "0");
/** 今日なら時刻だけ、ほかは月/日 と時刻 */
function when(iso: string): string {
  const d = new Date(iso);
  const hm = `${d.getHours()}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/**
 * AI が変えた物(#1227)。AI が人間のタスクと日の注記に、足した・変えた・消した物を新しい順に並べる。
 * 行ごとに「見た」「直す」「消す」「AI に一言」。一言は、その AI が次の作業の前に読む(覚え書き)
 */
export default function AiChangesView() {
  // 秘書の呼び名(#1371)。秘書が代わりに答えた質問も並ぶ
  const secretary = useSecretaryName();
  const router = useRouter();
  const [items, setItems] = useState<AiChange[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [unseen, setUnseen] = useState(0);
  // 消す前の確かめを出している行と、一言を書いている行
  const [confirming, setConfirming] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchWithTimeout(`/api/ai-changes${showAll ? "?all=1" : ""}`);
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { items: AiChange[]; unseen: number };
      setItems(data.items);
      setUnseen(data.unseen);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [showAll, router]);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(REFRESH_EVENT, on);
    return () => window.removeEventListener(REFRESH_EVENT, on);
  }, [load]);

  const post = async (url: string, body: unknown): Promise<boolean> => {
    try {
      const res = await fetchWithTimeout(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        showToast({ text: `保存できませんでした: ${jaError(err?.error ?? String(res.status))}`, tone: "error" });
        return false;
      }
      return true;
    } catch {
      showToast({ text: "つながらないため保存できませんでした。電波の良い所でもう一度押してください", tone: "error" });
      return false;
    }
  };

  const markSeen = async (keys: string[]) => {
    if (keys.length === 0) return;
    setBusy(keys.length === 1 ? keys[0] : "all");
    const ok = await post("/api/ai-changes/seen", { keys });
    setBusy(null);
    if (ok) await load();
  };

  const saveNote = async (it: AiChange, text: string) => {
    setBusy(it.key);
    const ok = await post("/api/ai-changes/note", { key: it.key, text });
    setBusy(null);
    if (!ok) return;
    setEditing(null);
    showToast({ text: text.trim() ? `${it.actorLabel}が次に読みます` : "一言を消しました。AI はもう読みません" });
    await load();
  };

  /** 消す: タスクは人間の削除(DELETE /api/tasks/:id)、注記は注記の削除。消したら「見た」にする */
  const remove = async (it: AiChange) => {
    const url = it.kind === "note_add" ? `/api/days/${it.noteId}` : `/api/tasks/${it.taskId}`;
    setBusy(it.key);
    try {
      const res = await fetchWithTimeout(url, { method: "DELETE" });
      // 404 は既に消えている(別の端末や AI が消した)
      if (!res.ok && res.status !== 404) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        showToast({ text: `消せませんでした: ${jaError(err?.error ?? String(res.status))}`, tone: "error" });
        return;
      }
    } catch {
      showToast({ text: "つながらないため消せませんでした。電波の良い所でもう一度押してください", tone: "error" });
      return;
    } finally {
      setBusy(null);
      setConfirming(null);
    }
    showToast({ text: it.kind === "note_add" ? "注記を消しました" : "タスクを消しました" });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    await markSeen([it.key]);
  };

  const fix = (it: AiChange) => {
    if (it.noteId !== undefined && it.date) router.push(`/timeline?date=${it.date}`);
    else if (it.taskId) openTask(it.taskId);
  };

  // クローンの答え(#1261)は取り消せない。「直す」でタスクを開き、コメントで直す
  const canFix = (it: AiChange) => !it.gone && (it.kind === "task_add" || it.kind === "task_change" || it.kind === "note_add" || it.kind === "clone_answer");
  // 消せるのは AI が足した物だけ。変えただけのタスクは、あなたのタスクなので消さない(直すで戻す)
  const canDelete = (it: AiChange) => !it.gone && (it.kind === "task_add" || it.kind === "note_add");
  const unseenKeys = (items ?? []).filter((i) => !i.seenAt).map((i) => i.key);

  return (
    <div className="aic-page">
      <div className="page-header">
        <h1 className="view-title">AI が変えた物</h1>
        <div className="header-tools">
          <button type="button" className="btn small" aria-pressed={showAll} onClick={() => setShowAll((v) => !v)}>
            見た物も出す
          </button>
        </div>
      </div>
      <p className="aic-lead">
        AI があなたのタスクと日の注記に、足した・変えた・消した物です。{secretary}が代わりに答えた質問も並びます。「AI に一言」に書くと、その AI が次の作業の前に読みます。
        <Link href="/ai" className="link-btn">
          AI の画面へ
        </Link>
      </p>
      {failed && (
        <div className="ai-stale" role="status">
          読み込めませんでした
          <button type="button" className="btn small" onClick={() => void load()}>
            読み直す
          </button>
        </div>
      )}
      {!items ? (
        !failed && <div className="empty">読み込み中…</div>
      ) : items.length === 0 ? (
        <div className="empty">{showAll ? "AI が変えた物はありません" : "見ていない物はありません"}</div>
      ) : (
        <>
          {!showAll && unseenKeys.length > 1 && (
            <div className="aic-bulk">
              <span>見ていない物 {unseen}件</span>
              <button type="button" className="btn small" disabled={busy === "all"} onClick={() => void markSeen(unseenKeys)}>
                ここに出ている物を全部見た
              </button>
            </div>
          )}
          <ul className="aic-list" aria-label="AI が変えた物">
            {items.map((it) => (
              <li key={it.key} className={`aic-row${it.seenAt ? " seen" : ""}`} data-key={it.key}>
                <div className="aic-meta">
                  <time dateTime={it.at}>{when(it.at)}</time>
                  <span className="aic-who">{it.actorLabel}</span>
                  {it.seenAt && <span className="aic-seen">見た</span>}
                </div>
                <div className="aic-text">{it.text}</div>
                {it.beforeUnknown && <div className="aic-sub">変える前は記録が無い</div>}
                {it.gone && <div className="aic-sub">{it.noteId !== undefined ? "この注記はもう無い" : "このタスクはもう無い"}</div>}
                {it.source && (
                  <div className="aic-sub">
                    <Link href={`/voice#voice-${it.source.conversationId}`} className="aic-source">
                      元: {md(it.source.date)} の会話『{it.source.title}』
                    </Link>
                  </div>
                )}
                {it.note && editing !== it.key && (
                  <div className="aic-note">
                    <span className="aic-note-label">AI への一言</span>
                    <span className="aic-note-text">{it.note}</span>
                    <button type="button" className="link-btn" disabled={busy === it.key} onClick={() => void saveNote(it, "")}>
                      一言を消す
                    </button>
                  </div>
                )}
                {editing === it.key ? (
                  <div className="aic-edit">
                    <textarea
                      className="aic-textarea"
                      aria-label={`${it.actorLabel}への一言`}
                      maxLength={NOTE_MAX}
                      rows={3}
                      value={draft}
                      placeholder="例: 会話で出ただけの予定は、足す前に聞いてください"
                      onChange={(e) => setDraft(e.target.value)}
                    />
                    <div className="aic-actions">
                      <span className="aic-count">
                        {draft.length}/{NOTE_MAX}
                      </span>
                      <button type="button" className="btn small primary" disabled={busy === it.key || !draft.trim()} onClick={() => void saveNote(it, draft)}>
                        保存
                      </button>
                      <button type="button" className="btn small" onClick={() => setEditing(null)}>
                        やめる
                      </button>
                    </div>
                  </div>
                ) : confirming === it.key ? (
                  <div className="aic-actions aic-confirm" role="group" aria-label="消す前の確かめ">
                    <span>{it.kind === "note_add" ? "この注記を消しますか" : "このタスクを消しますか"}</span>
                    <button type="button" className="btn small danger" disabled={busy === it.key} onClick={() => void remove(it)}>
                      消す
                    </button>
                    <button type="button" className="btn small" onClick={() => setConfirming(null)}>
                      やめる
                    </button>
                  </div>
                ) : (
                  <div className="aic-actions">
                    {!it.seenAt && (
                      <button type="button" className="btn small" disabled={busy === it.key} onClick={() => void markSeen([it.key])}>
                        見た
                      </button>
                    )}
                    {canFix(it) && (
                      <button type="button" className="btn small" onClick={() => fix(it)}>
                        直す
                      </button>
                    )}
                    {canDelete(it) && (
                      <button type="button" className="btn small" onClick={() => setConfirming(it.key)}>
                        消す
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => {
                        setDraft(it.note ?? "");
                        setEditing(it.key);
                      }}
                    >
                      AI に一言
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
