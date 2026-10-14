"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import AutoTextarea from "./AutoTextarea";
import CommentBody from "./CommentBody";
import StatusIcon from "./StatusIcon";
import { REFRESH_EVENT } from "./QuickAdd";
import { usePolling } from "./usePolling";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";
import { actorInfo, STATUS_LABELS, type ApiTask } from "./types";
import { PHONE_MQ } from "./phone";

/** サーバーの FeedMessage / FeedThread / FeedColumn と同じ形(lib/aiFeed.ts) */
interface FeedMessage {
  key: string;
  actor: string;
  kind: "request" | "comment" | "report" | "question" | "reject";
  text: string;
  at: string;
  question?: { id: number; options: string[]; answer: string | null };
}
interface FeedThread {
  task: ApiTask;
  messages: FeedMessage[];
  earlier: number;
  lastAt: string;
  lastAiAt: string | null;
  openQuestionId: number | null;
  needsReview: boolean;
}
interface FeedColumn {
  id: string;
  label: string;
  project: string | null;
  threads: FeedThread[];
}

/** 頼み方。相談・調査はタグを付け、AIの完了で自動承認する(lib/tasks.ts の CONSULT_TAGS) */
const KINDS = [
  { id: "相談", tags: ["相談"] },
  { id: "調査", tags: ["調査"] },
  { id: "レビュー", tags: ["レビュー"] },
  { id: "作業", tags: [] as string[] },
] as const;
type Kind = (typeof KINDS)[number]["id"];

const SEEN_KEY = "todo:ai-seen";
const TAB_KEY = "todo:ai-tab";

function readSeen(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}
function writeSeen(ids: string[], at: string) {
  try {
    const cur = readSeen();
    for (const id of ids) cur[id] = at;
    localStorage.setItem(SEEN_KEY, JSON.stringify(cur));
  } catch {
    // 覚えられない端末では、未読の印が毎回出る
  }
}

