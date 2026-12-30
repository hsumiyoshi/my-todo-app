"use client";

/**
 * Claude アプリの AI と話した1回分のカード(#1825)。話の要約・決まった事・変えた物を出す。
 * 手がふさがったまま話した後に、画面で1回だけ見る所。変えた物は「戻す」1回で前の形に戻る
 */
import React, { useState } from "react";
import { openTask } from "./taskActions";

export interface TalkItem {
  kind: "talk";
  id: number;
  startedAt: string;
  acts: { id: number; taskId: string; text: string; said: string; undone: boolean; canUndo: boolean; told?: true; open: boolean }[];
  summary: { decided: string[]; ideas: string[]; next: string[] };
  /** 話の要約。1行に1つの話題 */
  about: string[];
  at: string;
}

const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const PARTS = [
  ["decided", "決まった事"],
  ["ideas", "思いつき"],
  ["next", "次の一歩"],
] as const;

/** 要約の、初めに出す行の数。多い時は「続きを読む」で開く */
const ABOUT_ROWS = 5;

/** 話の要約 */
function About({ lines }: { lines: string[] }) {
  const [all, setAll] = useState(false);
  const rest = lines.length - ABOUT_ROWS;
  return (
    <div className="talk-card-part">
      <h4>話した事</h4>
      <ul>
        {(all ? lines : lines.slice(0, ABOUT_ROWS)).map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ul>
      {rest > 0 && (
        <button type="button" className="talk-card-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "短くする" : `続きを読む(あと${rest}つ)`}
        </button>
      )}
    </div>
  );
}

export default function TalkCard({ it, busy, onUndo }: { it: TalkItem; busy: Set<string>; onUndo: (id: number) => void }) {
  return (
    <section className="ai-chat-card talk-card" aria-label="Claude との会話" data-talk={it.id}>
      <div className="ai-chat-card-head">
        <span className="ai-chat-card-tag">Claude との会話</span>
        <time dateTime={it.startedAt}>{when(it.startedAt)}〜</time>
      </div>
      {it.about.length > 0 && <About lines={it.about} />}
      {PARTS.map(([key, label]) =>
        it.summary[key].length > 0 ? (
          <div key={key} className="talk-card-part">
            <h4>{label}</h4>
            <ul>
              {it.summary[key].map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        ) : null
      )}
      {it.acts.length > 0 && (
        <div className="talk-card-part">
          <h4>変えた物</h4>
          <ul className="talk-card-acts">
            {it.acts.map((a) => (
              <li key={a.id} className={a.undone ? "undone" : undefined} data-act={a.id}>
                <div className="talk-card-act">
                  {a.open ? (
                    <button type="button" className="talk-card-open" onClick={() => openTask(a.taskId)}>
                      {a.text}
                    </button>
                  ) : (
                    <span className="talk-card-open">{a.text}</span>
                  )}
                  {a.said && <span className="talk-card-said">あなたの言葉「{a.said}」</span>}
                  {a.told && <span className="talk-card-said">AI がもう受け取っていたので、「取り消す」と伝えました。どこまで進んだかは、AI がタスクに書きます</span>}
                </div>
                {a.undone ? (
                  <span className="talk-card-back">{a.told ? "伝えました" : "戻しました"}</span>
                ) : a.canUndo ? (
                  <button type="button" className="btn small" disabled={busy.has(`act-${a.id}`)} onClick={() => onUndo(a.id)}>
                    戻す
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
