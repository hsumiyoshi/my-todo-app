"use client";

/** 質問に添えた型(サーバーの lib/questions.ts の QuestionHint と同じ形) */
export interface QuestionHintData {
  id: number;
  scene: number;
  sceneTitle: string;
  pattern: string;
  /** AI が書いた「なぜ今この型が効くか」 */
  note: string;
}

/**
 * AI が質問に添えた型(#807)。型の名前(押すとリファレンスのその場面を開く)と、なぜ今効くかの1行を出す。
 * 節目にいつも同じ型を並べる形は素通りされていたので、質問の中身に合う1つだけを、AI が選んで添える
 */
export default function QuestionHint({ hint }: { hint?: QuestionHintData }) {
  if (!hint) return null;
  return (
    <p className="question-hint">
      <span className="question-hint-mark" aria-hidden>
        🧭
      </span>
      <a href={`/reference#scene-${hint.scene}`} title={`場面${hint.scene}: ${hint.sceneTitle}`}>
        {hint.pattern}
      </a>
      <span className="question-hint-note">{hint.note}</span>
    </p>
  );
}
