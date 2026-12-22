"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ASK_BACK, LATER_LABEL, MARKS, recommendedPicks, shortReply, type Decision, type Pick } from "@/lib/reportDecisions";
import AutoTextarea from "./AutoTextarea";

/** 押してから送るまでの間(ミリ秒)。この間は「取り消す」で戻せる */
export const HOLD_MS = 4_000;

export interface DecisionSend {
  picks: Pick[];
  note: string;
  /** 画面を離れる時に送る。離れた後も通信を続けさせる */
  leaving: boolean;
}

/**
 * 報告の「決める事」を、文を打たずに押して返す(#1625)。AI の画面とタスクの窓で同じ物を使う。
 *
 * - 決める事ごとに、選択肢・聞き返す・あとで のどれかを押す。下のボタンに「1ア 2イ」の短い返事が出る
 * - どれも押していない時は、勧めのとおりに1回で送れる(全部に勧めがある報告だけ)
 * - 決める事が1つだけなら、押すとそのまま送る
 * - 送った返事は、AI が読むと戻せない。そこで、押してから4秒は送らずに待ち、「取り消す」を出す。
 *   待っている間に画面を離れたら、その場で送る(押したのに届いていない、を作らない)
 */
export default function DecisionPicks({
  decisions,
  busy,
  onSend,
  onHeld,
}: {
  decisions: Decision[];
  busy: boolean;
  onSend: (s: DecisionSend) => void;
  /** 送る前に待っている間は true。ほかの返し方(完了にする など)を隠し、2つの返事が重ならないようにする */
  onHeld?: (held: boolean) => void;
}) {
  const [picks, setPicks] = useState<(Pick | null)[]>(() => decisions.map(() => null));
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [held, setHeld] = useState<{ picks: Pick[]; note: string } | null>(null);
  const uid = useId();

  // 送る所は、いちばん新しい onSend を呼ぶ。待っている物は ref にも置き、外す時に1回だけ送る
  const sendRef = useRef(onSend);
  sendRef.current = onSend;
  const heldRef = useRef<{ picks: Pick[]; note: string } | null>(null);
  const heldChange = useRef(onHeld);
  heldChange.current = onHeld;
  /** 待つ・やめるを、親の画面と同時に切り替える(後から切り替えると、ほかの返し方が一瞬残って押せた) */
  const show = useCallback((h: { picks: Pick[]; note: string } | null) => {
    heldRef.current = h;
    setHeld(h);
    heldChange.current?.(h !== null);
  }, []);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback((leaving: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const h = heldRef.current;
    if (!h) return;
    show(null);
    sendRef.current({ ...h, leaving });
  }, [show]);
  useEffect(() => {
    const away = () => flush(true);
    const hidden = () => {
      if (document.visibilityState === "hidden") flush(true);
    };
    window.addEventListener("pagehide", away);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", away);
      document.removeEventListener("visibilitychange", hidden);
      flush(true);
    };
  }, [flush]);

  const hold = (chosen: Pick[]) => {
    if (busy || heldRef.current) return;
    const h = { picks: chosen, note: note.trim() };
    show(h);
    timer.current = setTimeout(() => flush(false), HOLD_MS);
  };
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    show(null);
  };

  const single = decisions.length === 1 && !noteOpen;
  const same = (a: Pick | null, b: Pick) => JSON.stringify(a) === JSON.stringify(b);
  const tap = (i: number, p: Pick) => {
    if (busy || heldRef.current) return;
    if (single) {
      setPicks([p]);
      hold([p]);
      return;
    }
    setPicks((cur) => cur.map((c, k) => (k === i ? (same(c, p) ? null : p) : c)));
  };

  if (held) {
    return (
      <div className="decisions held" role="status">
        <span className="decisions-held-text">
          「<b>{shortReply(held.picks)}</b>」で返します
        </span>
        <button type="button" className="btn small" onClick={cancel}>
          取り消す
        </button>
      </div>
    );
  }

  const left = picks.filter((p) => p === null).length;
  const recommended = recommendedPicks(decisions);
  const untouched = left === decisions.length;
  const ready = left === 0 ? (picks as Pick[]) : untouched ? recommended : null;
  return (
    <div className="decisions" role="group" aria-label="決める事">
      {decisions.map((d, i) => (
        <div key={i} className="decision" role="group" aria-labelledby={`${uid}-${i}`}>
          <div className="decision-ask" id={`${uid}-${i}`}>
            {decisions.length > 1 && <span className="decision-no">{i + 1}.</span>} {d.ask}
          </div>
          <div className="decision-options">
            {d.options.map((o, k) => (
              <button key={k} type="button" className="decision-option" aria-pressed={same(picks[i], { opt: k })} disabled={busy} onClick={() => tap(i, { opt: k })}>
                <b className="decision-mark">{MARKS[k]}</b>
                <span className="decision-text">
                  {o}
                  {d.pick === k && d.why && <span className="decision-why">{d.why}</span>}
                </span>
                {d.pick === k && <span className="aipick-badge">勧め</span>}
              </button>
            ))}
          </div>
          <div className="decision-chips">
            <span className="decision-chips-label">聞き返す</span>
            {ASK_BACK.map((a, k) => (
              <button key={a} type="button" className="decision-chip" aria-pressed={same(picks[i], { back: k })} disabled={busy} onClick={() => tap(i, { back: k })}>
                {a}
              </button>
            ))}
            <button type="button" className="decision-chip" aria-pressed={same(picks[i], { later: true })} disabled={busy} onClick={() => tap(i, { later: true })}>
              {LATER_LABEL}
            </button>
          </div>
        </div>
      ))}
      {noteOpen && (
        <AutoTextarea
          value={note}
          autoFocus
          onChange={(e) => setNote(e.target.value)}
          placeholder="選んだ物に添える一言"
          aria-label="選んだ物に添える一言"
          minHeight={56}
        />
      )}
      <div className="decisions-foot">
        {!single && (
          <button type="button" className="btn primary decisions-send" disabled={busy || !ready} onClick={() => ready && hold(ready)}>
            {ready ? `${untouched ? "勧めのとおり送る" : "送る"}: ${shortReply(ready)}` : untouched ? "1つずつ選んでください" : `あと${left}つ選んでください`}
          </button>
        )}
        {!noteOpen && (
          <button type="button" className="decisions-note" disabled={busy} onClick={() => setNoteOpen(true)}>
            一言添える
          </button>
        )}
      </div>
    </div>
  );
}

/** 何のためのタスクか(#1625)の1行。報告と質問の、題名の上に出す。無ければ出さない */
export function PurposeLine({ text }: { text?: string | null }) {
  if (!text) return null;
  return (
    <p className="purpose-line">
      <span className="purpose-label">何のため</span> {text}
    </p>
  );
}
