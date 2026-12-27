"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AskRootContext } from "./ReplyDock";
import TaskDetail from "./TaskDetail";
import { saveResumeNote } from "./ResumeNote";
import { RESUME_NOTE_MAX, shouldPromptNote } from "@/lib/resumeNoteRules";
import { isTopLayer, modalLayer, popLayer, pushLayer, TOAST_CLEAR_EVENT } from "./taskActions";
import { seekScroll } from "./seekScroll";
import { useSwipeToClose } from "./useSwipeToClose";
import type { ApiTask } from "./types";

/** 読んでいた所を覚える、送れる所。窓そのものと、PC の2列で別に動く右のコメントの並び */
const PLACES: [string, (overlay: HTMLElement) => HTMLElement | null][] = [
  ["window", (overlay) => overlay],
  ["right", (overlay) => overlay.querySelector<HTMLElement>(".task-modal .activity-scroll")],
];

/** 続けて進める並びの中の位置(#632)。at は 0 始まりで、並びに無いタスクを開いている時は -1 */
export interface ModalNav {
  prev: (() => void) | null;
  next: (() => void) | null;
  at: number;
  total: number;
}

export default function TaskModal({
  id,
  initial,
  onClose,
  nav,
  onBack,
  answerFirst = false,
}: {
  id: string;
  initial?: ApiTask;
  onClose: () => void;
  nav?: ModalNav;
  /** 文の中の番号から開いた時に、元のタスクへ帰る(#633) */
  onBack?: () => void;
  /** 前へ/次へで続けて片付けている時は、スマホでも、報告と質問の全文を開いた形で始める(#1758) */
  answerFirst?: boolean;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // しおり(#1122 の B): 作業中のタスクを閉じる時に、「次にやる事」を1行だけ聞く(飛ばせる)
  const taskRef = useRef<ApiTask | null>(initial ?? null);
  // 上の帯に出す、見ているタスクの番号と題名(#1629)。スマホで下へ読み進めると、どのタスクか分からなかった
  const [shown, setShown] = useState<{ id: string; seq: number | null; title: string } | null>(initial ? { id: initial.id, seq: initial.seq, title: initial.title } : null);
  // 報告・質問の全文と返事を重ねる置き場(#1632・#1758)。送る枠の中・窓の外に置く。窓の中に置くと、払って閉じる動きと取り合い、動かした間に場所が狂う
  const [ask, setAsk] = useState<HTMLElement | null>(null);
  // 番号から別のタスクを開いて「戻る」で帰った時は、読んでいた面を、読んでいた所で開き直す(#1758)。面を閉じたら忘れる
  const sheetAt = useRef(new Map<string, number>());
  const comingBack = useRef(false);
  const [arrival, setArrival] = useState<{ id: string; sheetAt?: number }>({ id });
  if (arrival.id !== id) setArrival({ id, sheetAt: comingBack.current ? sheetAt.current.get(id) : undefined });
  const askRoot = useMemo(
    () => ({
      root: ask,
      startAt: arrival.sheetAt,
      note: (y: number | null) => void (y === null ? sheetAt.current.delete(arrival.id) : sheetAt.current.set(arrival.id, y)),
    }),
    [ask, arrival]
  );
  const noteTask = useCallback((t: ApiTask | null) => {
    taskRef.current = t;
    if (t) setShown((cur) => (cur && cur.id === t.id && cur.seq === t.seq && cur.title === t.title ? cur : { id: t.id, seq: t.seq, title: t.title }));
  }, []);
  const openedAtRef = useRef(Date.now());
  const [notePrompt, setNotePrompt] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const today = () => new Date().toLocaleDateString("sv-SE");
  const skipKey = (taskId: string) => `resume-skip:${taskId}`;
  const wouldPrompt = (): boolean => {
    const t = taskRef.current;
    if (!t) return false;
    let skippedToday = false;
    try {
      skippedToday = localStorage.getItem(skipKey(t.id)) === today();
    } catch {
      // 覚えられない端末では、毎回聞く
    }
    return shouldPromptNote({ status: t.status, assigneeType: t.assigneeType, openedAtMs: openedAtRef.current, nowMs: Date.now(), noteAt: t.resumeNoteAt, skippedToday });
  };
  /** 閉じる。しおりを聞く時は、閉じずに聞く。聞いている最中にもう一度閉じたら、飛ばして閉じる */
  const requestClose = () => {
    if (!notePromptRef.current && wouldPrompt()) {
      setNoteText(taskRef.current?.resumeNote ?? "");
      setNoteError(null);
      setNotePrompt(true);
      return;
    }
    onCloseRef.current();
  };
  const notePromptRef = useRef(notePrompt);
  notePromptRef.current = notePrompt;
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  const wouldPromptRef = useRef(wouldPrompt);
  wouldPromptRef.current = wouldPrompt;
  const skipNote = () => {
    const t = taskRef.current;
    try {
      if (t) localStorage.setItem(skipKey(t.id), today());
    } catch {
      // 覚えられなくても閉じる
    }
    onCloseRef.current();
  };
  const keepNote = async () => {
    const t = taskRef.current;
    if (!t || !noteText.trim()) return;
    setNoteBusy(true);
    const r = await saveResumeNote(t.id, noteText);
    setNoteBusy(false);
    if ("error" in r) return setNoteError(r.error);
    onCloseRef.current();
  };
  // 前へ/次へで別のタスクに替わったら、開いた時刻を数え直す
  useEffect(() => {
    openedAtRef.current = Date.now();
    setNotePrompt(false);
  }, [id]);

  // 開いた時点で前の画面のトーストを消す(モーダルの中身の上に残って読む邪魔になる)
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(TOAST_CLEAR_EVENT));
  }, []);

  useEffect(() => {
    // 開いているモーダルを数え、最後の1枚を閉じた時だけスクロール止めを外す
    // (サブタスクを重ねて開き、上の1枚を閉じると、親が開いたまま背景がスクロールした)
    modalLayer.open();
    const layer = pushLayer();
    // Escape は一番上の層だけで受ける(重ねて開いた2枚・小窓とモーダルがどちらも閉じていた)。
    // 日本語の変換中の Escape では閉じない(変換中の文字が消えた)
    const onKey = (e: KeyboardEvent) => {
      // 秘書の窓(タスクの窓と並べて開ける。#1564)の中の Escape は、秘書の窓だけを閉じる
      if ((e.target as Element | null)?.closest?.(".ai-chat")) return;
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229 && isTopLayer(layer)) requestCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      modalLayer.close();
      popLayer(layer);
      if (modalLayer.count() === 0) document.body.style.overflow = "";
    };
  }, []);

  // 前へ/次へで別のタスクに替わったら、先頭から読めるよう上へ戻す(#632)。
  // 文の中の番号から開いて「戻る」で帰った時は、読んでいた所へ戻す(36回目のレビュー)
  // PC の2列では、報告のある右の欄が窓と別に動くので、それぞれ覚える(#1758)
  const places = useRef(new Map<string, number>());
  const idRef = useRef(id);
  idRef.current = id;
  useEffect(() => {
    const overlay = overlayRef.current;
    const back = comingBack.current;
    comingBack.current = false;
    if (!overlay) return;
    overlay.scrollTo({ top: 0 });
    if (!back) return;
    const stops = PLACES.flatMap(([name, find]) => {
      const y = places.current.get(`${id} ${name}`);
      return y ? [seekScroll(() => find(overlay), y)] : [];
    });
    return () => stops.forEach((stop) => stop());
  }, [id]);
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const note = (e: Event) => {
      const hit = PLACES.find(([, find]) => find(overlay) === e.target);
      if (hit) places.current.set(`${idRef.current} ${hit[0]}`, (e.target as HTMLElement).scrollTop);
    };
    overlay.addEventListener("scroll", note, { capture: true, passive: true });
    return () => overlay.removeEventListener("scroll", note, true);
  }, []);

  // ソフトウェアキーボード対策: キーボードの高さ分だけ下に余白を足し、
  // フォーカスした入力欄をキーボードの上まで自動スクロールする
  // (iOSはキーボードが出てもレイアウトが縮まないため、対策なしだと入力欄が隠れる)
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    const vv = window.visualViewport;

    // 入力中か。入力中は下に余白を足し、ページの最後の方の欄でも中ほどまで送れるようにする
    // (キーボードの高さの計測が小さめにずれても、送る余地が尽きて欄が隠れないように)
    let typing = false;
    const onViewportChange = () => {
      const inset = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
      const room = Math.max(inset, typing && window.matchMedia("(pointer: coarse)").matches ? window.innerHeight * 0.5 : 0);
      overlay.style.paddingBottom = room > 0 ? `${Math.round(room)}px` : "";
    };
    vv?.addEventListener("resize", onViewportChange);
    vv?.addEventListener("scroll", onViewportChange);

    const onFocusIn = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      if (!["TEXTAREA", "INPUT"].includes(el.tagName)) return;
      // 重ねた面の返事の欄(#1632)は、自分でキーボードの上へ動く。窓は送らない
      if (el.closest(".ask-root")) return;
      typing = true;
      onViewportChange();
      // キーボードのアニメーション完了後にインセットを再計測する
      // (iOSはresizeイベントの発火タイミングが揺れるため保険をかける)
      setTimeout(onViewportChange, 350);
      // キーボードのアニメーション完了を待ってから、キーボードを除いた見える範囲の中ほどへ寄せる。
      // scrollIntoView の center は画面全体の中央に合わせるので、iOS では下半分がキーボードと
      // 浮いた入力補助バー(^ ∨ ✓)に隠れる。キーボードの出が遅い時のため2回合わせる
      const reveal = () => {
        if (document.activeElement !== el) return;
        const r = el.getBoundingClientRect();
        const top = vv ? vv.offsetTop : 0;
        const height = vv ? vv.height : window.innerHeight;
        // 欄が高い時は上端を見せる(書き出しと直前の本文が見える方を取る)
        const target = r.height > height / 2 ? top + 16 : top + height / 2 - r.height / 2 - 24;
        const delta = r.top - target;
        if (Math.abs(delta) > 4) overlay.scrollBy({ top: delta, behavior: "smooth" });
      };
      setTimeout(reveal, 300);
      setTimeout(reveal, 700);
    };
    overlay.addEventListener("focusin", onFocusIn);
    // 入力欄から抜けたら余白を戻す(別の欄へ移っただけなら続けて入力中)
    const onFocusOut = () => {
      setTimeout(() => {
        const el = document.activeElement as HTMLElement | null;
        typing = !!el && overlay.contains(el) && !el.closest(".ask-root") && ["TEXTAREA", "INPUT"].includes(el.tagName);
        onViewportChange();
      }, 250);
    };
    overlay.addEventListener("focusout", onFocusOut);

    return () => {
      vv?.removeEventListener("resize", onViewportChange);
      vv?.removeEventListener("scroll", onViewportChange);
      overlay.removeEventListener("focusin", onFocusIn);
      overlay.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  // 下スワイプで閉じる(スクロールが最上部のときだけドラッグを開始)。しおりを聞く時は、窓を戻してから聞く
  useSwipeToClose({
    panel: panelRef,
    scroller: overlayRef,
    canSlideAway: () => !wouldPromptRef.current(),
    onSlidAway: () => onCloseRef.current(),
    onRefused: () => requestCloseRef.current(),
  });

  return (
    <div
      className="modal-overlay"
      ref={overlayRef}
      onMouseDown={(e) => e.target === e.currentTarget && requestClose()}
    >
      <div className="modal-panel task-modal" ref={panelRef}>
        {/* 右上の道具(前へ/次へと ×)は、窓を送っても上に留める(#899。左の欄を送ると、× が上へ消えて閉じられなかった) */}
        <div className="modal-tools">
          {/* 番号と題名(#1629)。帯のあるスマホだけに出す。前へ/次へで移った直後は、新しいタスクが読めるまで前の題名を出さない。
              同じ題名が下の見出しにもあるので、読み上げには出さない */}
          <div className="modal-name" aria-hidden="true">
            {shown?.id === id && (
              <>
                {shown.seq !== null && <span className="modal-name-id">#{shown.seq}</span>}
                <span className="modal-name-title">{shown.title}</span>
              </>
            )}
          </div>
          {/* 閉じずに、並びの前後のタスクへ移る(#632。依存図のカードを、閉じる→探す→開く、と繰り返していた) */}
          {(nav || onBack) && (
            <div className="modal-nav" role="group" aria-label="タスクを移る">
              {/* 番号から開いたタスクから、元のタスクへ帰る(#633) */}
              {onBack && (
                <button type="button" className="btn small modal-back" onClick={() => { comingBack.current = true; onBack(); }} aria-label="元のタスクへ戻る">
                  ← 戻る
                </button>
              )}
              {nav && (
                <>
                  <button type="button" className="btn small" onClick={nav.prev ?? undefined} disabled={!nav.prev} aria-label="前のタスクへ">
                    ‹ 前へ
                  </button>
                  <span className={`modal-nav-at ${nav.at < 0 ? "outside" : ""}`} aria-live="polite">
                    {/* 並びに無いタスク(番号から開いた物など)を見ている時は、並びの数だけを出す。並びは、依存図のあなたの番のカード */}
                    {nav.at >= 0 ? `${nav.at + 1} / ${nav.total}` : `あなたの番 ${nav.total}件`}
                  </span>
                  <button type="button" className="btn small" onClick={nav.next ?? undefined} disabled={!nav.next} aria-label="次のタスクへ">
                    次へ ›
                  </button>
                </>
              )}
            </div>
          )}
          <button className="modal-close" aria-label="閉じる" onClick={requestClose}>
            ×
          </button>
        </div>
        <div className="modal-grip" />
        {/* 開くタスクが替わったら作り直す(前のタスクの編集・触った欄が残り、開いた先に書き込まれた) */}
        <AskRootContext.Provider value={askRoot}>
          <TaskDetail key={id} id={id} initial={initial} onClose={onClose} onTaskChange={noteTask} answerFirst={answerFirst} />
        </AskRootContext.Provider>
        {/* しおりを聞く(#1122 の B)。作業中のタスクを20秒以上開いて閉じる時だけ。飛ばすと、今日はこのタスクで聞かない */}
        {notePrompt && (
          <div className="note-prompt" role="dialog" aria-label="しおりを残す">
            <p className="note-prompt-q">次にやる事を、1行残しますか?</p>
            <p className="note-prompt-hint">次に開いた時、窓の一番上に出ます</p>
            <input
              className="resume-note-input"
              value={noteText}
              maxLength={RESUME_NOTE_MAX}
              autoFocus
              placeholder="例: 見積りは2社まで集めた。次は3社目に電話する"
              onChange={(e) => setNoteText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) void keepNote();
              }}
            />
            {noteError && <p className="resume-note-error">{noteError}</p>}
            <div className="note-prompt-actions">
              <button type="button" className="btn primary" disabled={noteBusy || !noteText.trim()} onClick={keepNote}>
                残して閉じる
              </button>
              <button type="button" className="btn" disabled={noteBusy} onClick={skipNote}>
                飛ばす
              </button>
            </div>
          </div>
        )}
      </div>
      {/* しおりを聞いている間は隠す(聞く箱に重なる) */}
      <div ref={setAsk} className="ask-root" hidden={notePrompt} />
    </div>
  );
}
