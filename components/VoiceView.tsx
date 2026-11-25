"use client";

import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import CommentBody from "./CommentBody";
import { showToast } from "./taskActions";
import { useMarkSeen } from "./navNews";
import { DIGEST_LABELS, STATE_LABELS, type OmiSummary, type VoiceConversation, type VoiceDigest, type VoiceSegment } from "@/lib/voice/model";

/**
 * 聞き取り(#398)。Omi アプリから届いた会話を、新しい順に見る。聞き取りAIが付けた要約と、全文を読める。
 * 上の欄に、Omi アプリへ貼る送り先(鍵入りの URL)を出す。
 * 利活用(#398 の D・E・F): 言葉で探す、1日・1週のまとめを読む、残す会話に印を付ける(バックアップに入る)
 * Omi が作った要約(#813)が届いた会話は、Omi の要約を先に出し、聞き取りAIの要約はたたむ。
 * 人間は「Omi の要約のほうが精度がいいと思うので、そっちに寄せて」と頼んだ。聞き取りAIの要約は、やる事を拾うために残す
 */

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });

/** 探した言葉に印を付ける */
function marked(text: string, terms: string[]): ReactNode {
  const words = terms.filter(Boolean);
  if (words.length === 0) return text;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(re).map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : <Fragment key={i}>{part}</Fragment>));
}

const periodLabel = (d: VoiceDigest) => {
  const f = (s: string) => new Date(`${s}T00:00:00+09:00`).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short", timeZone: "Asia/Tokyo" });
  return d.kind === "day" ? `${f(d.periodStart)}の${DIGEST_LABELS.day}` : `${f(d.periodStart)}〜${f(d.periodEnd)}の${DIGEST_LABELS.week}`;
};

/** 聞き取りAIが書いた1日のまとめ・1週の振り返り。いちばん新しい日と週を開き、前の物はたたむ */
function Digests() {
  const [digests, setDigests] = useState<VoiceDigest[]>([]);
  useEffect(() => {
    void fetch("/api/voice/digests")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setDigests((d?.digests as VoiceDigest[] | undefined) ?? []))
      .catch(() => {});
  }, []);
  if (digests.length === 0) return null;
  const latest = (["week", "day"] as const).map((k) => digests.find((d) => d.kind === k)).filter((d): d is VoiceDigest => !!d);
  const older = digests.filter((d) => !latest.includes(d));
  return (
    <section className="voice-digests" aria-label="まとめ">
      {latest.map((d) => (
        <article key={d.id} className={`voice-digest ${d.kind}`}>
          <h2>{periodLabel(d)}</h2>
          <p>{d.text}</p>
        </article>
      ))}
      {older.length > 0 && (
        <details className="voice-digest-older">
          <summary>前のまとめ({older.length}件)</summary>
          {older.map((d) => (
            <article key={d.id} className={`voice-digest ${d.kind}`}>
              <h2>{periodLabel(d)}</h2>
              <p>{d.text}</p>
            </article>
          ))}
        </details>
      )}
    </section>
  );
}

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
        <li>同じ画面の「Memory Creation Webhook」(会話ができた時の送り)にも、同じ送り先を貼る。Omi が作った要約が届く</li>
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

const omiRange = (o: OmiSummary) => `${timeOf(o.startedAt)}〜${timeOf(o.finishedAt)}`;

/** 予定の日時。Omi が時刻を書いていなければ、題名だけ */
const eventWhen = (e: OmiSummary["events"][number]) =>
  e.start ? `${dayOf(e.start)} ${timeOf(e.start)}${e.duration ? `(${e.duration}分)` : ""}` : null;

/**
 * Omi が作った要約(#813)。要約の文は Omi が Markdown で書く事があるので、コメントと同じ読み方で出す。
 * 前後の会話をまとめて1つにした要約は、こちらの会話と時刻がずれるので、Omi の区切りの時刻も出す
 */
function OmiBlock({ o, showRange }: { o: OmiSummary; showRange: boolean }) {
  return (
    <section className="voice-omi" aria-label="Omi の要約">
      <p className="voice-omi-head">
        <span className="voice-omi-label">Omi の要約</span>
        {showRange && <span className="voice-omi-range">{omiRange(o)}</span>}
        {o.category && <span className="voice-omi-cat">{o.category}</span>}
      </p>
      {o.overview && <CommentBody text={o.overview} />}
      {o.actionItems.length > 0 && (
        <ul className="voice-omi-items" aria-label="Omi が拾ったやる事">
          {o.actionItems.map((a, i) => (
            <li key={i} className={a.completed ? "done" : undefined}>
              <span aria-hidden>{a.completed ? "☑" : "☐"}</span> {a.description}
            </li>
          ))}
        </ul>
      )}
      {o.events.length > 0 && (
        <ul className="voice-omi-events" aria-label="Omi が拾った予定">
          {o.events.map((e, i) => (
            <li key={i}>
              📅 {eventWhen(e) && <span className="voice-omi-when">{eventWhen(e)}</span>} {e.title}
              {e.description && <span className="voice-omi-desc">{e.description}</span>}
            </li>
          ))}
        </ul>
      )}
      {o.apps.map((a, i) => (
        <details key={i} className="voice-omi-app">
          <summary>Omi のアプリの結果{a.app ? `(${a.app})` : ""}</summary>
          <CommentBody text={a.content} />
        </details>
      ))}
    </section>
  );
}

