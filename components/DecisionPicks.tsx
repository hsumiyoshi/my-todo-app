"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { ASK_BACK, LATER_LABEL, longestPick, MARKS, pickText, recommendedPicks, replyWords, shortReply, validPick, withExtras, type Decision, type Pick } from "@/lib/reportDecisions";
import AutoTextarea from "./AutoTextarea";
import { useDismissDraft, type CloneDraftData } from "./CloneDraft";
import { dropReply, HOLD_MS, keepReply, releaseReply, tabId } from "./heldReply";
import { useSecretaryName } from "./secretaryName";

export interface DecisionSend {
  picks: Pick[];
  /** 選んだ物の中身。返した後の知らせに出す(記号だけでは、何を返したか分からない。#1788) */
  words: string;
  note: string;
  /** 画面を離れる時に送る。離れた後も通信を続けさせる */
  leaving: boolean;
}

interface Spot {
  height: number;
  y: number;
  right: boolean;
}
/** 待つ間に出す1行の高さ(px)。押した所に合わせて置く時に使う */
const HELD_ROW = 48;

/** 送る前に待っている返事 */
interface Held {
  /** 待つ間の見た目。押す前の欄の高さと、押した所(欄の上からの高さ・右半分か) */
  spot: Spot;
  picks: Pick[];
  words: string;
  note: string;
  taskId: string;
  at: number;
}

/**
 * 報告の「決める事」を、文を打たずに押して返す(#1625)。AI の画面とタスクの窓で同じ物を使う。
 *
 * - 決める事ごとに、選択肢・聞き返す・あとで のどれかを押す
 * - 送るボタンは、選んだ文を出す(#1788)。1つならボタンの中に、2つ以上ならボタンの上に「1. 問い → 選ぶ物」を並べる。
 *   「1ア 2イ」の記号は、AI へ送る文と、選択肢の頭の印だけに使う
 * - どれも押していない時は、勧めのとおりに1回で送れる(全部に勧めがある報告だけ)
 * - 決める事が1つだけなら、押すとそのまま送る
 * - 秘書の案がある時は、選択肢に「秘書の勧め」を付け、秘書が足した選択肢を最後に出す。まとめて送る物も、秘書の案にする
 *   (秘書は、人間の前の答えに合わせて選んでいる)
 * - 送った返事は、AI が読むと戻せない。そこで、押してから4秒は送らずに待ち、「取り消す」を出す。
 *   待っている間に画面を離れたら、その場で送る(押したのに届いていない、を作らない)。
 *   ブラウザがその要求を捨てる事があるので、端末にも控え、次に開いたページが送り直す(components/heldReply.ts)
 */
