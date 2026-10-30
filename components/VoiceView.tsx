"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import { showToast } from "./taskActions";
import { STATE_LABELS, type VoiceConversation, type VoiceSegment } from "@/lib/voice/model";

/**
 * 聞き取り(#398)。Omi アプリから届いた会話を、新しい順に見る。聞き取りAIが付けた要約と、全文を読める。
 * 上の欄に、Omi アプリへ貼る送り先(鍵入りの URL)を出す
 */

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });

function speakerLabel(s: VoiceSegment): string {
  if (s.isUser) return "自分";
  return s.speaker ? `相手(${s.speaker.replace(/^SPEAKER_0?/, "")})` : "相手";
}

function Settings() {
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    void fetch("/api/voice/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setKey(d?.key ?? null))
      .catch(() => {});
  }, []);
  const url = key ? `${window.location.origin}/api/voice/omi?key=${key}` : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      showToast({ text: "送り先をコピーしました" });
    } catch {
      showToast({ text: "コピーできませんでした。欄を長押しして選んでください", tone: "error" });
    }
  };
  const rotate = async () => {
    if (!window.confirm("鍵を作り直しますか。Omi アプリの送り先も貼り直す必要があります")) return;
    const r = await fetch("/api/voice/settings", { method: "POST" }).catch(() => null);
    if (r?.ok) setKey(((await r.json()) as { key: string }).key);
  };
  return (
    <details className="voice-settings">
      <summary>Omi アプリの設定(送り先)</summary>
      <ol className="voice-steps">
        <li>Omi アプリの設定で、開発者モードを入れる</li>
        <li>Developer Settings の「Realtime transcript」(文字起こしの即時送信)に、下の送り先を貼る</li>
        <li>話すと、数秒でこの画面に届く。2分黙ると、1つの会話として区切る</li>
      </ol>
      <div className="voice-url">
        <input readOnly value={url} aria-label="Omi アプリに貼る送り先" onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn small" disabled={!url} onClick={() => void copy()}>
          コピー
        </button>
      </div>
      <p className="voice-note">送り先には鍵が入っています。チャットやメモには貼らないでください。漏れたら鍵を作り直します。</p>
      <button type="button" className="link-btn" onClick={() => void rotate()}>
        鍵を作り直す
      </button>
    </details>
  );
}

function Conversation({ c, onDeleted }: { c: VoiceConversation; onDeleted: () => void }) {
  const [segments, setSegments] = useState<VoiceSegment[] | null>(null);
  const toggle = async () => {
    if (segments) return setSegments(null);
    const r = await fetch(`/api/voice/${c.id}`).catch(() => null);
    if (r?.ok) setSegments(((await r.json()) as { conversation: VoiceConversation }).conversation.segments ?? []);
  };
  const remove = async () => {
    if (!window.confirm("この会話を全文ごと消しますか。元には戻せません")) return;
    const r = await fetch(`/api/voice/${c.id}`, { method: "DELETE" }).catch(() => null);
    if (r?.ok) {
      showToast({ text: "会話を消しました" });
      onDeleted();
    }
  };
  return (
    <li className={`voice-item ${c.state}`}>
      <div className="voice-head">
        <span className="voice-time">
          {dayOf(c.startedAt)} {timeOf(c.startedAt)}〜{timeOf(c.lastAt)}
        </span>
        <span className={`voice-state ${c.state}`}>{STATE_LABELS[c.state]}</span>
        <span className="voice-chars">{c.chars}字</span>
      </div>
      <div className="voice-title">{c.title ?? c.preview}</div>
      {c.summary && <p className="voice-summary">{c.summary}</p>}
      {c.state !== "processed" && <p className="voice-wait">{WAIT_NOTES[c.state]}</p>}
      {c.taskIds.length > 0 && <p className="voice-tasks">起票したタスク {c.taskIds.length}件</p>}
      <div className="voice-actions">
        <button type="button" className="link-btn" onClick={() => void toggle()}>
          {segments ? "全文を閉じる" : "全文を見る"}
        </button>
        <button type="button" className="link-btn danger" onClick={() => void remove()}>
          消す
        </button>
      </div>
      {segments && (
        <ol className="voice-segments">
          {segments.map((s) => (
            <li key={s.id} className={s.isUser ? "me" : "other"}>
              <span className="voice-speaker">{speakerLabel(s)}</span>
              <span className="voice-text">{s.text}</span>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

/** 要約を待つ間の一言。区切りと要約にかかる時間の目安を出す(#398 の差し戻し: 要約が出ていないと見えた) */
const WAIT_NOTES: Record<"open" | "closed", string> = {
  open: "話し終えて2分たつと会話を区切り、聞き取りAIが要約します",
  closed: "聞き取りAIが要約しています。数分で出ます",
};

/** 要約を待つ会話がある間、画面を読み直す間隔 */
const POLL_MS = 15_000;

export default function VoiceView() {
  const router = useRouter();
  const [items, setItems] = useState<VoiceConversation[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/voice").catch(() => null);
    if (res?.status === 401) return router.push("/login");
    if (!res?.ok) return setFailed(true);
    setFailed(false);
    setItems(((await res.json()) as { conversations: VoiceConversation[] }).conversations);
  }, [router]);

  useEffect(() => {
    void load();
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  // 要約を待つ会話がある間は、開いたままでも読み直す(閉じれば待たない)
  const waiting = !!items?.some((c) => c.state !== "processed");
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">聞き取り</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      <Settings />
      {failed && (
        <p className="voice-error" role="alert">
          読み込めませんでした。電波を確かめてください
        </p>
      )}
      {items && items.length === 0 && <p className="empty">まだ会話がありません。Omi アプリに送り先を入れると、話すそばから届きます</p>}
      {items && items.length > 0 && (
        <ul className="voice-list">
          {items.map((c) => (
            <Conversation key={c.id} c={c} onDeleted={() => void load()} />
          ))}
        </ul>
      )}
    </>
  );
}
