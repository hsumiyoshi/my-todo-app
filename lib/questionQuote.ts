/**
 * 答えのコメントに添える質問の頭と、そこから全文へ戻る決まり(#1785)。画面とサーバーの両方が使う。
 * 答えは履歴に「(質問: …)」と残る。長い質問は頭だけにするので、後から何を聞かれたのかを読み返せなかった。
 * 全文は質問の側に残っているので、画面がコメントから引いて出す(前に答えた物も同じ)
 */
export const QUOTE_MAX = 200;

/** コメントに添える、質問の頭 */
export const quoteQuestion = (text: string): string => (text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}…` : text);

/** 答えの済んだ、頭だけがコメントに残っている質問 */
export interface AskedFull {
  id: number;
  text: string;
  options: string[];
  answer: string;
  answeredAt: string;
}

/** 全文を出している間は、途中で切れた質問をコメントから外す(同じ文が2回続くため) */
export const withoutQuote = (text: string, q: Pick<AskedFull, "text">): string => {
  const cut = `(質問: ${quoteQuestion(q.text)}`;
  return (text.includes(`${cut})`) ? text.replace(`${cut})`, "") : text.replace(cut, "")).replace(/\n{3,}/g, "\n\n").trim();
};

/** コメントの中の、途中で切れた質問の全文。同じ書き出しの質問が2つある時は、答えた時刻がコメントに近い方 */
export function askedOf(comment: { text: string; at: string }, asked: readonly AskedFull[]): AskedFull | null {
  const hits = asked.filter((q) => q.text.length > QUOTE_MAX && comment.text.includes(`(質問: ${quoteQuestion(q.text)}`));
  const far = (q: AskedFull) => Math.abs(Date.parse(q.answeredAt) - Date.parse(comment.at));
  return hits.sort((a, b) => far(a) - far(b))[0] ?? null;
}
