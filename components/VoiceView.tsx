"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import DayNoteField, { useDayNote } from "./DayNote";
import AttentionBell from "./AttentionBell";
import CommentBody from "./CommentBody";
import { showToast } from "./taskActions";
import { useMarkSeen } from "./navNews";
import { aiSummaryFirst, categoryLabel, headline, noUserVoice, speakerLabel } from "./voiceLabels";
import {
  DIGEST_LABELS,
  HANDOFF_LABELS,
  STAGE_LABELS,
  type OmiSummary,
  type VoiceConversation,
  type VoiceDigest,
  type VoiceHandoff,
  type VoiceSegment,
  type VoiceStage,
} from "@/lib/voice/model";

/**
 * 聞き取り(#398)。Omi から届いた会話を、録った日ごとに1件1行で並べる(#1131 で作り直した)。
 * - 1件は Omi の会話1つ。行を押すと、要約1つ(Omi の要約。無ければ聞き取りAIの要約)・やる事・予定・全文が出る
 * - 話すそばの文字起こしは「話している途中」の下書き。Omi の会話が届くと、その1件に置き換わる
 * - 言葉で探す(全文の中の言葉)と、意味で探す(Omi の開発者API の検索。鍵が入っている時だけ)
 * - 1日のまとめは、その日の見出しの下にたたむ。1週の振り返りは一番上にたたむ
 * - 送り先と開発者API の鍵は、一番下の設定にまとめる
 */

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });
/** 日本時間の日付(まとめと同じ区切り) */
const jstDay = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const dayLabel = (day: string) =>
  new Date(`${day}T00:00:00+09:00`).toLocaleDateString("ja-JP", { month: "long", day: "numeric", weekday: "short", timeZone: "Asia/Tokyo" });
const stamp = (iso: string) => `${dayOf(iso)} ${timeOf(iso)}`;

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

/** 会話の長さ(分)。1分に満たなくても1分と出す */
const minutesOf = (c: VoiceConversation) => `${Math.max(1, Math.round((Date.parse(c.lastAt) - Date.parse(c.startedAt)) / 60_000))}分`;

/** Omi の題名(絵文字つき) */
const omiTitle = (o: Pick<OmiSummary, "title" | "emoji"> | undefined) => (o?.title ? `${o.emoji ? `${o.emoji} ` : ""}${o.title}` : null);
/** 1行の見出し。Omi の題名が英語の時は、聞き取りAIの日本語の題名を先に出す(components/voiceLabels.ts) */
const titleOf = (c: VoiceConversation) => headline(c.omi[0], c.title, c.preview);

/** 予定の日時。Omi が時刻を書いていなければ、題名だけ */
const eventWhen = (e: OmiSummary["events"][number]) => (e.start ? `${stamp(e.start)}${e.duration ? `(${e.duration}分)` : ""}` : null);

/** 段階ごとの一言(#398 の差し戻し: 要約が出ていないと見えた。#1131 で段階を分けた) */
const STAGE_NOTES: Partial<Record<VoiceStage, string>> = {
  live: "話している途中です。話し終えて Omi が会話を閉じると、Omi の会話に置き換わります",
  waitingOmi: "Omi の会話が届くのを待っています。15分たっても届かなければ、この文で要約します",
  pending: "聞き取りAIが要約しています。数分で出ます",
  noText: "全文がまだありません。Omi の開発者API の鍵が入っていれば、毎時の取り込みで全文を取ってきます",
};

/** 会話に付いたタスクの番号と題名(#474) */
type TaskRef = { id: string; seq: number | null; title: string; status: string };

