"use client";

import { useEffect, useState } from "react";
import { STATUS_LABELS, type ApiTask } from "./types";
import { openTask } from "./taskActions";

interface CaptureInfo {
  attachments: { id: string; position: number; width: number | null; height: number | null }[];
  derived: { id: string; seq: number | null; title: string; status: string }[];
  spoken: boolean;
  source: { id: string; seq: number | null; title: string; photos: number; spoken: boolean } | null;
}

/**
 * タスク詳細の写真(#239)。取り込みには写真と作ったタスクを、取り込みから作ったタスクには元の取り込みを出す。
 * 写真を押すと大きく開く(画面いっぱい。押すと閉じる)。声の取り込み(#246)の話した内容は説明に出るので、ここには出さない
 */
export default function PhotoSection({ task }: { task: ApiTask }) {
  const isCapture = task.tags.includes("取り込み");
  const [info, setInfo] = useState<CaptureInfo | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!isCapture && !task.sourceTaskId) return;
    let alive = true;
    void fetch(`/api/tasks/${task.id}/capture`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: CaptureInfo | null) => {
        if (alive && d) setInfo(d);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [task.id, isCapture, task.sourceTaskId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  if (!info) return null;
  const { attachments, derived, source, spoken } = info;
  if (!attachments.length && !derived.length && !source && !isCapture) return null;

  return (
    <div className="photo-section">
      {attachments.length > 0 && (
        <>
          <div className="section-heading">写真({attachments.length}枚)</div>
          <ul className="photo-grid">
            {attachments.map((a) => (
              <li key={a.id}>
                <button type="button" className="photo-thumb" onClick={() => setOpen(a.id)} aria-label={`${a.position}枚目を大きく見る`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/attachments/${a.id}`} alt={`${a.position}枚目`} loading="lazy" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {isCapture && attachments.length === 0 && !spoken && (
        <p className="photo-note">写真は、取り込みと作ったタスクが片付いて30日たったので消しました。</p>
      )}
      {derived.length > 0 && (
        <>
          <div className="section-heading">この取り込みから作ったタスク({derived.length})</div>
          <ul className="photo-derived">
            {derived.map((d) => (
              <li key={d.id}>
                <button type="button" className="link-btn" onClick={() => openTask(d.id)}>
                  #{d.seq} {d.title}
                </button>
                <span className="photo-status">{STATUS_LABELS[d.status] ?? d.status}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {source && (
        <p className="photo-source">
          {source.photos > 0 ? "写真" : source.spoken ? "話した内容" : "取り込み"}から作ったタスクです。{" "}
          <button type="button" className="link-btn" onClick={() => openTask(source.id)}>
            {source.photos > 0 ? `元の写真(#${source.seq}・${source.photos}枚)を開く` : `元の取り込み(#${source.seq})を開く`}
          </button>
        </p>
      )}
      {open && (
        <div className="photo-lightbox" role="dialog" aria-label="写真" onClick={() => setOpen(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/attachments/${open}`} alt="写真" />
          <button type="button" className="photo-close" aria-label="閉じる">
            ×
          </button>
        </div>
      )}
    </div>
  );
}
