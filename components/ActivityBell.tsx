"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import type { EmbedProps } from "./bellTypes";
import { actorInfo, describeRelease, describeUpdate, STATUS_LABELS } from "./types";
import { useSecretaryName } from "./secretaryName";
import { useLayer } from "./useLayer";
import { hideAttachmentHint } from "@/lib/attachmentNoteText";
import { stripLegend } from "@/lib/reportDecisions";

interface FeedItem {
  id: number;
  taskId: string;
  actor: string;
  action: string;
  detail: string | null;
  createdAt: string;
  taskSeq: number | null;
  taskTitle: string | null;
}

const READ_KEY = "todo:activity-read-at";

const ACTION_LABELS: Record<string, string> = {
  create: "作成",
  update: "更新",
  status_change: "ステータス変更",
  delete: "削除",
  comment: "コメント",
  memo: "覚え書き",
  review: "報告への判断",
  claim: "着手宣言",
  release: "自動の戻し",
  unclaim: "占有を外した",
  reference: "型",
};

function describe(item: FeedItem): string {
  try {
    const detail = item.detail ? (JSON.parse(item.detail) as Record<string, unknown>) : {};
    if (item.action === "comment" || item.action === "memo") return stripLegend(String(detail.text ?? ""));
    if (item.action === "status_change") {
      return `${STATUS_LABELS[String(detail.from)] ?? detail.from} → ${
        STATUS_LABELS[String(detail.to)] ?? detail.to
      }`;
    }
    if (item.action === "update") return describeUpdate(detail);
    if (item.action === "review") {
      if (detail.result === "approve") return "完了にした";
      if (detail.result === "reject")
        return `続けて依頼${detail.reason ? `: ${stripLegend(hideAttachmentHint(String(detail.reason)))}` : ""}`;
      if (detail.result === "withdraw") return "取り下げた";
      if (detail.result === "takeover") return "自分で続けることにした";
      if (detail.result === "auto") return "自動で完了";
      if (detail.result === "undo")
        return detail.of === "withdraw" ? "取り下げを取り消した" : detail.of === "takeover" ? "「自分で続ける」を取り消した" : "完了を取り消した";
    }
    if (item.action === "release") return describeRelease(detail);
  } catch {
    // detailの破損は無視
  }
  return "";
}

function getReadAt(): string {
  try {
    return localStorage.getItem(READ_KEY) ?? "";
  } catch {
    return "";
  }
}

/** 更新履歴ベル。未読は「AIの操作」だけを数える */
export default function ActivityBell({ embedded = false, visible = false, onClose, onRequestOpen, onCount }: EmbedProps = {}) {
  const [feed, setFeed] = useState<FeedItem[]>([]);
  // 秘書の書き込みは、秘書の呼び名で出す(#1371)
  const secretary = useSecretaryName();
  const [openState, setOpenState] = useState(false);
  const open = embedded ? visible : openState;
  // 開いている間は画面の上の層として積む(キーと Escape は一番上の層だけが受ける)
  const isTopLayer = useLayer(open && !embedded);
  const setOpen = (v: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof v === "function" ? v(open) : v;
    if (!embedded) setOpenState(next);
    else if (next) onRequestOpen?.();
    else onClose?.();
  };
  const [readAt, setReadAt] = useState("");
  const [viewing, setViewing] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  // 15秒ごとの取得は、持っている最新より後の行だけにする(毎回100行・約50KBを取り直していた。#457)。
  // 開いた時・自分で書き換えた時は、題名の変更なども拾うよう100行を取り直す
  const feedRef = useRef<FeedItem[]>([]);
  const load = useCallback(async (full = true) => {
    try {
      const top = full ? 0 : Math.max(0, ...feedRef.current.map((a) => a.id));
      const res = await fetch(top ? `/api/activity?limit=100&after=${top}` : "/api/activity?limit=100");
      if (!res.ok) return;
      const rows = (await res.json()).activity as FeedItem[];
      if (top && rows.length === 0) return;
      const next = top ? [...rows, ...feedRef.current].slice(0, 100) : rows;
      feedRef.current = next;
      setFeed(next);
    } catch {
      // ベルはベストエフォート
    }
  }, []);

  useEffect(() => {
    setReadAt(getReadAt());
    load();
    const onRefresh = () => load();
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, [load]);

  usePolling(() => load(false));

  useEffect(() => {
    if (!open) {
      return;
    }
    load();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopLayer()) setOpen(false);
    };
    // 埋め込み時は親(AttentionBell)が外側クリックとEscapeを受け持つ(閉じた時の既読化はここで行う)
    if (!embedded) {
      window.addEventListener("mousedown", onDown);
      window.addEventListener("keydown", onKey);
    }
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      // パネルを閉じたら既読にする(毎回「すべて既読」を押させない)
      markAllRead();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const isUnread = (item: FeedItem) =>
    (item.actor.startsWith("ai:") || item.actor === "system") && item.createdAt > readAt;
  const unread = feed.filter(isUnread).length;

  const markAllRead = () => {
    const now = new Date().toISOString();
    setReadAt(now);
    try {
      localStorage.setItem(READ_KEY, now);
    } catch {
      // 保存できなくても表示上は既読にする
    }
  };


  useEffect(() => {
    onCount?.(unread);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unread]);
  return (
    <div className="bell-wrap" ref={ref}>
      {!embedded && (
      <button
          className="bell-btn"
          title="更新履歴(AI・自動処理の操作を未読としてカウント)"
          onClick={() => setOpen((v) => !v)}
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 2a4 4 0 0 0-4 4v2.5L2.5 11h11L12 8.5V6a4 4 0 0 0-4-4Z" />
            <path d="M6.5 13.5a1.5 1.5 0 0 0 3 0" />
          </svg>
          {unread > 0 && <span className="bell-badge">{unread > 99 ? "99+" : unread}</span>}
        </button>
      )}
      {open && (
        <div className={`bell-panel ${embedded ? "embedded" : ""}`}>
          <div className="bell-panel-head">
            <span>更新履歴</span>
            {unread > 0 && (
              <button className="ghost-btn" onClick={markAllRead}>
                すべて既読
              </button>
            )}
          </div>
          <div className="bell-list">
            {feed.length === 0 && <div className="empty">履歴はまだありません</div>}
            {feed.map((item) => (
              <button
                key={item.id}
                className={`bell-item ${isUnread(item) ? "unread" : ""}`}
                onClick={() => {
                  setViewing(item.taskId);
                  setOpen(false);
                }}
              >
                <span className="bell-dot" />
                <span className="bell-body">
                  <span className="bell-line1">
                    <span className={`actor-badge ${actorInfo(item.actor).kind}`} title={item.actor}>
                      {actorInfo(item.actor, secretary).label}
                    </span>{" "}
                    {ACTION_LABELS[item.action] ?? item.action}
                    {item.taskSeq !== null && <span className="task-id"> #{item.taskSeq}</span>}
                  </span>
                  <span className="bell-line2">
                    {item.taskTitle ?? "(削除済みタスク)"}
                    {describe(item) && ` — ${describe(item)}`}
                  </span>
                  <span className="bell-time">
                    {new Date(item.createdAt).toLocaleString("ja-JP", {
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      {viewing && <TaskModal id={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
