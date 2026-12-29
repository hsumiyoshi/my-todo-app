/** 前の晩に選んだタスク(#1834)の、選択肢の読み方。データベースは触らない */

/** 選択肢の中の、最初の「#番号」。「見出しを1つ選ぶ(#12・5分)」なら 12 */
export function optionSeq(option: string): number | null {
  const m = option.normalize("NFKC").match(/#(\d{1,7})(?!\d)/);
  return m ? Number(m[1]) : null;
}

/** 答えが選択肢のどれかなら、その中のタスクの番号。選んだ後に文を書き足した答えも、選択肢の分だけを読む */
export function chosenSeq(answer: string, options: string[]): number | null {
  const chosen = options.map((o) => o.trim()).find((o) => o && (answer === o || answer.startsWith(`${o}\n`)));
  return chosen ? optionSeq(chosen) : null;
}
