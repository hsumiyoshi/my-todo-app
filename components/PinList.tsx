"use client";

import { useEffect, useState } from "react";
import { openTask, patchTask, showToast } from "./taskActions";
import { STATUS_LABELS, type PinnedItem } from "./types";

/**
 * ピン留め(#705)。人間が一時の作業台に置いたタスク。
 * ホライズンの一番上(PinStrip)と、サイドバー・スマホのメニュー(PinNavList)に、付けた順に出す。
 * 付け外しは詳細の「ピン」ボタンと、ホライズンの列の「外す」。状態・担当・やる日は変えない
 */

const short = (title: string, n = 40) => (title.length > n ? `${title.slice(0, n)}…` : title);

/** ピンを付ける・外す。送信待ちの列を通す(圏外でも消えない)。結果をトーストで返す */
export async function togglePin(task: { id: string; seq: number | null; title: string }, on: boolean): Promise<boolean> {
  const res = await patchTask(task.id, { pinned: on }, { quiet: true, label: `#${task.seq ?? ""} のピン` });
  const name = short(task.title, 18);
  if (res.ok) {
    showToast({
      text: on ? `「${name}」をピン留めしました。ホライズンの一番上とメニューに出ます` : `「${name}」のピンを外しました`,
    });
    return true;
  }
  if (res.queued) showToast({ text: "送れなかったため送信待ちにしました。つながったら自動で送ります" });
  return false;
}

/** 状態の札。Todo は出さない(いちばん多いので、違う物だけ目に入るように) */
function StatusTag({ status }: { status: string }) {
  if (status === "todo") return null;
  return <span className={`pin-status ${status}`}>{STATUS_LABELS[status] ?? status}</span>;
}

/** 外した直後は、取り直しを待たずに列から消す(押した手応えを返す)。次の取得で正しい列に戻る */
function useHidden(pins: PinnedItem[]) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  useEffect(() => setHidden(new Set()), [pins]);
  return {
    visible: pins.filter((p) => !hidden.has(p.id)),
    hide: (id: string) => setHidden((h) => new Set(h).add(id)),
    show: (id: string) =>
      setHidden((h) => {
        const next = new Set(h);
        next.delete(id);
        return next;
      }),
  };
}

/** ホライズンの一番上の列。ピンが無い時は何も出さない */
export function PinStrip({ pins }: { pins: PinnedItem[] }) {
  const { visible, hide, show } = useHidden(pins);
  if (visible.length === 0) return null;
  return (
    <section className="pin-strip" aria-label="ピン留め">
      <div className="pin-strip-head">
        <span className="pin-strip-label">ピン留め</span>
        <span className="nav-count">{visible.length}</span>
      </div>
      <ul className="pin-strip-list">
        {visible.map((p) => (
          <li key={p.id} className="pin-strip-item">
            <button type="button" className="pin-open" onClick={() => openTask(p.id)} title={p.title}>
              <span className="task-id">#{p.seq}</span>
              <span className="pin-title">{p.title}</span>
              <StatusTag status={p.status} />
              {p.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
            </button>
            <button
              type="button"
              className="pin-off"
              aria-label={`#${p.seq} のピンを外す`}
              title="ピンを外す"
              onClick={async () => {
                hide(p.id);
                if (!(await togglePin(p, false))) show(p.id);
              }}
            >
              外す
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** サイドバー・スマホのメニューの列。押すとタスクを開く */
export function PinNavList({
  pins,
  itemClass,
  labelClass,
  onOpen,
}: {
  pins: PinnedItem[];
  itemClass: string;
  labelClass: string;
  onOpen?: () => void;
}) {
  return (
    <>
      {pins.map((p) => (
        <button
          key={p.id}
          type="button"
          className={`${itemClass} nav-pin`}
          title={p.title}
          onClick={() => {
            onOpen?.();
            openTask(p.id);
          }}
        >
          <PinIcon />
          <span className={labelClass}>{short(p.title, 28)}</span>
        </button>
      ))}
    </>
  );
}

export function PinIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      className="pin-icon"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 1.8h4l-.6 4.2 2.6 2.4H4l2.6-2.4z" />
      <path d="M8 8.4v5.8" />
    </svg>
  );
}
