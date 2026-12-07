"use client";

/**
 * 受付のチャット(#1156)。AI の画面で、受付の AI(Claude API の Opus 5.5)と話し、話からタスクを切る。
 * 人間は「AIVIEW でタスク起票することが多いけど、チャット形式でぼんぼんタスクきれるといい」と書いた。
 *
 * - 自分の発言は「タスクにする」を1回押すとタスクになる(受付を待たない)
 * - 受付はタスクにしたい事を札で出す。札を押すとタスクになる。要らない札は外す
 * - 受付は、既にあるタスクを直す札も出す(#1161)。押すと人間の操作として直る
 * - 返事は書くそばから出る(Server-Sent Events)。画面を閉じても、受付は最後まで書いて残す
 * - 今月の費用と上限を、上に小さく出す。上限に近いと送れない
 * - スマホの AI 画面では「受付」のタブ(place = tab)
 * - どの画面からも開く窓(#1170。components/ChatDock.tsx)は onClose で閉じる(Esc でも閉じる)。
 *   PC は本文の右の列(pane。#1178)か、狭い PC は右側に重ねる窓(drawer)。スマホは画面いっぱいに重ねる(sheet)
 * - 発言に写真を添えられる(#1177)。頼む欄の写真(#427)と同じく、縮めてから本文と一緒に1回で送る。PC は貼り付けでも添えられる
 */
import { useCallback, useEffect, useRef, useState } from "react";
import AutoTextarea from "./AutoTextarea";
import type { ChatPlace } from "./chatPlace";
import CommentBody from "./CommentBody";
import { PhotoButton, PhotoThumbs, pastePhotos, usePhotoPicks } from "./PhotoPicks";
import { REFRESH_EVENT } from "./QuickAdd";
import { openTask, showToast } from "./taskActions";

/** サーバーの ChatItem と同じ形(lib/chat/store.ts) */
interface TaskRef {
  id: string;
  seq: number | null;
  title: string;
}
type ChatItem =
  | { kind: "human"; id: number; text: string; at: string; task: TaskRef | null; images?: { id: string; width: number | null; height: number | null }[] }
  | { kind: "ai"; id: number; text: string; at: string }
  | {
      kind: "proposal";
      id: number;
      title: string;
      description: string | null;
      assignee: string;
      assigneeLabel: string;
      scheduledDate: string | null;
      dueDate: string | null;
      task: TaskRef | null;
      dismissed: boolean;
      /** 押すとタスクに写す写真の数(#1177) */
      photos?: number;
      at: string;
    }
  | {
      kind: "change";
      id: number;
      task: TaskRef | null;
      seq: number | null;
      title: string;
      lines: { field: string; label: string; fromText: string; toText: string }[];
      comment: string | null;
      applied: boolean;
      dismissed: boolean;
      at: string;
    };
interface ChatState {
  conversation: { id: number; startedAt: string; items: ChatItem[] } | null;
  previous: { id: number; startedAt: string; items: ChatItem[] } | null;
  key: { set: boolean; source: "env" | "screen" | null; setAt: string | null };
  spend: { usd: number; cap: number; stopped: boolean; calls: number };
  live: { conversationId: number | null; since: string; text: string; tool: string | null } | null;
}

const DRAFT_KEY = "todo:chat-draft";
const TOOL_LABEL: Record<string, string> = {
  search_tasks: "タスクを探しています…",
  get_task: "タスクを読んでいます…",
  propose_task: "札を書いています…",
};

const pad = (n: number) => String(n).padStart(2, "0");
function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === today.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
const md = (s: string) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;

function readDraft(): string {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? "";
  } catch {
    return "";
  }
}
function writeDraft(v: string) {
  try {
    if (v) localStorage.setItem(DRAFT_KEY, v);
    else localStorage.removeItem(DRAFT_KEY);
  } catch {
    // 下書きを覚えられなくても送れる
  }
}

async function postJson(url: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `失敗しました(${res.status})`);
  return data;
}

/** Server-Sent Events を1件ずつ読む */
async function readEvents(res: Response, on: (type: string, data: Record<string, unknown>) => void): Promise<void> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let type = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) type = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (!data) continue;
      try {
        on(type, JSON.parse(data) as Record<string, unknown>);
      } catch {
        // 読めない行は飛ばす
      }
    }
  }
}

