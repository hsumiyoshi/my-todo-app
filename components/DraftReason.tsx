"use client";

import { useEffect, useState } from "react";
import { fetchWithTimeout, showToast } from "./taskActions";
import { useSecretaryName } from "./secretaryName";

/**
 * 秘書の案と違う返事に、一言の訳を添える欄(#1439)。
 *
 * - AI の質問と報告に、秘書の下書きと違う返事をした時だけ出す(サーバーが返事に differedDraft を付けた時)。案どおりの返事には出さない
 * - 書くかは人間が決める。空のまま閉じてよい。書くと、秘書の決まり(あなたの言葉)になり、その返事への「決め手は何ですか」の質問は作らない
 * - 返事は、AI の画面・質問箱・タスクの窓のどこでも送れる。「完了にする」で窓が閉じる事もあるので、欄はどの画面でも同じ所(画面の上)に出す
 */

/** サーバーの上限(lib/clone/reason.ts の DRAFT_REASON_MAX)と同じ */
export const DRAFT_REASON_MAX = 120;
/** 何も書かずに置いておくと、この時間で閉じる(書かなくてよい欄なので、出しっぱなしにしない) */
export const DRAFT_REASON_IDLE_MS = 90_000;
/** 一度に待たせる数。返事を続けて送った時は、古い物から1つずつ出す */
const QUEUE_MAX = 3;

const EVENT = "todo:draft-reason";

export interface DraftReasonSpec {
  draftId: number;
  seq?: number | null;
}

/** 返事の結果を見て、秘書の案と違う返事だった時だけ欄を出す。返事の形が違う時は何もしない */
export function askDraftReason(data: unknown, seq?: number | null): void {
  const id = data && typeof data === "object" ? (data as { differedDraft?: unknown }).differedDraft : undefined;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0 || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<DraftReasonSpec>(EVENT, { detail: { draftId: id, seq } }));
}

export default function DraftReasonHost() {
  const name = useSecretaryName();
  const [queue, setQueue] = useState<DraftReasonSpec[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [focused, setFocused] = useState(false);
  const current = queue[0];

  useEffect(() => {
    const on = (e: Event) => {
      const spec = (e as CustomEvent<DraftReasonSpec>).detail;
      setQueue((q) => (q.some((x) => x.draftId === spec.draftId) ? q : [...q, spec].slice(-QUEUE_MAX)));
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);

  const next = () => {
    setQueue((q) => q.slice(1));
    setText("");
    setError("");
  };

  // 何も書かず、欄にも触れていなければ、しばらくで閉じる
  useEffect(() => {
    if (!current || text.trim() || focused || busy) return;
    const t = setTimeout(next, DRAFT_REASON_IDLE_MS);
    return () => clearTimeout(t);
  }, [current?.draftId, text, focused, busy]);

  if (!current) return null;

  const save = async () => {
    const reason = text.trim();
    if (!reason || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetchWithTimeout(`/api/clone/drafts/${current.draftId}/reason`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setError(data?.error ?? "残せませんでした");
        return;
      }
      showToast({ text: `訳を残しました。${name}が次から読みます` });
      next();
    } catch {
      setError("通信できず残せませんでした。もう一度押してください");
    } finally {
      setBusy(false);
    }
  };

  const left = DRAFT_REASON_MAX - text.trim().length;
  return (
    <div className="draft-reason" role="dialog" aria-label={`${name}の案と違う返事の訳`} data-draft={current.draftId}>
      <div className="draft-reason-head">
        <span className="draft-reason-title">
          {current.seq ? `#${current.seq} は、` : ""}
          {name}の案と違う返事でした
        </span>
        <button type="button" className="toast-close" aria-label="書かずに閉じる" onClick={next}>
          ×
        </button>
      </div>
      <div className="draft-reason-sub">なぜ、そうしましたか。一言書くと、{name}が次から読みます。書かずに閉じてもかまいません</div>
      <form
        className="draft-reason-row"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          className="draft-reason-input"
          value={text}
          maxLength={DRAFT_REASON_MAX}
          placeholder="例: 締切のある物を先にしたい"
          aria-label="訳(一言)"
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          disabled={busy}
        />
        <button type="submit" className="btn small primary" disabled={busy || !text.trim() || left < 0}>
          残す
        </button>
      </form>
      {error && (
        <div className="draft-reason-error" role="alert">
          {error}
        </div>
      )}
      {queue.length > 1 && <div className="draft-reason-more">ほかに {queue.length - 1}件、案と違う返事があります</div>}
    </div>
  );
}
