"use client";

import { useEffect, useRef, useState } from "react";
import StatusIcon from "./StatusIcon";
import { addDays, todayLocal } from "./dates";
import { quickDoneBlocked } from "./taskActions";
import { KeyboardInset } from "./useKeyboardInset";
import { STATUS_LABELS, STATUS_ORDER } from "./types";
import { useLayer } from "./useLayer";

interface Props {
  status: string;
  onChange: (status: string) => void;
  /** true でラベル付きチップとして描画(モーダル用) */
  withLabel?: boolean;
  /**
   * タッチ端末での1タップ完了。渡すと、タップで即完了(取り消しは呼び出し側のトースト)、
   * 長押しでステータス一覧を開く。完了済みの行はタップで一覧を開く
   */
  onQuickDone?: () => void;
  /** 長押しシートの見出し(どのタスクの操作か)。例: "#12 資料を送る" */
  sheetTitle?: string;
  /** 長押しシートから予定日(やる日)を動かす */
  onReschedule?: (date: string) => void;
  /**
   * 他者待ちへ移す。渡すと、他者待ちを選んだ時に「誰を待つか」を聞いてから移す
   * (相手が空の他者待ちは、週次レビューで催促先が分からない)
   */
  onWaitFor?: (who: string) => void;
  /** 別の状態へ移す前の確認。false なら何もしない */
  confirmLeave?: () => boolean;
}

const LONG_PRESS_MS = 450;

/** 行頭の丸ボタン。クリックでステータス選択ポップオーバーを開く */
export default function StatusPicker({
  status,
  onChange,
  withLabel,
  onQuickDone,
  sheetTitle,
  onReschedule,
  onWaitFor,
  confirmLeave,
}: Props) {
  const [open, setOpenRaw] = useState(false);
  // 開いている間は画面の上の層として積む(キーと Escape は一番上の層だけが受ける)
  const isTopLayer = useLayer(open);
  const [askWho, setAskWho] = useState(false);
  const [who, setWho] = useState("");
  const setOpen = (v: boolean | ((prev: boolean) => boolean)) => {
    setOpenRaw(v);
    setAskWho(false);
    setWho("");
  };
  const ref = useRef<HTMLSpanElement>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);

  // 画面下のシート表示はタッチ端末だけ。デスクトップは従来の小さなポップオーバー
  // (背景をデスクトップにも出すと、背景がポップオーバーより手前に来てクリックを奪っていた)
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    setCoarse(window.matchMedia("(pointer: coarse)").matches);
  }, []);
  const sheet = !!onQuickDone && coarse;

  const quick = () =>
    !!onQuickDone && status !== "done" && window.matchMedia("(pointer: coarse)").matches;

  const startPress = () => {
    longPressed.current = false;
    if (!quick()) return;
    pressTimer.current = setTimeout(() => {
      longPressed.current = true;
      setOpen(true);
    }, LONG_PRESS_MS);
  };
  const cancelPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };
  const endPress = () => {
    cancelPress();
    if (!longPressed.current) return;
    longPressed.current = false;
    // 指を離した時のクリックが、指の下に開いたシートの項目に当たるので1回だけ捨てる
    const swallow = (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 500);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest?.(".app-toasts")) return;
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopLayer()) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span className="status-picker" ref={ref} onClick={(e) => e.stopPropagation()}>
      {withLabel ? (
        <button className="meta-chip" onClick={() => setOpen((v) => !v)}>
          <StatusIcon status={status} size={13} />
          {STATUS_LABELS[status] ?? status}
        </button>
      ) : (
        <button
          className="status-btn"
          aria-label={onQuickDone ? "完了にする(長押しでステータスを選ぶ)" : "ステータスを変更"}
          title={STATUS_LABELS[status] ?? status}
          onPointerDown={startPress}
          onPointerUp={endPress}
          onPointerLeave={cancelPress}
          onPointerCancel={cancelPress}
          onContextMenu={(e) => {
            if (onQuickDone) e.preventDefault();
          }}
          onClick={() => {
            cancelPress();
            if (quick()) {
              // 完了直後は次の行が同じ位置に繰り上がるので、二度打ちを無視する
              if (!quickDoneBlocked()) onQuickDone!();
            } else setOpen((v) => !v);
          }}
        >
          <StatusIcon status={status} size={15} />
        </button>
      )}
      {/* 長押しシートは画面下に固定で出すので、背景で外側のタップを受け止める(下の行を誤って開かない) */}
      {open && sheet && <div className="status-sheet-backdrop" onClick={() => setOpen(false)} />}
      {open && (
        <div className={`popover ${sheet ? "status-sheet" : ""}`}>
          {sheet && sheetTitle && <div className="status-sheet-title">{sheetTitle}</div>}
          {/* 判断待ちはAIの質問専用(ask_humanで入る)なので人間には出さない。Inboxは整理前の置き場なのでシートでは省く */}
          {STATUS_ORDER.filter(
            (s) => s === status || (s !== "waiting" && !(sheet && s === "inbox"))
          ).map((s) => (
            <button
              key={s}
              className={`popover-item ${s === status ? "current" : ""}`}
              onClick={() => {
                // 移す前の確認(判断待ちを抜けると質問を取り下げる等)。相手を書かせる前に聞く
                if (s !== status && confirmLeave && !confirmLeave()) return;
                if (s === "waiting_ext" && s !== status && onWaitFor) {
                  setAskWho(true);
                  return;
                }
                setOpen(false);
                if (s !== status) onChange(s);
              }}
            >
              <StatusIcon status={s} size={13} />
              {STATUS_LABELS[s]}
              {s === status && <span className="popover-check">✓</span>}
            </button>
          ))}
          {askWho && (
            <form
              className="status-sheet-who"
              onSubmit={(e) => {
                e.preventDefault();
                // 空のままでは移さない(誰を待つか分からない他者待ちを作らない)
                if (!who.trim()) return;
                const value = who.trim();
                setOpen(false);
                onWaitFor!(value);
              }}
            >
              <KeyboardInset />
              <label className="status-sheet-who-label" htmlFor="status-sheet-who">
                誰(何)を待つ?
              </label>
              <div className="status-sheet-who-row">
                <input
                  id="status-sheet-who"
                  // 焦点を入れても画面を送らない(375px でモーダルの題名が画面外へ出ていた)
                  ref={(el) => el?.focus({ preventScroll: true })}
                  value={who}
                  onChange={(e) => setWho(e.target.value)}
                  placeholder="例: 田中さんの見積もり"
                  enterKeyHint="done"
                />
                <button className="btn primary" type="submit" disabled={!who.trim()}>
                  移す
                </button>
              </div>
            </form>
          )}
          {/* 予定はよく使うので、親指に近いシートの最下段に置く */}
          {sheet && onReschedule && (
            <div className="status-sheet-dates">
              <span>予定</span>
              {[
                ["今日", 0],
                ["明日", 1],
                ["+1w", 7],
              ].map(([label, days]) => (
                <button
                  key={label}
                  onClick={() => {
                    setOpen(false);
                    onReschedule(addDays(todayLocal(), days as number));
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </span>
  );
}
