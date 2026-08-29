"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import AutoTextarea from "./AutoTextarea";
import CommentBody from "./CommentBody";
import CopyButton from "./CopyButton";
import { REFRESH_EVENT } from "./QuickAdd";
import StatusPicker from "./StatusPicker";
import { actorInfo, STATUS_LABELS, type ApiActivity, type ApiTask } from "./types";

const ACTION_LABELS: Record<string, string> = {
  create: "作成",
  update: "更新",
  status_change: "ステータス変更",
  delete: "削除",
  comment: "コメント",
};

function describeActivity(item: ApiActivity): string {
  const detail = item.detail ? (JSON.parse(item.detail) as Record<string, unknown>) : {};
  if (item.action === "comment") return String(detail.text ?? "");
  if (item.action === "status_change") {
    return `${STATUS_LABELS[String(detail.from)] ?? detail.from} → ${
      STATUS_LABELS[String(detail.to)] ?? detail.to
    }`;
  }
  if (item.action === "update") return Object.keys(detail).join(", ");
  return "";
}

/** 「たった今 / n分前 / n時間前 / 昨日 / M/D HH:mm」の相対表示 */
function relativeTime(iso: string): string {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return "たった今";
  if (min < 60) return `${min}分前`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}時間前`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "昨日";
  if (days < 7) return `${days}日前`;
  return d.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function commentText(item: ApiActivity): string {
  try {
    const detail = item.detail ? (JSON.parse(item.detail) as Record<string, unknown>) : {};
    return String(detail.text ?? "");
  } catch {
    return "";
  }
}

function formFrom(t: ApiTask) {
  return {
    title: t.title,
    description: t.description ?? "",
    status: t.status,
    dueDate: t.dueDate ?? "",
    scheduledDate: t.scheduledDate ?? "",
    project: t.project ?? "",
    tags: t.tags.join(", "),
    estimateMin: t.estimateMin?.toString() ?? "",
    assigneeType: t.assigneeType,
    priority: t.priority?.toString() ?? "",
    acceptance: t.acceptance ?? "",
    waitingFor: t.waitingFor ?? "",
    links: t.links.join("\n"),
  };
}

const EMPTY_FORM = {
  title: "",
  description: "",
  status: "inbox",
  dueDate: "",
  scheduledDate: "",
  project: "",
  tags: "",
  estimateMin: "",
  assigneeType: "human",
  priority: "",
  acceptance: "",
  waitingFor: "",
  links: "",
};

export default function TaskDetail({
  id,
  initial,
  onClose,
}: {
  id: string;
  initial?: ApiTask;
  onClose?: () => void;
}) {
  const router = useRouter();
  // 一覧から渡されたデータで即描画し、履歴だけ後から取得する(モーダルの体感速度対策)
  const [task, setTask] = useState<ApiTask | null>(initial ?? null);
  const [activity, setActivity] = useState<ApiActivity[] | null>(null);
  const [children, setChildren] = useState<ApiTask[]>([]);
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [newLink, setNewLink] = useState("");
  const [notFound, setNotFound] = useState(false);
  const [comment, setComment] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const lastSavedRef = useRef<string | null>(null);
  const [form, setForm] = useState(initial ? formFrom(initial) : EMPTY_FORM);
  // 詳細セクションは値が入っている場合に開いた状態で始める
  const [moreOpen, setMoreOpen] = useState(
    !!(initial && (initial.project || initial.tags.length || initial.estimateMin || initial.acceptance))
  );
  // ユーザーが編集を始めたらサーバー値でフォームを上書きしない
  const dirty = useRef(false);
  // 説明欄: 表示はリッチレンダリング、クリックで編集モード
  const [editingDesc, setEditingDesc] = useState(false);

  const load = useCallback(
    async (refreshForm: boolean) => {
      const res = await fetch(`/api/tasks/${id}`);
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (res.status === 404) {
        setNotFound(true);
        return;
      }
      const data = await res.json();
      const t: ApiTask = data.task;
      setTask(t);
      setActivity(data.activity);
      setChildren(data.children ?? []);
      // initial(一覧のキャッシュ)が古い可能性があるため、未編集ならサーバー値で更新する
      if (refreshForm || !dirty.current) setForm(formFrom(t));
    },
    [id, router]
  );

  useEffect(() => {
    // initial がある場合はフォームを上書きせず履歴のみ取得する
    load(!initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  // 自動保存: 編集が止まって0.7秒後に変更をPATCHする(保存ボタンなし)
  const buildPayload = (f: typeof form) =>
    JSON.stringify({
      title: f.title,
      description: f.description,
      status: f.status,
      dueDate: f.dueDate,
      scheduledDate: f.scheduledDate,
      project: f.project,
      tags: f.tags
        .split(",")
        .map((t) => t.trim().replace(/^#/, ""))
        .filter(Boolean),
      estimateMin: f.estimateMin ? Number(f.estimateMin) : null,
      assigneeType: f.assigneeType,
      priority: f.priority === "" ? null : Number(f.priority),
      acceptance: f.acceptance,
      waitingFor: f.waitingFor,
      links: f.links
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    });

  useEffect(() => {
    if (!dirty.current) return;
    if (!form.title.trim()) return; // タイトル空では保存しない
    const timer = setTimeout(async () => {
      const payload = buildPayload(form);
      if (payload === lastSavedRef.current) return;
      setSaveState("saving");
      const res = await fetch(`/api/tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: payload,
      });
      if (res.ok) {
        lastSavedRef.current = payload;
        setSaveState("saved");
        window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      } else {
        setSaveState("idle");
      }
    }, 700);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, id]);

  // デバウンス中に閉じられても編集を失わない: アンマウント時に未保存分を即時flushする
  const formRef = useRef(form);
  formRef.current = form;
  useEffect(() => {
    return () => {
      if (!dirty.current) return;
      const f = formRef.current;
      if (!f.title.trim()) return;
      const payload = buildPayload(f);
      if (payload === lastSavedRef.current) return;
      // keepalive付きでページ遷移中でも送り切る
      fetch(`/api/tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      })
        .then(() => window.dispatchEvent(new CustomEvent(REFRESH_EVENT)))
        .catch(() => {
          // 閉じた後の失敗は通知先がない。次回ポーリングでサーバー値に戻る
        });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const remove = async () => {
    if (!confirm("このタスクを削除しますか?")) return;
    await fetch(`/api/tasks/${id}`, { method: "DELETE" });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    if (onClose) onClose();
    else router.push("/inbox");
  };

  const addSubtask = async () => {
    const title = subtaskTitle.trim();
    if (!title) return;
    // サブタスクは親と同じステータスで作る(親がDone/Archivedならtodo)。
    // 親Inboxの子が突然Todoビューに現れる違和感を防ぐ
    const childStatus =
      task && !["done", "archived"].includes(task.status) ? task.status : "todo";
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, parentId: id, status: childStatus }),
    });
    if (res.ok) {
      setSubtaskTitle("");
      load(false);
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    }
  };

  const toggleChild = async (child: ApiTask) => {
    await fetch(`/api/tasks/${child.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: child.status === "done" ? "todo" : "done" }),
    });
    load(false);
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };

  const [posting, setPosting] = useState(false);
  const postComment = async () => {
    const text = comment.trim();
    if (!text || posting) return;
    setPosting(true);
    try {
      const res = await fetch(`/api/tasks/${id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (res.ok) {
        setComment("");
        load(false);
      }
    } finally {
      setPosting(false);
    }
  };

  if (notFound) return <div className="empty">タスクが見つかりません</div>;
  if (!task) return <div className="empty">読み込み中…</div>;

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    dirty.current = true;
    setForm((prev) => ({ ...prev, [key]: e.target.value }));
  };

  const linkLines = form.links
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const setField = (key: keyof typeof form, value: string) => {
    dirty.current = true;
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <>
      <div className="modal-head">
        {task?.seq != null && (
          <>
            <CopyButton text={`#${task.seq} ${form.title}`} title="ID+タスク名をコピー" />
            <span className="task-id">#{task.seq}</span>
          </>
        )}
        {saveState !== "idle" && (
          <span className={`save-state ${saveState}`}>
            {saveState === "saving" ? "保存中…" : "✓ 保存済み"}
          </span>
        )}
      </div>
      <input
        className="title-input"
        value={form.title}
        onChange={set("title")}
        placeholder="タスク名"
      />
      {editingDesc || !form.description.trim() ? (
        <AutoTextarea
          className="desc-input"
          value={form.description}
          onChange={set("description")}
          placeholder="説明を追加…(**太字** `code` ```ブロック``` - 箇条書き)"
          minHeight={44}
          autoFocus={editingDesc}
          onBlur={() => setEditingDesc(false)}
        />
      ) : (
        <div
          className="desc-render"
          title="クリックで編集"
          onClick={(e) => {
            // リンクのクリックは編集モードに入らずそのまま開く
            if ((e.target as HTMLElement).closest("a")) return;
            setEditingDesc(true);
          }}
        >
          <CommentBody text={form.description} />
        </div>
      )}
      <div className="meta-row">
        <StatusPicker
          status={form.status}
          withLabel
          onChange={(next) => setField("status", next)}
        />
        <label className="meta-chip" title="期限">
          期限
          <input type="date" value={form.dueDate} onChange={set("dueDate")} />
        </label>
        <span className="due-quick">
          {(() => {
            const d = new Date();
            const fmt = (dd: Date) =>
              `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, "0")}-${String(dd.getDate()).padStart(2, "0")}`;
            const tomorrow = new Date(d);
            tomorrow.setDate(d.getDate() + 1);
            const week = new Date(d);
            week.setDate(d.getDate() + 7);
            return (
              <>
                <button onClick={() => setField("dueDate", fmt(d))}>今日</button>
                <button onClick={() => setField("dueDate", fmt(tomorrow))}>明日</button>
                <button onClick={() => setField("dueDate", fmt(week))}>+1w</button>
              </>
            );
          })()}
        </span>
        <label className="meta-chip" title="実行予定日">
          予定
          <input type="date" value={form.scheduledDate} onChange={set("scheduledDate")} />
        </label>
        <label className="meta-chip" title="優先度">
          <select value={form.priority} onChange={set("priority")}>
            <option value="">P: なし</option>
            <option value="0">P0 緊急</option>
            <option value="1">P1 高</option>
            <option value="2">P2 中</option>
            <option value="3">P3 低</option>
          </select>
        </label>
        <label className="meta-chip" title="担当">
          <select value={form.assigneeType} onChange={set("assigneeType")}>
            <option value="human">担当: 人間</option>
            <option value="ai">担当: AI</option>
          </select>
        </label>
      </div>
      <details className="more-fields" open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
        <summary>詳細(プロジェクト・タグ・見積り)</summary>
        <div className="form-grid">
          <label>プロジェクト</label>
          <input value={form.project} onChange={set("project")} />
          <label>タグ(カンマ区切り)</label>
          <input value={form.tags} onChange={set("tags")} placeholder="dev, home" />
          <label>見積り(分)</label>
          <input type="number" value={form.estimateMin} onChange={set("estimateMin")} />
          {form.assigneeType === "ai" && (
            <>
              <label>受け入れ条件</label>
              <AutoTextarea
                value={form.acceptance}
                onChange={set("acceptance")}
                placeholder="AI がこのタスクを完了と判断できる条件"
                minHeight={56}
              />
            </>
          )}
          {(form.status === "waiting" || form.status === "waiting_ext") && (
            <>
              <label>何を待っているか</label>
              <input
                value={form.waitingFor}
                onChange={set("waitingFor")}
                placeholder={form.status === "waiting_ext" ? "誰の・何待ちか" : ""}
              />
            </>
          )}
        </div>
      </details>
      <div className="links-list">
        <div className="section-heading">関連資料({linkLines.length})</div>
        {linkLines.map((link, li) => (
          <div key={`${link}-${li}`} className="link-item">
            <CopyButton text={link} title="パス/URLをコピー" />
            {/^https?:\/\//.test(link) ? (
              <a href={link} target="_blank" rel="noreferrer" className="link-text">
                {link}
              </a>
            ) : (
              <span className="link-text">{link}</span>
            )}
            <button
              className="link-remove"
              title="この資料を外す"
              onClick={() =>
                setField("links", linkLines.filter((_, i) => i !== li).join("\n"))
              }
            >
              ×
            </button>
          </div>
        ))}
        <input
          className="link-add"
          value={newLink}
          onChange={(e) => setNewLink(e.target.value)}
          placeholder="+ パス/URLを追加(Enter)"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              const v = newLink.trim();
              if (v) {
                setField("links", [...linkLines, v].join("\n"));
                setNewLink("");
              }
            }
          }}
        />
      </div>
      <div className="subtasks">
        <div className="section-heading">サブタスク({children.length})</div>
        {children.map((child) => (
          <div key={child.id} className={`subtask-row ${child.status === "done" ? "done" : ""}`}>
            <button
              className={`check ${child.status === "done" ? "checked" : ""}`}
              aria-label="サブタスク完了"
              onClick={() => toggleChild(child)}
            >
              <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 8.5 6.5 12 13 4.5" />
              </svg>
            </button>
            {child.seq !== null && <span className="task-id">#{child.seq}</span>}
            <button
              className="subtask-title subtask-open"
              title="サブタスクを開く"
              onClick={() => router.push(`/tasks/${child.id}`)}
            >
              {child.title}
            </button>
          </div>
        ))}
        <div className="subtask-add">
          <input
            value={subtaskTitle}
            onChange={(e) => setSubtaskTitle(e.target.value)}
            placeholder="+ サブタスクを追加(Enter)"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) addSubtask();
            }}
          />
        </div>
      </div>
      <div className="activity">
        <div className="section-heading">
          コメント({activity === null ? "…" : activity.filter((a) => a.action === "comment").length})
        </div>
        <div className="comment-box">
          <AutoTextarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="コメントを追加…(**太字** `code` ```ブロック``` - 箇条書き / Ctrl+Enterで送信)"
            minHeight={60}
            onKeyDown={(e) => {
              // Ctrl/Cmd+Enterで送信(IME変換確定は除外)。Enter単独は改行
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                e.preventDefault();
                postComment();
              }
            }}
          />
          <div className="comment-actions">
            <span className="comment-hint">Ctrl+Enterで送信</span>
            <button className="btn" onClick={postComment} disabled={posting || !comment.trim()}>
              {posting ? "送信中…" : "コメント"}
            </button>
          </div>
        </div>
        {activity === null ? (
          <div className="activity-item">読み込み中…</div>
        ) : (
          <div className="comments">
            {activity
              .filter((a) => a.action === "comment")
              .map((item) => {
                const who = actorInfo(item.actor);
                const text = commentText(item);
                return (
                  <div key={item.id} className={`comment-card ${who.kind}`}>
                    <div className="comment-head">
                      <span className={`actor-badge ${who.kind}`}>{who.label}</span>
                      <span className="comment-time" title={new Date(item.createdAt).toLocaleString("ja-JP")}>
                        {relativeTime(item.createdAt)}
                      </span>
                      <CopyButton text={text} title="コメントをコピー" />
                    </div>
                    <CommentBody text={text} />
                  </div>
                );
              })}
          </div>
        )}
        <details className="history-fold">
          <summary>
            変更履歴({activity === null ? "…" : activity.filter((a) => a.action !== "comment").length})
          </summary>
          {activity
            ?.filter((a) => a.action !== "comment")
            .map((item) => {
              const who = actorInfo(item.actor);
              return (
                <div key={item.id} className="activity-item">
                  <span className={`actor-badge ${who.kind}`}>{who.label}</span>{" "}
                  {ACTION_LABELS[item.action] ?? item.action}
                  {describeActivity(item) && <> — {describeActivity(item)}</>}{" "}
                  <span className="comment-time">{relativeTime(item.createdAt)}</span>
                </div>
              );
            })}
        </details>
      </div>
      <div className="danger-zone">
        <button className="btn danger" onClick={remove}>
          このタスクを削除
        </button>
      </div>
    </>
  );
}
