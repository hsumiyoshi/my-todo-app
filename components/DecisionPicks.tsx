"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ASK_BACK, LATER_LABEL, MARKS, recommendedPicks, shortReply, validPick, withExtras, type Decision, type Pick } from "@/lib/reportDecisions";
import AutoTextarea from "./AutoTextarea";
import { useDismissDraft, type CloneDraftData } from "./CloneDraft";
import { useSecretaryName } from "./secretaryName";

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
 * - 秘書の案がある時は、選択肢に「秘書の勧め」を付け、秘書が足した選択肢を最後に出す。まとめて送る物も、秘書の案にする
 *   (秘書は、人間の前の答えに合わせて選んでいる)
 * - 送った返事は、AI が読むと戻せない。そこで、押してから4秒は送らずに待ち、「取り消す」を出す。
 *   待っている間に画面を離れたら、その場で送る(押したのに届いていない、を作らない)
 */
export default function DecisionPicks({
  decisions: asked,
  draft,
  quick = false,
  busy,
  onSend,
  onHeld,
}: {
  decisions: Decision[];
  /** 秘書の下書き。決める事への選び方(picks)が無い物は、ここでは使わない */
  draft?: CloneDraftData | null;
  /** 畳んだ下の欄(#1632)。まとめて送るボタンだけを出す。選びかけの物は残る */
  quick?: boolean;
  busy: boolean;
  onSend: (s: DecisionSend) => void;
  /** 送る前に待っている間は true。ほかの返し方(完了にする など)を隠し、2つの返事が重ならないようにする */
  onHeld?: (held: boolean) => void;
}) {
  const secretary = useSecretaryName();
  const given = draft?.picks?.length === asked.length ? draft : null;
  const { gone, dismissing, dismiss } = useDismissDraft(given?.id ?? null);
  const advice = given && !gone ? given : null;
  const decisions = withExtras(asked, advice?.extras);
  const [tapped, setPicks] = useState<(Pick | null)[]>(() => asked.map(() => null));
  // 案を消すと、秘書が足した選択肢も消える。それを押していた所は、押す前に戻す
  const picks = tapped.map((p, i) => (p && validPick(decisions[i], p) ? p : null));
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
  const byAi = recommendedPicks(decisions);
  const byAdvice = advice ? advice.picks!.map((opt) => ({ opt })) : null;
  const recommended = byAdvice ?? byAi;
  /** 勧めの札。AI と秘書が違う物を勧めた時に、どちらの勧めかが分かるようにする */
  const badge = (d: Decision, i: number, k: number) => {
    const ai = d.pick === k;
    const sec = advice?.picks![i] === k;
    if (ai && sec) return `AI と${secretary}の勧め`;
    if (sec) return `${secretary}の勧め`;
    return ai ? (advice ? "AI の勧め" : "勧め") : null;
  };
  const untouched = left === decisions.length;
  const ready = left === 0 ? (picks as Pick[]) : untouched ? recommended : null;
  const sendLabel = (r: Pick[]) =>
    `${untouched ? `${byAdvice && shortReply(byAdvice) !== shortReply(byAi ?? []) ? `${secretary}の` : ""}勧めのとおり送る` : "送る"}: ${shortReply(r)}`;
  if (quick) {
    if (!ready) return null;
    return (
      <div className="decisions quick">
        <button type="button" className="btn primary decisions-send" disabled={busy} onClick={() => hold(ready)}>
          {sendLabel(ready)}
        </button>
      </div>
    );
  }
  return (
    <div className="decisions" role="group" aria-label="決める事">
      {decisions.map((d, i) => (
        <div key={i} className="decision" role="group" aria-labelledby={`${uid}-${i}`}>
          <div className="decision-ask" id={`${uid}-${i}`}>
            {decisions.length > 1 && <span className="decision-no">{i + 1}.</span>} {d.ask}
          </div>
          {(d.background || d.undecided) && (
            <dl className="decision-ground">
              {d.background && (
                <div>
                  <dt>背景</dt>
                  <dd>{d.background}</dd>
                </div>
              )}
              {d.undecided && (
                <div>
                  <dt>決めないと</dt>
                  <dd>{d.undecided}</dd>
                </div>
              )}
            </dl>
          )}
          <div className="decision-options">
            {d.options.map((o, k) => (
              <button key={k} type="button" className="decision-option" aria-pressed={same(picks[i], { opt: k })} disabled={busy} onClick={() => tap(i, { opt: k })}>
                <b className="decision-mark">{MARKS[k]}</b>
                <span className="decision-text">
                  {o}
                  {d.pick === k && d.why && <span className="decision-why">{d.why}</span>}
                  {d.added === k && <span className="decision-why">{secretary}が足した選択肢</span>}
                </span>
                {badge(d, i, k) && <span className="aipick-badge">{badge(d, i, k)}</span>}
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
      {advice && (
        <div className="decisions-advice">
          <span className="decisions-advice-text">
            {secretary}の訳: {advice.reason}
          </span>
          <button type="button" className="decisions-note" disabled={busy || dismissing} onClick={() => void dismiss()}>
            {secretary}の案を消す
          </button>
        </div>
      )}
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
            {ready ? sendLabel(ready) : untouched ? "1つずつ選んでください" : `あと${left}つ選んでください`}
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
