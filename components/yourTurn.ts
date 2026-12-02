/**
 * 下のタブ(スマホ)とサイドバー(PC)に出す「あなたの番」の数(#1052)。
 * サーバー(/api/counts)が数えた、報告と質問の数を足す。
 * 「あとで」にしまった物と、手続きを待っている物は、サーバーが除いている(#460・#998)。
 * 前のスマホは、質問の数を質問のベル(未回答の質問の全部)から取っていた。
 * そのため、しまった質問も数え、AI の画面の「あなたの番」の数と合わなかった
 */
export function yourTurnTotal(c: { review?: number; questions?: number } | null | undefined): number {
  return (c?.review ?? 0) + (c?.questions ?? 0);
}
