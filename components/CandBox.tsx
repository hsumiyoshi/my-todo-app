"use client";

import React, { useState } from "react";
import StallItem, { sendStall, type StallAct } from "./StallItem";
import { openTask, showToast } from "./taskActions";
import { guardLastTap } from "./tapGuard";
import { pickToday, skipToday } from "./todayData";
import { CAND_FOLD_AT, type TodayCand, type TodayCands } from "@/lib/todayCandRules";

/**
 * 今日やるの候補(#1781)。アプリが気づいた物を、今日やるの中に3件まで出す。決まりは lib/todayCandRules.ts。
 * 人間が決めた物と取り違えないよう、点線の枠の中に、出した訳と一緒に出す。旗は「⚑ 今日やる」を押した時だけ付く。
 * 朝の報告(#1754)に載った物は、訳と案を開いて、その場で答えられる
 */
export default function CandBox({ cands, decided }: { cands: TodayCands; /** 人間が決めて、まだ済んでいない物の数 */ decided: number }) {
  const [open, setOpen] = useState(false);
  const back = cands.answered.filter((it) => it.canUndo);
  const answer = async (id: number, act: StallAct, text?: string) => {
    const it = await sendStall(id, act, text);
    if (it?.done && act !== "undo") showToast({ text: it.done });
    return !!it;
  };
  if (!cands.items.length && !back.length) return null;
  const many = decided >= CAND_FOLD_AT;
  if (many && !open)
    return (
      <button type="button" className="cands-fold" aria-expanded={false} onClick={() => setOpen(true)}>
        <span>候補 {cands.total}件(アプリが出した物)</span>
        <span className="link-btn">見る</span>
      </button>
    );
  const more = cands.total - cands.items.length;
  return (
    <div className="cands" role="group" aria-label="今日やるの候補">
      {cands.items.length > 0 && (
        <p className="cands-head">
          <span>候補(アプリが出した物)</span>
          {more > 0 && <span className="cands-more">ほか {more}件</span>}
          {many && (
            <button type="button" className="link-btn" aria-expanded={true} onClick={() => setOpen(false)}>
              たたむ
            </button>
          )}
        </p>
      )}
      {cands.items.map((c) => (
        <Cand key={c.id} c={c} note={cands.note} answer={answer} />
      ))}
      {back.length > 0 && (
        <ul className="cands-back" aria-label="今日答えた物">
          {back.map((it) => (
            <StallItem key={it.id} it={it} send={answer} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Cand({ c, note, answer }: { c: TodayCand; note: string | null; answer: (id: number, act: StallAct, text?: string) => Promise<boolean> }) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  // 押すと行が消え、次の候補のボタンが同じ所に来る。続けて当たった指で、読んでいない物を選ばせない
  const press = async (run: () => Promise<boolean>) => {
    guardLastTap();
    setBusy(true);
    if (!(await run())) setBusy(false);
  };
  const skip = async () => {
    if (!(await skipToday(c.id, true))) return false;
    showToast({ text: `きょうは出しません: ${c.title}`, action: { label: "元に戻す", run: () => void skipToday(c.id, false) } });
    return true;
  };
  return (
    <div className={`cand ${c.kind}`} data-cand={c.id}>
      <p className="cand-why">{c.why}</p>
      <button type="button" className="cand-title" onClick={() => openTask(c.id)}>
        {c.seq !== null && <span className="task-id today-row-id">#{c.seq}</span>}
        {c.title}
      </button>
      {c.stall && open && (
        <>
          {note && <p className="cand-note">{note}</p>}
          <StallItem it={c.stall} above={c.why} send={answer} />
        </>
      )}
      <div className="cand-acts">
        <button type="button" className="btn small cand-go" disabled={busy} onClick={() => void press(() => pickToday(c.id))}>
          ⚑ 今日やる
        </button>
        <button type="button" className="btn small cand-skip" disabled={busy} title="次の朝4時まで、候補に出しません" onClick={() => void press(skip)}>
          きょうは出さない
        </button>
        {c.stall && (
          <button type="button" className="link-btn cand-open" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "閉じる" : "訳と案を見る"}
          </button>
        )}
      </div>
    </div>
  );
}