/** Omi の要約(#813)。要約の文は Omi が Markdown で書く事があるので、コメントと同じ読み方で出す */
function OmiDetails({ o }: { o: OmiSummary }) {
  return (
    <section className="voice-omi" aria-label="Omi の要約">
      {categoryLabel(o.category) && <p className="voice-omi-head">{categoryLabel(o.category)}</p>}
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

/** 会話1件。たたんだ時は1行(時刻・題名・長さ・印)。押すと中身が開く */
function ConversationRow({
  c,
  terms,
  refs,
  open,
  onToggle,
  onChanged,
}: {
  c: VoiceConversation;
  terms: string[];
  refs: Record<string, TaskRef>;
  open: boolean;
  onToggle: () => void;
  onChanged: () => void;
}) {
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
  const toggleText = async () => {
    if (segments) return setSegments(null);
    const r = await fetch(`/api/voice/${c.id}`).catch(() => null);
    if (r?.ok) setSegments(((await r.json()) as { conversation: VoiceConversation }).conversation.segments ?? []);
  };
  const remove = async () => {
    if (!window.confirm("この会話を全文ごと消しますか。元には戻せません。Omi から取り込み直す事もしません")) return;
    const r = await fetch(`/api/voice/${c.id}`, { method: "DELETE" }).catch(() => null);
    if (r?.ok) {
      showToast({ text: "会話を消しました" });
      onChanged();
    }
  };
  // タスクは件数でなく番号で出す(#474)。2つの会話に同じタスクが付くと、件数の合計が実際より多く見えた
  const linked = c.taskIds.map((id) => refs[id]).filter((t): t is TaskRef => !!t);
  const gone = c.taskIds.length - linked.length;
  const extra = [gone > 0 ? `消したタスク ${gone}件` : null, c.noteIds.length > 0 ? `日付の注記 ${c.noteIds.length}件` : null].filter(Boolean).join("・");
  const o = c.omi[0];
  const segmentHits = c.hits?.filter((h) => h.field === "segment") ?? [];
  const badge = c.stage !== "processed" ? STAGE_LABELS[c.stage] : null;
  return (
    <li className={`voice-item stage-${c.stage}${open ? " open" : ""}`} id={`voice-${c.id}`}>
      <button type="button" className="voice-row" aria-expanded={open} onClick={onToggle}>
        <span className="voice-time">
          {timeOf(c.startedAt)}〜{timeOf(c.lastAt)}
        </span>
        <span className="voice-title">{marked(titleOf(c), terms)}</span>
        <span className="voice-row-meta">
          <span className="voice-len">{minutesOf(c)}</span>
          {badge && <span className={`voice-state ${c.stage}`}>{badge}</span>}
          {keep && <span className="voice-kept">残す</span>}
          {c.taskIds.length > 0 && <span className="voice-task-count">タスク{c.taskIds.length}</span>}
        </span>
      </button>
      {segmentHits.length > 0 && (
        <ul className="voice-hits" aria-label="当たった所">
          {segmentHits.map((h) => (
            <li key={h.segmentId}>{marked(h.snippet, terms)}</li>
          ))}
        </ul>
      )}
      {open && (
        <div className="voice-body">
          {o && aiSummaryFirst(o.overview, c.summary) ? (
            // Omi の要約が英語の時は、聞き取りAIの日本語の要約を先に出し、Omi の要約はたたむ
            <>
              <p className="voice-summary">{marked(c.summary!, terms)}</p>
              <details className="voice-ai-summary">
                <summary>Omi の要約(英語)</summary>
                <OmiDetails o={o} />
              </details>
            </>
          ) : (
            <>
              {o ? <OmiDetails o={o} /> : c.summary && <p className="voice-summary">{marked(c.summary, terms)}</p>}
              {o && c.summary && (
                <details className="voice-ai-summary">
                  <summary>聞き取りAIの要約(やる事を拾う用){c.title ? `: ${c.title}` : ""}</summary>
                  <p className="voice-summary">{marked(c.summary, terms)}</p>
                </details>
              )}
            </>
          )}
          {STAGE_NOTES[c.stage] && <p className="voice-wait">{STAGE_NOTES[c.stage]}</p>}
          {(linked.length > 0 || extra) && (
            <p className="voice-tasks voice-task-refs">
              {linked.length > 0 && "タスク "}
              {linked.map((t, i) => (
                <Fragment key={t.id}>
                  {i > 0 && "・"}
                  <a href={`/tasks/${t.id}`} title={t.title} className={t.status === "done" || t.status === "archived" ? "struck" : undefined}>
                    {t.seq !== null ? `#${t.seq}` : t.title}
                  </a>
                </Fragment>
              ))}
              {extra && `${linked.length > 0 ? "・" : ""}${extra}`}
            </p>
          )}
          <div className="voice-actions">
            <button type="button" className="link-btn" onClick={() => void toggleText()} disabled={c.chars === 0}>
              {c.chars === 0 ? "全文なし" : segments ? "全文を閉じる" : `全文を見る(${c.chars}字)`}
            </button>
            <button type="button" className="link-btn" aria-pressed={keep} onClick={() => void toggleKeep()}>
              {keep ? "残す印を外す" : "残す"}
            </button>
            <button type="button" className="link-btn danger" onClick={() => void remove()}>
              消す
            </button>
          </div>
          {segments && noUserVoice(segments) && (
            <p className="voice-wait voice-no-user">自分の声の印がありません。Omi アプリで自分の声を登録すると、自分の発言に「自分」と出ます</p>
          )}
          {segments && (
            <ol className="voice-segments">
              {segments.map((s) => (
                <li key={s.id} className={s.isUser ? "me" : "other"}>
                  <span className="voice-speaker">{speakerLabel(s, !noUserVoice(segments))}</span>
                  <span className="voice-text">{marked(s.text, terms)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </li>
  );
}

interface OmiKeyInfo {
  set: boolean;
  setAt: string | null;
}
interface OmiSyncStatus {
  lastRunAt: string | null;
  lastOkAt: string | null;
  error: string | null;
  errorAt: string | null;
  retryAfter: string | null;
  listed: number;
  fetched: number;
  backfilled: number;
}
interface SettingsData {
  key: string;
  omi: { key: OmiKeyInfo; sync: OmiSyncStatus };
}

/** 一番下の設定: Omi アプリに貼る送り先(#398)と、Omi の開発者API の鍵(#1131 の B) */
function Settings({ data, onChanged }: { data: SettingsData | null; onChanged: (d: SettingsData) => void }) {
  const [omiKey, setOmiKey] = useState("");
  const [busy, setBusy] = useState(false);
  // 取り込みが止まっていたら、設定を開いて見せる。開け閉めは人間に任せる(open を値で縛ると、止まった印が消えた時に勝手に閉じた)
  const box = useRef<HTMLDetailsElement>(null);
  const stopped = !!(data?.omi.key.set && data.omi.sync.error);
  useEffect(() => {
    if (stopped && box.current) box.current.open = true;
  }, [stopped]);
  const url = data ? `${window.location.origin}/api/voice/omi?key=${data.key}` : "";
  const omi = data?.omi;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      showToast({ text: "送り先をコピーしました" });
    } catch {
      showToast({ text: "コピーできませんでした。欄を長押しして選んでください", tone: "error" });
    }
  };
  const rotate = async () => {
    if (!data || !window.confirm("鍵を作り直しますか。Omi アプリの送り先も貼り直す必要があります")) return;
    const r = await fetch("/api/voice/settings", { method: "POST" }).catch(() => null);
    if (r?.ok) onChanged({ ...data, key: ((await r.json()) as { key: string }).key });
  };
  const putKey = async (value: string | null) => {
    if (!data) return;
    setBusy(true);
    const r = await fetch("/api/voice/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ omiKey: value }),
    }).catch(() => null);
    setBusy(false);
    const body = r ? ((await r.json().catch(() => null)) as { omi?: SettingsData["omi"]; error?: string } | null) : null;
    if (!r?.ok || !body?.omi) {
      showToast({ text: body?.error ?? "鍵を入れられませんでした", tone: "error" });
      return;
    }
    setOmiKey("");
    onChanged({ ...data, omi: body.omi });
    if (value === null) showToast({ text: "鍵を外しました" });
    else showToast(body.omi.sync.error ? { text: body.omi.sync.error, tone: "error" } : { text: "鍵を入れ、Omi から取り込みました" });
  };
  const syncNow = async () => {
    if (!data) return;
    setBusy(true);
    const r = await fetch("/api/voice/sync", { method: "POST" }).catch(() => null);
    setBusy(false);
    const body = r?.ok ? ((await r.json()) as { result: { skipped?: string }; sync: OmiSyncStatus }) : null;
    if (!body) return showToast({ text: "取り込めませんでした", tone: "error" });
    onChanged({ ...data, omi: { ...data.omi, sync: body.sync } });
    if (body.result.skipped === "recent") showToast({ text: "10分以内に取り込んだばかりです。少し待ってから押してください" });
    else if (body.result.skipped === "ratelimited") showToast({ text: "Omi の回数の決まりに当たったので、休んでいます", tone: "error" });
    else showToast(body.sync.error ? { text: body.sync.error, tone: "error" } : { text: "取り込みました" });
  };
  const sync = omi?.sync;
  return (
    <details className="voice-settings" id="voice-settings" ref={box}>
      <summary>設定(Omi の送り先・開発者API の鍵)</summary>
      <h2>Omi アプリの送り先</h2>
      <ol className="voice-steps">
        <li>Omi アプリの設定で、開発者モードを入れる</li>
        <li>開発者設定の「リアルタイム文字起こし」(文字起こしの即時送信)に、下の送り先を貼る</li>
        <li>同じ画面の「会話イベント」(会話ができた時の送り)のスイッチを入れ、同じ送り先を貼る。Omi の会話が、全文と要約つきで届く</li>
        <li>話すと、数秒で「話している途中」が出る。話し終えて Omi が会話を閉じると、Omi の会話に置き換わる</li>
      </ol>
      <div className="voice-url">
        <input readOnly value={url} aria-label="Omi アプリに貼る送り先" onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="btn small" disabled={!url} onClick={() => void copy()}>
          コピー
        </button>
      </div>
      <p className="voice-note">送り先には鍵が入っています。チャットやメモには貼らないでください。漏れたら鍵を作り直します。</p>
      <button type="button" className="link-btn" onClick={() => void rotate()}>
        送り先の鍵を作り直す
      </button>

      <h2>Omi の開発者API の鍵</h2>
      <p className="voice-note">
        入れると、毎時 Omi に問い合わせ、届いていない会話と全文を取ってきます。「意味で探す」も使えるようになります。鍵は読むだけの物を、Omi の Web の画面で作ります。
      </p>
      {omi?.key.set ? (
        <>
          <p className="voice-omi-key">
            鍵が入っています{omi.key.setAt ? `(${stamp(omi.key.setAt)} に入れた)` : ""}
            <button type="button" className="link-btn danger" disabled={busy} onClick={() => void putKey(null)}>
              外す
            </button>
          </p>
          {sync?.error && (
            <p className="voice-error" role="alert">
              取り込みが止まっています: {sync.error}
            </p>
          )}
          {sync?.lastOkAt && (
            <p className="voice-note">
              最後に取り込んだ時刻: {stamp(sync.lastOkAt)}(全文を取った会話 {sync.fetched}件・前の会話を埋めた {sync.backfilled}件)
            </p>
          )}
          <button type="button" className="btn small" disabled={busy} onClick={() => void syncNow()}>
            今すぐ取り込む
          </button>
        </>
      ) : (
        <form
          className="voice-url"
          onSubmit={(e) => {
            e.preventDefault();
            void putKey(omiKey);
          }}
        >
          <input
            type="password"
            value={omiKey}
            onChange={(e) => setOmiKey(e.target.value)}
            placeholder="omi_dev_ で始まる鍵を貼る"
            aria-label="Omi の開発者API の鍵"
            autoComplete="off"
          />
          <button type="submit" className="btn small" disabled={busy || !omiKey.trim()}>
            入れる
          </button>
        </form>
      )}
      <p className="voice-note">鍵の文字は、この画面にも AI にも見せません。チャットやメモには貼らないでください。</p>
    </details>
  );
}

/** 意味で探して、こちらにまだ無い会話(次の取り込みで届く) */
interface RemoteHit {
  omiId: string;
  remote: { startedAt: string; title: string | null; emoji: string | null; overview: string | null };
}

/** その日の日記(#1215)。書いた物はそのまま出し、押すと直せる。無い日は「日記を書く」だけを出す */
function VoiceDayNote({ day, note, onSaved }: { day: string; note: string; onSaved: (day: string, note: string) => void }) {
  const [editing, setEditing] = useState(false);
  const state = useDayNote(day, note, onSaved);
  if (editing) return <DayNoteField note={state} autoFocus />;
  return (
    <div className="voice-day-note">
      {note && <p>{note}</p>}
      <button type="button" className="link-btn" onClick={() => setEditing(true)}>
        {note ? "日記を直す" : "日記を書く"}
      </button>
    </div>
  );
}

/** 要約を待つ会話がある間、画面を読み直す間隔 */
const POLL_MS = 15_000;

export default function VoiceView() {
  const router = useRouter();
  // 開いたら、メニューの新着を0にする(#566)
  useMarkSeen("voice");
  const [items, setItems] = useState<VoiceConversation[] | null>(null);
  const [remote, setRemote] = useState<RemoteHit[]>([]);
  const [refs, setRefs] = useState<Record<string, TaskRef>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [digests, setDigests] = useState<VoiceDigest[]>([]);
  // 持ち場ごとの引き継ぎ(#1202)。1日のまとめと一緒に、たたんで出す
  const [handoffs, setHandoffs] = useState<VoiceHandoff[]>([]);
  // 自分だけの日記(#1215)。日付 → 一言
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [openIds, setOpenIds] = useState<Set<number>>(new Set());
  // 探す(#398 の D・#1131)。入力中の言葉と、探している言葉を分ける(打つたびに探さない)
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"word" | "meaning">("word");
  const [keptOnly, setKeptOnly] = useState(false);
  const [omiMessage, setOmiMessage] = useState<string | null>(null);
  // 一覧がどの探し方の結果か。探し直している間に、前の結果の件数を出さない
  const [itemsFor, setItemsFor] = useState("");
  const searchKey = `${mode}:${query}`;
  const terms = mode === "word" ? query.split(/\s+/).filter(Boolean) : [];

  const load = useCallback(async () => {
    if (mode === "meaning" && query) {
      const res = await fetch(`/api/voice/search?q=${encodeURIComponent(query)}`).catch(() => null);
      if (res?.status === 401) return router.push("/login");
      const body = res ? ((await res.json().catch(() => null)) as { results?: { omiId: string; conversation: VoiceConversation | null; remote: RemoteHit["remote"] | null }[]; message?: string | null; tasks?: Record<string, TaskRef>; error?: string } | null) : null;
      if (!res?.ok || !body?.results) return setFailed(body?.error ?? "Omi で探せませんでした");
      setFailed(null);
      setRefs(body.tasks ?? {});
      setItems(body.results.flatMap((r) => (r.conversation ? [r.conversation] : [])));
      setRemote(body.results.flatMap((r) => (r.remote && !r.conversation ? [{ omiId: r.omiId, remote: r.remote }] : [])));
      setOmiMessage(body.message ?? null);
      setItemsFor(`meaning:${query}`);
      return;
    }
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (keptOnly) params.set("kept", "1");
    const res = await fetch(`/api/voice${params.size ? `?${params}` : ""}`).catch(() => null);
    if (res?.status === 401) return router.push("/login");
    if (!res?.ok) return setFailed("読み込めませんでした。電波を確かめてください");
    setFailed(null);
    const data = (await res.json()) as { conversations: VoiceConversation[]; tasks?: Record<string, TaskRef> };
    setRefs(data.tasks ?? {});
    setItems(data.conversations);
    setRemote([]);
    setOmiMessage(null);
    setItemsFor(`word:${query}`);
  }, [router, query, keptOnly, mode]);

  useEffect(() => {
    void fetch("/api/voice/digests")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        setDigests((d?.digests as VoiceDigest[] | undefined) ?? []);
        setHandoffs((d?.handoffs as VoiceHandoff[] | undefined) ?? []);
        setNotes(Object.fromEntries(((d?.notes as { day: string; note: string }[] | undefined) ?? []).map((n) => [n.day, n.note])));
      })
      .catch(() => {});
    void fetch("/api/voice/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setSettings(d as SettingsData))
      .catch(() => {});
  }, []);

  // 通知やタスクから /voice#voice-12 で開いた時は、その会話を開いて送る。Omi の会話に取り込んだ下書きなら、取り込んだ先へ
  const [jumped, setJumped] = useState(false);
  useEffect(() => {
    if (jumped || !items) return;
    setJumped(true);
    const m = /^#voice-(\d+)$/.exec(window.location.hash);
    if (!m) return;
    const go = (id: number) => {
      setOpenIds((s) => new Set(s).add(id));
      requestAnimationFrame(() => document.getElementById(`voice-${id}`)?.scrollIntoView({ block: "start" }));
    };
    const id = Number(m[1]);
    if (items.some((c) => c.id === id)) return go(id);
    void fetch(`/api/voice/${id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const to = (d?.conversation as VoiceConversation | undefined)?.mergedInto;
        if (to) go(to);
      })
      .catch(() => {});
  }, [items, jumped]);

  useEffect(() => {
    void load();
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  // 話している途中・要約待ちの会話がある間は、開いたままでも読み直す(閉じれば待たない)
  const waiting = mode === "word" && !!items?.some((c) => c.stage === "live" || c.stage === "waitingOmi" || c.stage === "pending");
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const toggle = (id: number) =>
    setOpenIds((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const search = (m: "word" | "meaning") => {
    setMode(m);
    setQuery(draft.trim());
  };
  const keySet = !!settings?.omi.key.set;
  const syncError = keySet ? settings?.omi.sync.error : null;
  const weekDigest = digests.find((d) => d.kind === "week");
  const dayDigest = (day: string) => digests.find((d) => d.kind === "day" && d.periodStart === day);
  const dayHandoffs = (day: string) => handoffs.filter((h) => h.day === day);
  const noteSaved = useCallback((day: string, note: string) => setNotes((cur) => ({ ...cur, [day]: note })), []);
  const diary = Object.entries(notes)
    .filter(([, note]) => note)
    .sort(([a], [b]) => b.localeCompare(a));
  const shown = items && itemsFor === searchKey ? items : null;
  const row = (c: VoiceConversation) => (
    <ConversationRow key={c.id} c={c} terms={terms} refs={refs} open={openIds.has(c.id)} onToggle={() => toggle(c.id)} onChanged={() => void load()} />
  );

  // 録った日ごとにまとめる(言葉で探した時も。意味で探した時は Omi の並び順のまま)
  const days: { day: string; convs: VoiceConversation[] }[] = [];
  if (shown && mode === "word") {
    for (const c of shown) {
      const day = jstDay(c.startedAt);
      const last = days[days.length - 1];
      if (last?.day === day) last.convs.push(c);
      else days.push({ day, convs: [c] });
    }
  }

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">聞き取り</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      {syncError && (
        <p className="voice-error voice-banner" role="alert">
          Omi からの取り込みが止まっています: {syncError}{" "}
          <a href="#voice-settings" onClick={() => document.getElementById("voice-settings")?.setAttribute("open", "")}>
            設定を見る
          </a>
        </p>
      )}
      <form
        className="voice-search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          search("word");
        }}
      >
        <input
          type="search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="会話を探す"
          aria-label="会話を探す"
          enterKeyHint="search"
        />
        <button type="submit" className="btn small">
          言葉で探す
        </button>
        {keySet && (
          <button type="button" className="btn small" disabled={!draft.trim()} onClick={() => search("meaning")}>
            意味で探す
          </button>
        )}
        <label className="voice-kept-only">
          <input type="checkbox" checked={keptOnly} onChange={(e) => setKeptOnly(e.target.checked)} />
          残した会話だけ
        </label>
      </form>
      {query && shown && (
        <p className="voice-search-note">
          {mode === "meaning" ? `「${query}」に意味の近い会話 ${shown.length + remote.length}件(Omi の要約と題名から)` : `「${query}」の会話 ${shown.length}件`}{" "}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setDraft("");
              setQuery("");
              setMode("word");
            }}
          >
            探すのをやめる
          </button>
        </p>
      )}
      {omiMessage && <p className="voice-search-note">{omiMessage}</p>}
      {failed && (
        <p className="voice-error" role="alert">
          {failed}
        </p>
      )}
      {!query && weekDigest && (
        <details className="voice-digest week">
          <summary>{periodLabel(weekDigest)}</summary>
          <p>{weekDigest.text}</p>
        </details>
      )}
      {!query && diary.length > 0 && (
        <details className="voice-digest diary">
          <summary>日記({diary.length}日分)</summary>
          <dl className="diary-list" aria-label="自分だけの日記">
            {diary.map(([day, note]) => (
              <div key={day}>
                <dt>{dayLabel(day)}</dt>
                <dd>{note}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {shown && shown.length + remote.length === 0 && !query && !keptOnly && (
        <p className="empty">まだ会話がありません。下の設定の送り先を Omi アプリに入れると、話すそばから届きます</p>
      )}
      {shown && shown.length + remote.length === 0 && (query || keptOnly) && <p className="empty">当てはまる会話がありません</p>}
      {mode === "word" &&
        days.map((d) => {
          const digest = dayDigest(d.day);
          const passed = dayHandoffs(d.day);
          return (
            <section key={d.day} className="voice-day" aria-label={dayLabel(d.day)}>
              <h2 className="voice-day-head">
                {dayLabel(d.day)}
                <span className="voice-day-count">{d.convs.length}件</span>
              </h2>
              {(digest || passed.length > 0) && !query && (
                <details className="voice-digest day">
                  <summary>{digest ? DIGEST_LABELS.day : "AI への引き継ぎ"}</summary>
                  {digest && <p>{digest.text}</p>}
                  {passed.length > 0 && (
                    <dl className="voice-handoffs" aria-label="AI への引き継ぎ">
                      {passed.map((h) => (
                        <div key={h.area} className="voice-handoff">
                          <dt>
                            {HANDOFF_LABELS[h.area]}
                            <span className="voice-handoff-read">{h.readAt ? "読んだ" : "まだ読んでいない"}</span>
                          </dt>
                          <dd>{h.text}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </details>
              )}
              {!query && <VoiceDayNote key={`${d.day}:${notes[d.day] ?? ""}`} day={d.day} note={notes[d.day] ?? ""} onSaved={noteSaved} />}
              <ul className="voice-list">{d.convs.map(row)}</ul>
            </section>
          );
        })}
      {mode === "meaning" && shown && (
        <ul className="voice-list">
          {shown.map(row)}
          {remote.map((r) => (
            <li key={r.omiId} className="voice-item remote">
              <div className="voice-row">
                <span className="voice-time">{stamp(r.remote.startedAt)}</span>
                <span className="voice-title">{omiTitle(r.remote) ?? "(題名なし)"}</span>
              </div>
              {r.remote.overview && <p className="voice-summary">{r.remote.overview}</p>}
              <p className="voice-wait">まだこちらに届いていない会話です。次の取り込み(毎時)で届きます</p>
            </li>
          ))}
        </ul>
      )}
      <Settings data={settings} onChanged={setSettings} />
    </>
  );
}