/** Omi の題名(絵文字つき) */
const omiTitle = (o: OmiSummary | undefined) => (o?.title ? `${o.emoji ? `${o.emoji} ` : ""}${o.title}` : null);

/** 会話に付いたタスクの番号と題名(#474) */
type TaskRef = { id: string; seq: number | null; title: string; status: string };

function Conversation({ c, terms, refs, onChanged }: { c: VoiceConversation; terms: string[]; refs: Record<string, TaskRef>; onChanged: () => void }) {
  const [segments, setSegments] = useState<VoiceSegment[] | null>(null);
  const [keep, setKeep] = useState(c.keep);
  useEffect(() => setKeep(c.keep), [c.keep]);
  const toggleKeep = async () => {
    const next = !keep;
    setKeep(next);
    const r = await fetch(`/api/voice/${c.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keep: next }),
    }).catch(() => null);
    if (!r?.ok) {
      setKeep(!next);
      showToast({ text: "印を付けられませんでした", tone: "error" });
      return;
    }
    showToast({ text: next ? "残す会話にしました。毎日のバックアップに入ります" : "残す印を外しました" });
  };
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
      onChanged();
    }
  };
  // タスクは件数でなく番号で出す(#474)。2つの会話に同じタスクが付くと、件数の合計が実際より多く見えた
  const linked = c.taskIds.map((id) => refs[id]).filter((t): t is TaskRef => !!t);
  const gone = c.taskIds.length - linked.length;
  const made = [
    gone > 0 ? `消したタスク ${gone}件` : "",
    c.noteIds.length > 0 ? `日付の注記 ${c.noteIds.length}件` : "",
  ].filter(Boolean);
  return (
    <li className={`voice-item ${c.state}`} id={`voice-${c.id}`}>
      <div className="voice-head">
        <span className="voice-time">
          {dayOf(c.startedAt)} {timeOf(c.startedAt)}〜{timeOf(c.lastAt)}
        </span>
        <span className={`voice-state ${c.state}`}>{STATE_LABELS[c.state]}</span>
        <span className="voice-chars">{c.chars}字</span>
        {keep && <span className="voice-kept">残す</span>}
      </div>
      <div className="voice-title">{marked(omiTitle(c.omi[0]) ?? c.title ?? c.preview, terms)}</div>
      {c.omi.map((o) => (
        // 会話の時刻より Omi の区切りが広い・狭い時は、Omi の時刻も出す(分単位で違う時だけ)
        <OmiBlock key={o.id} o={o} showRange={omiRange(o) !== `${timeOf(c.startedAt)}〜${timeOf(c.lastAt)}`} />
      ))}
      {c.summary &&
        (c.omi.length > 0 ? (
          <details className="voice-ai-summary">
            <summary>聞き取りAIの要約(やる事を拾う用){c.title ? `: ${c.title}` : ""}</summary>
            <p className="voice-summary">{marked(c.summary, terms)}</p>
          </details>
        ) : (
          <p className="voice-summary">{marked(c.summary, terms)}</p>
        ))}
      {c.hits && c.hits.some((h) => h.field === "segment") && (
        <ul className="voice-hits" aria-label="当たった所">
          {c.hits
            .filter((h) => h.field === "segment")
            .map((h) => (
              <li key={h.segmentId}>{marked(h.snippet, terms)}</li>
            ))}
        </ul>
      )}
      {c.state !== "processed" && <p className="voice-wait">{WAIT_NOTES[c.state]}</p>}
      {linked.length > 0 && (
        <p className="voice-tasks voice-task-refs">
          タスク{" "}
          {linked.map((t, i) => (
            <Fragment key={t.id}>
              {i > 0 && "・"}
              <a href={`/tasks/${t.id}`} title={t.title} className={t.status === "done" || t.status === "archived" ? "struck" : undefined}>
                {t.seq !== null ? `#${t.seq}` : t.title}
              </a>
            </Fragment>
          ))}
        </p>
      )}
      {made.length > 0 && <p className="voice-tasks">{made.join("・")}</p>}
      <div className="voice-actions">
        <button type="button" className="link-btn" onClick={() => void toggle()}>
          {segments ? "全文を閉じる" : "全文を見る"}
        </button>
        <button type="button" className="link-btn" aria-pressed={keep} onClick={() => void toggleKeep()}>
          {keep ? "残す印を外す" : "残す"}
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
              <span className="voice-text">{marked(s.text, terms)}</span>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

/**
 * Omi の要約だけが届いた会話(#813)。文字起こしの即時送信が動いていなかった時の会話で、全文はこちらに無い。
 * 聞き取りAIは読まない(やる事は拾われない)ので、そう書いておく
 */