/** 置き場所ごとの見た目の印(app/globals.css)。sheet は重ねる窓の決まりを使い、画面いっぱいに広げる */
const PLACE_CLASS: Record<ChatPlace | "tab", string> = { tab: "phone", pane: "pane", drawer: "drawer", sheet: "drawer sheet" };

export default function ChatPanel({ phone, place = "tab", onClose }: { phone: boolean; place?: ChatPlace | "tab"; onClose?: () => void }) {
  const [state, setState] = useState<ChatState | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");
  // 送ってから、受付が書き終えるまで。pendingText は、まだ記録に載っていない自分の発言
  const [sending, setSending] = useState(false);
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [liveText, setLiveText] = useState("");
  const [tool, setTool] = useState<string | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [showKey, setShowKey] = useState(false);
  const picks = usePhotoPicks();
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => setText(readDraft()), []);
  const changeText = (v: string) => {
    setText(v);
    writeDraft(v);
  };

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/chat", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setState((await res.json()) as ChatState);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // ほかの端末か、閉じる前の画面で書いている途中なら、書き終えるまで読み直す
  const elsewhere = !sending && !!state?.live;
  useEffect(() => {
    if (!elsewhere) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [elsewhere, load]);

  // 下にいる間は、新しい発言と書いている文に合わせて下へ送る
  const items = state?.conversation?.items ?? [];
  useEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, liveText, pendingText, notices.length, state?.previous?.id, tool]);
  const onScroll = () => {
    const el = logRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  const send = async () => {
    const t = text.trim();
    const photos = picks.items.length;
    if ((!t && !photos) || sending || picks.busy || picks.over) return;
    setSending(true);
    setPendingText([t, photos ? `(写真 ${picks.count}枚)` : ""].filter(Boolean).join("\n"));
    setLiveText("");
    setTool(null);
    setNotices([]);
    stick.current = true;
    let accepted = false;
    try {
      let res: Response;
      if (photos) {
        // 写真は本文と一緒に1回で送る(#1177。写真だけ届いて本文が届かない、を作らない)
        const form = new FormData();
        form.append("text", t);
        picks.appendTo(form);
        res = await fetch("/api/chat", { method: "POST", body: form });
      } else {
        res = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: t }) });
      }
      if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `送れませんでした(${res.status})`);
      }
      accepted = true;
      changeText("");
      picks.clear();
      await readEvents(res, (type, d) => {
        if (type === "delta") {
          setLiveText((s) => s + String(d.text ?? ""));
          setTool(null);
        } else if (type === "tool") setTool(String(d.name ?? ""));
        else if (type === "proposal") void load();
        else if (type === "notice") setNotices((n) => [...n, String(d.text ?? "")]);
        else if (type === "error") setNotices((n) => [...n, String(d.message ?? "返事を受け取れませんでした")]);
      });
    } catch (e) {
      if (!accepted) showToast({ text: e instanceof Error ? e.message : "送れませんでした", tone: "error" });
      // 受け付けた後に切れた時は、受付が続けて書いている。読み直しで続きを出す
    } finally {
      await load();
      setSending(false);
      setPendingText(null);
      setLiveText("");
      setTool(null);
    }
  };

  const mark = (key: string, on: boolean) =>
    setBusyIds((s) => {
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });

  const act = async (key: string, url: string, body: unknown, done: (data: Record<string, unknown>) => string | null) => {
    if (busyIds.has(key)) return;
    mark(key, true);
    try {
      const data = await postJson(url, body);
      const msg = done(data);
      if (msg) showToast({ text: msg });
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      await load();
    } catch (e) {
      showToast({ text: e instanceof Error ? e.message : "できませんでした", tone: "error" });
    } finally {
      mark(key, false);
    }
  };
  const seqMsg = (data: Record<string, unknown>) => {
    const t = data.task as { seq?: number } | undefined;
    return t?.seq ? `#${t.seq} を作りました` : "タスクを作りました";
  };
  const lineToTask = (id: number) => act(`line-${id}`, `/api/chat/lines/${id}`, {}, seqMsg);
  const cardToTask = (id: number) => act(`card-${id}`, `/api/chat/proposals/${id}`, { action: "task" }, seqMsg);
  const applyCard = (id: number) =>
    act(`card-${id}`, `/api/chat/proposals/${id}`, { action: "apply" }, (data) => {
      const t = data.task as { seq?: number } | undefined;
      return t?.seq ? `#${t.seq} を直しました` : "直しました";
    });
  const dismiss = (id: number) => act(`card-${id}`, `/api/chat/proposals/${id}`, { action: "dismiss" }, () => null);
  const newTalk = () => act("new", "/api/chat/new", {}, () => "新しい話にしました");

  const keyMissing = state && !state.key.set;
  const stopped = !!state?.spend.stopped;
  const canSend = (!!text.trim() || picks.items.length > 0) && !picks.busy && !picks.over && !sending && !elsewhere && !keyMissing && !stopped;
  const live = sending ? liveText : (state?.live?.text ?? "");
  const liveTool = sending ? tool : (state?.live?.tool ?? null);
  const writing = sending || elsewhere;

  return (
    <section
      className={`ai-col ai-chat ${PLACE_CLASS[place]}`}
      aria-label="受付"
      onKeyDown={(e) => {
        if (e.key === "Escape" && onClose) onClose();
      }}
    >
      <div className="ai-chat-head">
        <h2 className="ai-col-title">受付</h2>
        {state && (
          <span className={`ai-chat-spend${stopped ? " over" : ""}`} title={`今月 ${state.spend.calls}回`}>
            今月 {state.spend.usd.toFixed(2)} / {state.spend.cap} ドル
          </span>
        )}
        <button type="button" className="btn small" onClick={() => void newTalk()} disabled={writing || busyIds.has("new") || !state?.conversation}>
          新しい話
        </button>
        {state?.key.set && state.key.source === "screen" && (
          <button type="button" className="btn small" aria-expanded={showKey} onClick={() => setShowKey((v) => !v)}>
            鍵
          </button>
        )}
        {onClose && (
          <button type="button" className="btn small" aria-label="受付を閉じる" onClick={onClose}>
            ×
          </button>
        )}
      </div>
      {failed && !state && <div className="ai-empty">読み込めませんでした。電波の良い所で開き直してください</div>}
      {(keyMissing || showKey) && <KeyBox onDone={() => (setShowKey(false), void load())} hasKey={!!state?.key.set} />}
      <div ref={logRef} className="ai-chat-log" onScroll={onScroll} aria-live="polite">
        {state?.previous && state.previous.items.length > 0 && (
          <div className="ai-chat-prev">
            <div className="ai-chat-divider">前の話({when(state.previous.startedAt)}〜)</div>
            {state.previous.items.map((it) => (
              <Item key={`p-${it.kind}-${it.id}`} it={it} busy={busyIds} onLine={lineToTask} onCard={cardToTask} onApply={applyCard} onDismiss={dismiss} />
            ))}
            <div className="ai-chat-divider">ここから新しい話</div>
          </div>
        )}
        {!state?.previous && items.length === 0 && !pendingText && state?.key.set && (
          <div className="ai-empty">
            思いついた事を、そのまま書いてください。受付がタスクの札を出します。自分の発言も「タスクにする」で1回でタスクになります
          </div>
        )}
        {items.map((it) => (
          <Item key={`${it.kind}-${it.id}`} it={it} busy={busyIds} onLine={lineToTask} onCard={cardToTask} onApply={applyCard} onDismiss={dismiss} />
        ))}
        {pendingText && (
          <div className="ai-msg me ai-chat-msg">
            <div className="ai-msg-head">
              <span className="ai-msg-who">あなた</span>
            </div>
            <div className="ai-msg-body">{pendingText}</div>
          </div>
        )}
        {writing && (
          <div className="ai-msg ai ai-chat-msg live">
            <div className="ai-msg-head">
              <span className="ai-msg-who">受付</span>
            </div>
            {live ? (
              <div className="ai-msg-body">
                <CommentBody text={live} />
              </div>
            ) : null}
            <div className="ai-chat-typing" role="status">
              {liveTool ? (TOOL_LABEL[liveTool] ?? "調べています…") : live ? "" : "考えています…"}
            </div>
          </div>
        )}
        {notices.map((n, i) => (
          <div key={i} className="ai-chat-notice" role="status">
            {n}
          </div>
        ))}
      </div>
      <div className="ai-chat-compose">
        {stopped && <div className="ai-chat-notice">今月の上限({state?.spend.cap}ドル)に近いので止めています。来月の1日に戻ります。自分の発言をタスクにする事はできます</div>}
        <PhotoThumbs picks={picks} />
        <AutoTextarea
          value={text}
          onChange={(e) => changeText(e.target.value)}
          onPaste={(e) => pastePhotos(e, picks)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={keyMissing ? "鍵を入れると話せます" : "受付に話す(思いついた事をそのまま)"}
          aria-label="受付に話す"
          disabled={!!keyMissing || stopped}
          minHeight={phone ? 44 : 56}
        />
        <div className="ai-chat-send">
          {!keyMissing && !stopped && <PhotoButton picks={picks} label="受付への発言に写真を添える" />}
          <span className="ai-hint">{phone ? "札を押すとタスクになります" : "⌘/Ctrl+Enter で送る。札を押すとタスクになります"}</span>
          <button type="button" className="btn small primary" disabled={!canSend} onClick={() => void send()} onPointerDown={(e) => e.preventDefault()}>
            {sending ? "返事を待っています…" : "送る"}
          </button>
        </div>
      </div>
    </section>
  );
}