export default function DecisionPicks({
  task,
  decisions: asked,
  draft,
  quick = false,
  busy,
  onSend,
  onHeld,
}: {
  /** 報告のタスク。reportedAt は、見ている報告の時刻(控えを送り直す時に、同じ報告かをサーバーが確かめる) */
  task: { id: string; seq: number | null; reportedAt?: string | null };
  decisions: Decision[];
  /** 秘書の下書き。決める事への選び方(picks)が無い物は、ここでは使わない */
  draft?: CloneDraftData | null;
  /** 畳んだ下の欄(#1632)。まとめて送るボタンだけを出す。選びかけの物は残る */
  quick?: boolean;
  busy: boolean;
  /** 送る。届いたら true を返す */
  onSend: (s: DecisionSend) => Promise<boolean>;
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
  const [held, setHeld] = useState<Held | null>(null);
  const uid = useId();

  // 送る所は、いちばん新しい onSend を呼ぶ。待っている物は ref にも置き、外す時に1回だけ送る
  const sendRef = useRef(onSend);
  sendRef.current = onSend;
  const heldRef = useRef<Held | null>(null);
  const heldChange = useRef(onHeld);
  heldChange.current = onHeld;
  /** 待つ・やめるを、親の画面と同時に切り替える(後から切り替えると、ほかの返し方が一瞬残って押せた) */
  const show = useCallback((h: Held | null) => {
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
    void sendRef.current({ picks: h.picks, words: h.words, note: h.note, leaving }).then((ok) => {
      // 画面に居て失敗した時は、その場で知らせてある。離れる時に失敗した物だけ、控えを残して送り直す
      if (ok || !leaving) dropReply(h.taskId, h.at);
      releaseReply(h.taskId);
    });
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

  // 待つ間も、欄の高さを変えない。縮むと下の報告が上がり、続けて押した指が別の報告の選択肢に当たった(36回目のレビュー)。
  // 「返します」の1行は押した所に出し、「取り消す」は指と反対の側に置く
  const box = useRef<HTMLDivElement>(null);
  const spotOf = (e: MouseEvent<HTMLElement>): Spot => {
    const b = box.current?.getBoundingClientRect();
    if (!b) return { height: 0, y: 0, right: false };
    // キーボードで押した時は、押した物の真ん中
    const t = e.currentTarget.getBoundingClientRect();
    const [x, y] = e.detail > 0 ? [e.clientX, e.clientY] : [t.left + t.width / 2, t.top + t.height / 2];
    return { height: b.height, y: Math.max(0, Math.min(y - b.top - HELD_ROW / 2, b.height - HELD_ROW)), right: x > b.left + b.width / 2 };
  };
  const hold = (chosen: Pick[], e: MouseEvent<HTMLElement>) => {
    if (busy || heldRef.current) return;
    const words = replyWords(decisions, chosen);
    const h = { spot: spotOf(e), picks: chosen, words, note: note.trim(), taskId: task.id, at: Date.now() };
    show(h);
    keepReply({ taskId: h.taskId, seq: task.seq, label: words, body: { action: "reject", picks: chosen, note: h.note, reportedAt: task.reportedAt ?? null }, at: h.at, tab: tabId() });
    timer.current = setTimeout(() => flush(false), HOLD_MS);
  };
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const h = heldRef.current;
    if (h) {
      dropReply(h.taskId, h.at);
      releaseReply(h.taskId);
    }
    show(null);
  };

  // 選んだ文が長いと、待つ間の1行が2行・3行になる。欄からはみ出す分だけ、上へずらす(欄の高さは変えない)
  const heldRow = useRef<HTMLDivElement>(null);
  const [lift, setLift] = useState(0);
  useLayoutEffect(() => {
    const h = held && heldRow.current ? heldRow.current.offsetHeight : 0;
    setLift(held ? Math.min(held.spot.y, Math.max(0, held.spot.y + h - held.spot.height)) : 0);
  }, [held]);

  const single = decisions.length === 1 && !noteOpen;
  const same = (a: Pick | null, b: Pick) => JSON.stringify(a) === JSON.stringify(b);
  const tap = (i: number, p: Pick, e: MouseEvent<HTMLElement>) => {
    if (busy || heldRef.current) return;
    if (single) {
      setPicks([p]);
      hold([p], e);
      return;
    }
    setPicks((cur) => cur.map((c, k) => (k === i ? (same(c, p) ? null : p) : c)));
  };

  if (held) {
    return (
      <div className={`decisions held ${held.spot.right ? "flip" : ""}`} role="status" style={{ minHeight: held.spot.height, paddingTop: held.spot.y - lift }}>
        <div ref={heldRow} className="decisions-held-row">
          <span className="decisions-held-text">
            返します: <b>{held.words}</b>
          </span>
          <button type="button" className="btn small" onClick={cancel}>
            取り消す
          </button>
        </div>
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
  const lead = untouched ? `${byAdvice && shortReply(byAdvice) !== shortReply(byAi ?? []) ? `${secretary}の` : ""}勧めのとおり送る` : "送る";
  const many = decisions.length > 1;
  /** 送るボタンの中身。決める事が1つなら、選ぶ物の文を入れる。入り切らなければ、文だけ次の行に下がる */
  const sendText = (r: Pick[]) =>
    many ? (
      lead
    ) : (
      <>
        <span className="send-lead">{lead}:</span> <span className="send-pick">{pickText(decisions[0], r[0])}</span>
      </>
    );
  /**
   * 送る物の並び(決める事が2つ以上の時)。押す前に、全部の中身が読める。
   * 畳んだ欄では問いも出す(選択肢が見えないため)。開いた欄では、上に問いがあるので選ぶ物だけにし、
   * 選ぶたびに高さが変わって押す所が動かないよう、いちばん長い物の場所を先に取る
   */
  const summary = (r: readonly (Pick | null)[], asks: boolean) => (
    <ol id={`${uid}-sum`} className="decisions-sum" aria-label="送る物">
      {decisions.map((d, i) => {
        const p = r[i];
        return (
          <li key={i}>
            <span className="sum-no">{i + 1}.</span>
            {asks ? (
              <span>
                {d.ask} → <b>{p && pickText(d, p)}</b>
              </span>
            ) : (
              <span className="sum-keep" data-longest={longestPick(d)}>
                {p ? <b>{pickText(d, p)}</b> : <span className="sum-none">まだ選んでいません</span>}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
  if (quick) {
    if (!ready) return null;
    return (
      <div ref={box} className="decisions quick">
        {many && summary(ready, true)}
        <button type="button" className="btn primary decisions-send" aria-describedby={many ? `${uid}-sum` : undefined} disabled={busy} onClick={(e) => hold(ready, e)}>
          {sendText(ready)}
        </button>
      </div>
    );
  }
  return (
    <div ref={box} className="decisions" role="group" aria-label="決める事">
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
              <button key={k} type="button" className="decision-option" aria-pressed={same(picks[i], { opt: k })} disabled={busy} onClick={(e) => tap(i, { opt: k }, e)}>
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
              <button key={a} type="button" className="decision-chip" aria-pressed={same(picks[i], { back: k })} disabled={busy} onClick={(e) => tap(i, { back: k }, e)}>
                {a}
              </button>
            ))}
            <button type="button" className="decision-chip" aria-pressed={same(picks[i], { later: true })} disabled={busy} onClick={(e) => tap(i, { later: true }, e)}>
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
      {many && summary(ready ?? picks, false)}
      <div className="decisions-foot">
        {!single && (
          <button type="button" className="btn primary decisions-send" aria-describedby={many ? `${uid}-sum` : undefined} disabled={busy || !ready} onClick={(e) => ready && hold(ready, e)}>
            {ready ? sendText(ready) : untouched ? "1つずつ選んでください" : `あと${left}つ選んでください`}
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
/** 報告に書いた「最後に決まった事」(#1744)。頭の地図に残る文なので、違っていればその場で気づけるように、報告と一緒に出す */
export function DecidedLine({ text }: { text?: string | null }) {
  if (!text) return null;
  return (
    <p className="purpose-line">
      <span className="purpose-label">決まった事</span> {text}
    </p>
  );
}

export function PurposeLine({ text }: { text?: string | null }) {
  if (!text) return null;
  return (
    <p className="purpose-line">
      <span className="purpose-label">何のため</span> {text}
    </p>
  );
}