function OmiOnlyItem({ o, onChanged }: { o: OmiSummary; onChanged: () => void }) {
  const remove = async () => {
    if (!window.confirm("この Omi の要約を消しますか。元には戻せません")) return;
    const r = await fetch(`/api/voice/summaries/${o.id}`, { method: "DELETE" }).catch(() => null);
    if (r?.ok) {
      showToast({ text: "要約を消しました" });
      onChanged();
    }
  };
  return (
    <li className="voice-item omi-only" id={`voice-omi-${o.id}`}>
      <div className="voice-head">
        <span className="voice-time">
          {dayOf(o.startedAt)} {omiRange(o)}
        </span>
        <span className="voice-state omi-only">Omi の要約だけ</span>
      </div>
      <div className="voice-title">{omiTitle(o) ?? "(題名なし)"}</div>
      <OmiBlock o={o} showRange={false} />
      <p className="voice-wait">全文は届いていません。Omi の文字起こしの即時送信が止まっていた時の会話です。やる事は拾っていません</p>
      <div className="voice-actions">
        <button type="button" className="link-btn danger" onClick={() => void remove()}>
          消す
        </button>
      </div>
    </li>
  );
}

/** 会話と、Omi の要約だけの会話を、始まりの新しい順に並べる */
type ListItem = { kind: "conv"; at: string; c: VoiceConversation } | { kind: "omi"; at: string; o: OmiSummary };
function mergeByTime(convs: VoiceConversation[], omi: OmiSummary[]): ListItem[] {
  const all: ListItem[] = [...convs.map((c) => ({ kind: "conv" as const, at: c.startedAt, c })), ...omi.map((o) => ({ kind: "omi" as const, at: o.startedAt, o }))];
  return all.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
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
  // 開いたら、メニューの新着を0にする(#566)
  useMarkSeen("voice");
  const [items, setItems] = useState<VoiceConversation[] | null>(null);
  const [omiOnly, setOmiOnly] = useState<OmiSummary[]>([]);
  const [refs, setRefs] = useState<Record<string, TaskRef>>({});
  const [failed, setFailed] = useState(false);
  // 言葉で探す(#398 の D)。入力中の言葉と、探している言葉を分ける(打つたびに探さない)
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [keptOnly, setKeptOnly] = useState(false);
  // 一覧がどの言葉で探した結果か。探し直している間に、前の結果の件数を出さない
  const [itemsQuery, setItemsQuery] = useState("");
  const terms = query.split(/\s+/).filter(Boolean);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (keptOnly) params.set("kept", "1");
    const res = await fetch(`/api/voice${params.size ? `?${params}` : ""}`).catch(() => null);
    if (res?.status === 401) return router.push("/login");
    if (!res?.ok) return setFailed(true);
    setFailed(false);
    const data = (await res.json()) as { conversations: VoiceConversation[]; omiOnly?: OmiSummary[]; tasks?: Record<string, TaskRef> };
    setRefs(data.tasks ?? {});
    setOmiOnly(data.omiOnly ?? []);
    setItems(data.conversations);
    setItemsQuery(query);
  }, [router, query, keptOnly]);

  // 通知やタスクから /voice#voice-12 で開いた時は、その会話まで送る
  const [jumped, setJumped] = useState(false);
  useEffect(() => {
    if (jumped || !items) return;
    const target = window.location.hash ? document.getElementById(window.location.hash.slice(1)) : null;
    if (target) target.scrollIntoView({ block: "start" });
    setJumped(true);
  }, [items, jumped]);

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
      <Digests />
      <form
        className="voice-search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(draft.trim());
        }}
      >
        <input
          type="search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="言葉で探す"
          aria-label="会話を言葉で探す"
          enterKeyHint="search"
        />
        <button type="submit" className="btn small">
          探す
        </button>
        <label className="voice-kept-only">
          <input type="checkbox" checked={keptOnly} onChange={(e) => setKeptOnly(e.target.checked)} />
          残した会話だけ
        </label>
      </form>
      {query && items && itemsQuery === query && (
        <p className="voice-search-note">
          「{query}」の会話 {items.length + omiOnly.length}件{" "}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setDraft("");
              setQuery("");
            }}
          >
            探すのをやめる
          </button>
        </p>
      )}
      {failed && (
        <p className="voice-error" role="alert">
          読み込めませんでした。電波を確かめてください
        </p>
      )}
      {items && items.length + omiOnly.length === 0 && !query && !keptOnly && (
        <p className="empty">まだ会話がありません。Omi アプリに送り先を入れると、話すそばから届きます</p>
      )}
      {items && items.length + omiOnly.length === 0 && (query || keptOnly) && <p className="empty">当てはまる会話がありません</p>}
      {items && items.length + omiOnly.length > 0 && (
        <ul className="voice-list">
          {mergeByTime(items, omiOnly).map((it) =>
            it.kind === "conv" ? (
              <Conversation key={`c${it.c.id}`} c={it.c} terms={terms} refs={refs} onChanged={() => void load()} />
            ) : (
              <OmiOnlyItem key={`o${it.o.id}`} o={it.o} onChanged={() => void load()} />
            )
          )}
        </ul>
      )}
    </>
  );
}
