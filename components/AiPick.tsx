"use client";

/**
 * AI の案(#1338)。質問した AI が勧める選択肢と、なぜ勧めるかの1行を、質問の文の下に出す。
 * 前は AI が選択肢の文に「(勧め)」と書いていて、付け忘れと案の無い質問の区別がつかなかった。
 * 人間は、訳を読んでそのまま押すかを決める。クローン(#1261)は、案と人間の答えの差から学ぶ
 */
export function AiPickLine({ pick, reason }: { pick?: string | null; reason?: string | null }) {
  if (!pick || !reason) return null;
  return (
    <p className="question-aipick">
      <span className="aipick-badge">AI の案</span>
      <b className="aipick-option">{pick}</b>
      <span className="aipick-reason">{reason}</span>
    </p>
  );
}

/** 選択肢のボタンに付ける印。AI の案の選択肢にだけ出す */
export function AiPickMark({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span className="aipick-badge" title="質問した AI が勧める選択肢">
      AI の案
    </span>
  );
}