function Item({
  it,
  busy,
  onLine,
  onCard,
  onApply,
  onDismiss,
}: {
  it: ChatItem;
  busy: Set<string>;
  onLine: (id: number) => void;
  onCard: (id: number) => void;
  onApply: (id: number) => void;
  onDismiss: (id: number) => void;
}) {
  if (it.kind === "human")
    return (
      <div className="ai-msg me ai-chat-msg">
        <div className="ai-msg-head">
          <span className="ai-msg-who">あなた</span>
          <time dateTime={it.at}>{when(it.at)}</time>
        </div>
        {it.images && it.images.length > 0 && <ChatPhotos images={it.images} />}
        {it.text && <div className="ai-msg-body">{it.text}</div>}
        <div className="ai-chat-actions">
          {it.task ? (
            <button type="button" className="ai-link" onClick={() => openTask(it.task!.id)}>
              #{it.task.seq} にしました
            </button>
          ) : it.text.trim() ? (
            <button type="button" className="btn small" disabled={busy.has(`line-${it.id}`)} onClick={() => onLine(it.id)}>
              タスクにする
            </button>
          ) : null}
        </div>
      </div>
    );
  if (it.kind === "ai")
    return (
      <div className="ai-msg ai ai-chat-msg">
        <div className="ai-msg-head">
          <span className="ai-msg-who">受付</span>
          <time dateTime={it.at}>{when(it.at)}</time>
        </div>
        <div className="ai-msg-body">
          <CommentBody text={it.text} />
        </div>
      </div>
    );
  if (it.kind === "change") {
    const key = `card-${it.id}`;
    return (
      <div className={`ai-chat-card change${it.applied ? " done" : ""}${it.dismissed ? " dismissed" : ""}`}>
        <div className="ai-chat-card-head">
          <span className="ai-chat-card-tag">直す札</span>
          <span className="ai-chat-card-who">#{it.seq}</span>
        </div>
        <div className="ai-chat-card-title">{it.title}</div>
        {it.lines.length > 0 && (
          <ul className="ai-chat-change" aria-label="変わる所">
            {it.lines.map((l) => (
              <li key={l.field}>
                <span className="ai-chat-change-label">{l.label}</span> {l.fromText} → <b>{l.toText}</b>
              </li>
            ))}
          </ul>
        )}
        {it.comment && (
          <details className="ai-chat-card-desc">
            <summary>足すコメント</summary>
            <CommentBody text={it.comment} />
          </details>
        )}
        <div className="ai-chat-actions">
          {it.applied ? (
            it.task ? (
              <button type="button" className="ai-link" onClick={() => openTask(it.task!.id)}>
                #{it.seq} を直しました
              </button>
            ) : (
              <span className="ai-hint">直しました</span>
            )
          ) : it.dismissed ? (
            <span className="ai-hint">外しました</span>
          ) : (
            <>
              <button type="button" className="btn small primary" disabled={busy.has(key)} onClick={() => onApply(it.id)}>
                直す
              </button>
              <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => onDismiss(it.id)}>
                外す
              </button>
            </>
          )}
        </div>
      </div>
    );
  }
  const dates = [it.scheduledDate && `${md(it.scheduledDate)} にやる`, it.dueDate && `${md(it.dueDate)} まで`].filter(Boolean).join("・");
  const key = `card-${it.id}`;
  return (
    <div className={`ai-chat-card${it.task ? " done" : ""}${it.dismissed ? " dismissed" : ""}`}>
      <div className="ai-chat-card-head">
        <span className="ai-chat-card-tag">札</span>
        <span className="ai-chat-card-who">{it.assigneeLabel}</span>
        {dates && <span className="ai-chat-card-when">{dates}</span>}
      </div>
      <div className="ai-chat-card-title">{it.title}</div>
      {it.description && (
        <details className="ai-chat-card-desc">
          <summary>説明</summary>
          <CommentBody text={it.description} />
        </details>
      )}
      {!!it.photos && !it.dismissed && <div className="ai-chat-card-photos">{it.task ? `写真 ${it.photos}枚を付けました` : `押すと、写真 ${it.photos}枚も付けます`}</div>}
      <div className="ai-chat-actions">
        {it.task ? (
          <button type="button" className="ai-link" onClick={() => openTask(it.task!.id)}>
            #{it.task.seq} にしました
          </button>
        ) : it.dismissed ? (
          <span className="ai-hint">外しました</span>
        ) : (
          <>
            <button type="button" className="btn small primary" disabled={busy.has(key)} onClick={() => onCard(it.id)}>
              タスクにする
            </button>
            <button type="button" className="btn small" disabled={busy.has(key)} onClick={() => onDismiss(it.id)}>
              外す
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** 発言に添えた写真(#1177)。押すと、大きく開く */
function ChatPhotos({ images }: { images: { id: string; width: number | null; height: number | null }[] }) {
  return (
    <ul className="ai-chat-photos" aria-label={`添えた写真 ${images.length}枚`}>
      {images.map((img, i) => (
        <li key={img.id}>
          <a href={`/api/chat/images/${img.id}`} target="_blank" rel="noopener">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/chat/images/${img.id}`} alt={`添えた写真 ${i + 1}`} loading="lazy" width={img.width ?? undefined} height={img.height ?? undefined} />
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * API の鍵を入れる欄。鍵は Claude Console(console.anthropic.com)で人間が作る。
 * 入れた鍵の文字は、二度と画面に出さない
 */
function KeyBox({ onDone, hasKey }: { onDone: () => void; hasKey: boolean }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (value: string | null) => {
    setBusy(true);
    try {
      const data = await postJson("/api/chat/key", { key: value });
      setKey("");
      showToast({ text: typeof data.warning === "string" ? data.warning : value ? "鍵を入れました" : "鍵を外しました" });
      onDone();
    } catch (e) {
      showToast({ text: e instanceof Error ? e.message : "入れられませんでした", tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ai-chat-key">
      {!hasKey && (
        <ol>
          <li>パソコンかスマホで、Claude Console(console.anthropic.com)を開く</li>
          <li>API Keys で鍵を1本作る。Workspace は「Default」など1つを選ぶ。出た鍵(sk-ant- で始まる)をコピーする</li>
          <li>下の欄に貼って「入れる」を押す。鍵が使えるかを、その場で確かめます</li>
        </ol>
      )}
      <div className="ai-chat-key-row">
        <input
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={hasKey ? "新しい鍵を貼る" : "sk-ant-..."}
          aria-label="Claude の API の鍵"
        />
        <button type="button" className="btn small primary" disabled={!key.trim() || busy} onClick={() => void save(key)}>
          入れる
        </button>
        {hasKey && (
          <button type="button" className="btn small" disabled={busy} onClick={() => void save(null)}>
            外す
          </button>
        )}
      </div>
      <div className="ai-hint">鍵の文字は、ここに二度と出しません。チャットやタスクにも書かないでください</div>
    </div>
  );
}