const pad = (n: number) => String(n).padStart(2, "0");
/** 今日なら時刻だけ、ほかは月/日 と時刻 */
function when(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const hm = `${d.getHours()}:${pad(d.getMinutes())}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** 1行目を題名、残りを説明にする。1行目が長すぎる時は、全文を説明に残す */
function splitAsk(text: string): { title: string; description: string | null } {
  const [first, ...rest] = text.trim().split("\n");
  const head = first.trim();
  if (head.length > 80) return { title: `${head.slice(0, 80)}…`, description: text.trim() };
  const body = rest.join("\n").trim();
  return { title: head, description: body || null };
}

/**
 * AI画面(#196): 事業・プライベート・開発のAIに頼み、返事を読む。
 * Desktop で3人のAIを並べて使っていた形を、PCは3列・スマホはタブで再現する。
 * 返信・質問への回答・承認・差し戻しは、その場でできる(詳細を開かなくてよい)
 */
export default function AiView() {
  const router = useRouter();
  const [columns, setColumns] = useState<FeedColumn[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<string | null>(null);
  const [phone, setPhone] = useState(false);
  // 開いた時点の「読んだ時刻」。見ている間は未読の印を消さない(読み終える前に印が消えると、どれが新しいか分からない)
  const [seen, setSeen] = useState<Record<string, string>>({});
  const seenLoaded = useRef(false);

  useEffect(() => {
    const mq = window.matchMedia(PHONE_MQ);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener("change", on);
    try {
      setTab(localStorage.getItem(TAB_KEY));
    } catch {
      // 覚えた列が読めなければ先頭
    }
    return () => mq.removeEventListener("change", on);
  }, []);

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const my = ++loadSeq.current;
    try {
      const res = await fetchWithTimeout("/api/ai-feed");
      if (my !== loadSeq.current) return;
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { columns: FeedColumn[] };
      setColumns(data.columns);
      setFailed(false);
    } catch {
      if (my === loadSeq.current) setFailed(true);
    }
  }, [router]);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(REFRESH_EVENT, on);
    return () => window.removeEventListener(REFRESH_EVENT, on);
  }, [load]);
  usePolling(load);

  const active = columns?.find((c) => c.id === tab)?.id ?? columns?.[0]?.id ?? null;
  const visibleIds = useMemo(() => (columns ? (phone ? (active ? [active] : []) : columns.map((c) => c.id)) : []), [columns, phone, active]);

  // 初めて読めた時に、前回までの「読んだ時刻」を取り出し、見えている列は今読んだことにする
  useEffect(() => {
    if (!columns || !visibleIds.length) return;
    if (!seenLoaded.current) {
      seenLoaded.current = true;
      setSeen(readSeen());
    }
    writeSeen(visibleIds, new Date().toISOString());
  }, [columns, visibleIds]);

  // 初めて開くAIは、直近1日の発言だけを未読にする(前からのやりとりがすべて未読に並んだ)
  const dayAgo = useMemo(() => new Date(Date.now() - 86_400_000).toISOString(), [columns]);
  const isUnread = (c: FeedColumn, t: FeedThread) => !!t.lastAiAt && t.lastAiAt > (seen[c.id] ?? dayAgo);
  const unreadCount = (c: FeedColumn) => c.threads.filter((t) => isUnread(c, t)).length;

  const pickTab = (id: string) => {
    setTab(id);
    try {
      localStorage.setItem(TAB_KEY, id);
    } catch {
      // 覚えられなくても切り替えはできる
    }
  };

  const shown = columns ? (phone ? columns.filter((c) => c.id === active) : columns) : [];

  return (
    <div className="ai-page">
      <div className="page-header">
        <h1 className="view-title">AI</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
      {phone && columns && columns.length > 1 && (
        <div className="seg-control ai-tabs" role="tablist" aria-label="頼む相手">
          {columns.map((c) => {
            const n = unreadCount(c);
            return (
              <button key={c.id} type="button" role="tab" aria-selected={c.id === active} className={c.id === active ? "on" : ""} onClick={() => pickTab(c.id)}>
                {c.label}
                {n > 0 && <span className="ai-unread-count">{n}</span>}
              </button>
            );
          })}
        </div>
      )}
      {failed && !columns ? (
        <div className="empty">読み込めませんでした。電波の良い所で開き直してください</div>
      ) : !columns ? (
        <div className="empty">読み込み中…</div>
      ) : (
        <div className="ai-cols" style={{ "--ai-cols": shown.length } as React.CSSProperties}>
          {shown.map((c) => (
            <section key={c.id} className="ai-col" aria-label={c.label}>
              {!phone && (
                <h2 className="ai-col-title">
                  {c.label}
                  {unreadCount(c) > 0 && <span className="ai-unread-count">{unreadCount(c)}</span>}
                </h2>
              )}
              <AskBox col={c} onSent={load} />
              {c.threads.length === 0 && <div className="ai-empty">最近のやりとりはありません</div>}
              {c.threads.map((t) => (
                <Thread key={t.task.id} col={c} t={t} unread={isUnread(c, t)} onDone={load} />
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/** 列の上の「頼む」欄。書くと、そのAIの名指しタスクになる */
function AskBox({ col, onSent, followUp }: { col: FeedColumn; onSent: () => void; followUp?: ApiTask }) {
  const [text, setText] = useState("");
  const [kind, setKind] = useState<Kind>(() => {
    const tags = followUp?.tags ?? [];
    return (KINDS.find((k) => k.tags.some((tag) => tags.includes(tag)))?.id ?? (followUp ? "作業" : "相談")) as Kind;
  });
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const { title, description } = splitAsk(text);
    const tags = [...(KINDS.find((k) => k.id === kind)?.tags ?? [])];
    // 終わったタスクの続きは、新しいタスクにして元の番号を書く(終わった物へのコメントは、AIの作業キューに出ない)
    const desc = followUp ? [`#${followUp.seq}「${followUp.title}」の続き`, description].filter(Boolean).join("\n\n") : description;
    try {
      const res = await fetchWithTimeout("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          description: desc,
          status: "todo",
          assigneeType: "ai",
          assigneeId: col.id,
          tags,
          ...(followUp?.project ?? col.project ? { project: followUp?.project ?? col.project } : {}),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? String(res.status));
      setText("");
      showToast({ text: `#${data?.task?.seq ?? ""} を${col.label}に頼みました` });
      onSent();
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    } catch (e) {
      showToast({ text: `頼めませんでした: ${jaError((e as Error).message)}`, tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`ai-ask${followUp ? " follow" : ""}`}>
      <div className="ai-kinds" role="group" aria-label="頼み方">
        {KINDS.map((k) => (
          <button key={k.id} type="button" className={`ai-kind${kind === k.id ? " on" : ""}`} aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>
            {k.id}
          </button>
        ))}
      </div>
      <AutoTextarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder={followUp ? "続けて頼むこと" : `${col.label}に頼む(1行目が題名)`}
        aria-label={followUp ? `#${followUp.seq} の続きを${col.label}に頼む` : `${col.label}に頼む`}
        minHeight={followUp ? 40 : 52}
      />
      <div className="ai-ask-foot">
        <span className="ai-hint">{kind === "相談" || kind === "調査" ? "答えが届いたら自動で承認します" : "終わったら検収します"}</span>
        <button type="button" className="btn small primary" disabled={!text.trim() || busy} onClick={() => void send()}>
          {busy ? "送っています…" : "頼む"}
        </button>
      </div>
    </div>
  );
}

function Thread({ col, t, unread, onDone }: { col: FeedColumn; t: FeedThread; unread: boolean; onDone: () => void }) {
  const task = t.task;
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [follow, setFollow] = useState(false);

  const post = async (url: string, body: unknown, ok: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      const res = await fetchWithTimeout(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? String(res.status));
      showToast({ text: ok });
      onDone();
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      return true;
    } catch (e) {
      showToast({ text: jaError((e as Error).message), tone: "error" });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const answer = (qid: number, text: string) => post(`/api/questions/${qid}/answer`, { answer: text }, `#${task.seq} に答えました`);
  const sendReply = async () => {
    if (!reply.trim()) return;
    if (await post(`/api/tasks/${task.id}/comments`, { text: reply.trim() }, `#${task.seq} に返信しました`)) setReply("");
  };
  const review = async (action: "approve" | "reject") => {
    if (action === "reject" && !reply.trim()) return;
    const ok = await post(`/api/review/${task.id}`, action === "approve" ? { action } : { action, reason: reply.trim() }, action === "approve" ? `#${task.seq} を承認しました` : `#${task.seq} を差し戻しました`);
    if (ok) {
      setReply("");
      setRejecting(false);
    }
  };

  const openQ = t.openQuestionId != null ? t.messages.find((m) => m.question?.id === t.openQuestionId) : undefined;
  const done = task.status === "done";

  return (
    <article className={`ai-thread${unread ? " unread" : ""}`}>
      <button type="button" className="ai-thread-head" onClick={() => openTask(task.id, task)}>
        <StatusIcon status={task.status} size={13} />
        <span className="ai-thread-seq">#{task.seq}</span>
        <span className="ai-thread-title">{task.title}</span>
        {unread && <span className="ai-dot" aria-label="未読" />}
      </button>
      <div className="ai-thread-meta">
        {STATUS_LABELS[task.status] ?? task.status}
        {t.needsReview && <span className="ai-badge review">検収待ち</span>}
        {openQ && <span className="ai-badge ask">質問あり</span>}
        {task.tags.map((tag) => (
          <span key={tag} className="ai-tag">
            #{tag}
          </span>
        ))}
      </div>
      {t.earlier > 0 && (
        <button type="button" className="ai-earlier" onClick={() => openTask(task.id, task)}>
          前のやりとり {t.earlier}件を詳細で読む
        </button>
      )}
      <div className="ai-msgs">
        {t.messages.map((m) => (
          <div key={m.key} className={`ai-msg ${m.actor === "human" ? "me" : "ai"} kind-${m.kind}`}>
            <div className="ai-msg-head">
              <span className="ai-msg-who">{m.kind === "request" ? "依頼" : actorInfo(m.actor).label}</span>
              {m.kind === "report" && <span className="ai-badge">完了報告</span>}
              {m.kind === "question" && <span className="ai-badge ask">質問</span>}
              {m.kind === "reject" && <span className="ai-badge">差し戻し</span>}
              <time dateTime={m.at}>{when(m.at)}</time>
            </div>
            <div className="ai-msg-body">
              <CommentBody text={m.text.replace(/^✅ 完了報告\n/, "")} />
            </div>
            {m.question?.answer != null && <div className="ai-answered">回答: {m.question.answer}</div>}
          </div>
        ))}
      </div>

      {openQ?.question ? (
        <div className="ai-act">
          {openQ.question.options.length > 0 && (
            <div className="ai-options">
              {openQ.question.options.map((o) => (
                <button key={o} type="button" className="btn small" disabled={busy} onClick={() => void answer(openQ.question!.id, o)}>
                  {o}
                </button>
              ))}
            </div>
          )}
          <ReplyBox value={reply} onChange={setReply} placeholder="ほかの答えを書く" busy={busy} label="答える" onSend={async () => {
            if (reply.trim() && (await answer(openQ.question!.id, reply.trim()))) setReply("");
          }} />
        </div>
      ) : t.needsReview ? (
        <div className="ai-act">
          {rejecting ? (
            <ReplyBox value={reply} onChange={setReply} placeholder="直してほしい点" busy={busy} label="差し戻す" onSend={() => void review("reject")} onCancel={() => setRejecting(false)} />
          ) : (
            <div className="ai-options">
              <button type="button" className="btn small primary" disabled={busy} onClick={() => void review("approve")}>
                承認
              </button>
              <button type="button" className="btn small" disabled={busy} onClick={() => setRejecting(true)}>
                差し戻す
              </button>
            </div>
          )}
        </div>
      ) : done ? (
        <div className="ai-act">
          {follow ? (
            <AskBox col={col} followUp={task} onSent={() => {
              setFollow(false);
              onDone();
            }} />
          ) : (
            <button type="button" className="btn small" onClick={() => setFollow(true)}>
              続けて頼む
            </button>
          )}
        </div>
      ) : (
        <div className="ai-act">
          <ReplyBox value={reply} onChange={setReply} placeholder={`${col.label}に返信`} busy={busy} label="返信" onSend={() => void sendReply()} />
        </div>
      )}
    </article>
  );
}

function ReplyBox({
  value,
  onChange,
  placeholder,
  busy,
  label,
  onSend,
  onCancel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  busy: boolean;
  label: string;
  onSend: () => void;
  onCancel?: () => void;
}) {
  return (
    <div className="ai-reply">
      <AutoTextarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSend();
          }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        minHeight={36}
      />
      <div className="ai-reply-btns">
        {onCancel && (
          <button type="button" className="btn small" onClick={onCancel}>
            やめる
          </button>
        )}
        <button type="button" className="btn small primary" disabled={!value.trim() || busy} onClick={onSend}>
          {label}
        </button>
      </div>
    </div>
  );
}
