"use client";

/**
 * 声の会話(#1825)の1回分のカード。Claude アプリの音声モードで話した事の、まとめと、声で変えた物を出す。
 * 手がふさがったまま話した後に、画面で1回だけ見る所。変えた物は「戻す」1回で前の形に戻る
 */
import React from "react";
import { openTask } from "./taskActions";

export interface TalkItem {
  kind: "talk";
  id: number;
  startedAt: string;
  acts: { id: number; taskId: string; text: string; said: string; undone: boolean }[];
  summary: { decided: string[]; ideas: string[]; next: string[] };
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

export default function TalkCard({ it, busy, onUndo }: { it: TalkItem; busy: Set<string>; onUndo: (id: number) => void }) {
  return (
    <section className="ai-chat-card talk-card" aria-label="声の会話のまとめ" data-talk={it.id}>
      <div className="ai-chat-card-head">
        <span className="ai-chat-card-tag">声の会話</span>
        <time dateTime={it.startedAt}>{when(it.startedAt)}〜</time>
      </div>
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
          <h4>声で変えた物</h4>
          <ul className="talk-card-acts">
            {it.acts.map((a) => (
              <li key={a.id} className={a.undone ? "undone" : undefined} data-act={a.id}>
                <div className="talk-card-act">
                  <button type="button" className="talk-card-open" onClick={() => openTask(a.taskId)}>
                    {a.text}
                  </button>
                  <span className="talk-card-said">あなたの言葉「{a.said}」</span>
                </div>
                {a.undone ? (
                  <span className="talk-card-back">戻しました</span>
                ) : (
                  <button type="button" className="btn small" disabled={busy.has(`act-${a.id}`)} onClick={() => onUndo(a.id)}>
                    戻す
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
