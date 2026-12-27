"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type { RefPeek } from "@/lib/refState";
import { fetchWithTimeout, openTask } from "./taskActions";
import { guardLastTap } from "./tapGuard";
import { useLayer } from "./useLayer";

/**
 * 番号を押した時の小さな窓(#1753)。題名・状態と、思い出すための3行を出す。3行は、頭の地図(#1744)の枝と同じ。
 * 読んでいる場所を動かさない。スマホは画面の下、広い画面は番号のすぐ下に出す。
 * 1か所に置き、番号の側からは知らせ(イベント)で開く。番号の中に置くと、説明の欄を押した事になり編集に入る
 */
const EVENT = "todo:ref-peek";
interface Spec {
  seq: number;
  at: { left: number; top: number; bottom: number } | null;
}
/** 押した番号。窓を閉じた時に、読んでいた場所へ戻す */
let opener: HTMLElement | null = null;

export function openRefPeek(seq: number, el: HTMLElement) {
  const r = el.getClientRects()[0];
  opener = el;
  window.dispatchEvent(new CustomEvent<Spec>(EVENT, { detail: { seq, at: r ? { left: r.left, top: r.top, bottom: r.bottom } : null } }));
}

/** 広い画面での窓の大きさ(app/globals.css の .ref-peek と同じ幅)と、画面の端からの余白 */
const WIDTH = 360;
const EDGE = 12;

const dayOf = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

export default function RefPeekHost() {
  const [spec, setSpec] = useState<Spec | null>(null);
  const [peek, setPeek] = useState<RefPeek | null>(null);
  const [error, setError] = useState<"" | "none" | "net">("");
  const box = useRef<HTMLDivElement>(null);
  const isTop = useLayer(spec !== null);

  useEffect(() => {
    const on = (e: Event) => setSpec((e as CustomEvent<Spec>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);

  const load = useCallback((seq: number, alive: () => boolean) => {
    setPeek(null);
    setError("");
    fetchWithTimeout(`/api/tasks/ref?peek=${seq}`)
      .then(async (r) => {
        if (!alive()) return;
        if (r.status === 404) return setError("none");
        if (!r.ok) throw new Error(String(r.status));
        const d = (await r.json()) as { peek: RefPeek };
        if (alive()) setPeek(d.peek);
      })
      .catch(() => alive() && setError("net"));
  }, []);
  useEffect(() => {
    if (!spec) return;
    let on = true;
    load(spec.seq, () => on);
    return () => {
      on = false;
    };
  }, [spec, load]);

  const close = useCallback((back = true) => {
    setSpec(null);
    if (back && opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }, []);

  useEffect(() => {
    if (!spec) return;
    box.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && isTop()) {
        // 下のタスクの窓まで、一緒に閉じない
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [spec, close, isTop]);

  if (!spec) return null;
  const { at, seq } = spec;
  const wide = typeof window !== "undefined" && window.innerWidth >= 768;
  // 広い画面は番号のすぐ下。下に余りが無ければ、番号の上に出す
  const below = !at || at.bottom < window.innerHeight * 0.6;
  const style =
    wide && at
      ? {
          left: Math.max(EDGE, Math.min(at.left, window.innerWidth - WIDTH - EDGE)),
          ...(below ? { top: at.bottom + 6 } : { bottom: window.innerHeight - at.top + 6 }),
        }
      : undefined;
  return (
    <div className="ref-peek-backdrop" onClick={() => close()}>
      <div
        ref={box}
        className={`ref-peek ${style ? "" : "sheet"}`}
        style={style}
        role="dialog"
        aria-modal="true"
        aria-label={`タスク #${seq} の中身`}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ref-peek-head">
          <span className="ref-peek-no">#{seq}</span>
          {peek && <span className={`task-ref-state ${peek.tone}`}>{peek.label}</span>}
          <button type="button" className="ref-peek-close" onClick={() => close()} aria-label="閉じる">
            ✕
          </button>
        </div>
        {error ? (
          <p className="ref-peek-note" role="alert">
            {error === "none" ? "この番号のタスクは見つかりません(消したか、タスクの番号ではありません)" : "読めませんでした。電波の良い所で、もう一度押してください"}
          </p>
        ) : !peek ? (
          <p className="ref-peek-note" role="status">
            読み込み中…
          </p>
        ) : (
          <>
            <p className="ref-peek-title">{peek.title}</p>
            <GistLines gist={peek} />
            <button
              type="button"
              className="btn primary ref-peek-open"
              onClick={() => {
                close(false);
                // 開いた窓の「勧めのとおり送る」が、この指の下に出る
                guardLastTap();
                openTask(peek.id, undefined, undefined, { stack: true });
              }}
            >
              タスクを開く
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** 思い出すための3行(#1744・#1753)。無い行は「まだ書いていない」と出し、読み落としと見分けられるようにする */
export function GistLines({ gist, nextRef }: { gist: Pick<RefPeek, "purpose" | "decided" | "next">; nextRef?: React.ReactNode }) {
  return (
    <dl className="gist">
      <div>
        <dt>何のためか</dt>
        <dd className={gist.purpose ? undefined : "none"}>{gist.purpose ?? "まだ書いていません"}</dd>
      </div>
      <div>
        <dt>最後に決まった事</dt>
        <dd className={gist.decided ? undefined : "none"}>
          {gist.decided ? (
            <>
              {gist.decided.text} <span className="gist-day">{dayOf(gist.decided.at)}</span>
              {/* あなたの返事の後、AI がまだ書き直していない */}
              {gist.decided.old && <span className="gist-old">古いかもしれない(後に、あなたの返事があります)</span>}
            </>
          ) : (
            "まだありません"
          )}
        </dd>
      </div>
      {gist.next && (
        <div>
          <dt>次に決まれば進む事</dt>
          <dd>
            {gist.next}
            {nextRef && <> {nextRef}</>}
          </dd>
        </div>
      )}
    </dl>
  );
}
