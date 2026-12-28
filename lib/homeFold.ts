/**
 * スマホのホライズンで、上の欄を1行にたたむ(#1597 の案A)。
 * 人間は「ホライズンの画面の上の方の中身が長すぎて、毎回スクロールするのが大変」と書いた。
 * 測ると(390×844・作り物のデータ)、今週の目標のカードが 495px(スクロールせずに見える所の6割)、
 * AIのおすすめが 270px、日付の点検が 88px あった。今日やるは見出しだけが見え、タスクの一覧は2画面ほど下だった。
 * 人間は見本から、案A(上の欄を1行にたたむ)を選んだ(質問691)。並べ順を変える案B は採らなかった。
 *
 * - 目標は、スマホだけ1行にたたむ。押すと開く。開け閉めは端末に覚える
 *   (#1590 のスマホの秘書の窓と同じ考え: 覚えていない時はたたむ)
 * - AIのおすすめ・日付の点検は、PC でもたたむ(#1781。急ぐ物ではなく、今日やると一覧の間を空けないため)
 * - 画面の部品は components/useHomeFold.ts。しまう物の見た目は app/globals.css
 */

export type HomeFoldPart = "goals" | "suggest" | "dates";

/** 開け閉めを端末に覚える鍵。開いた時 "1"・たたんだ時 "0" */
export const HOME_FOLD_KEYS: Record<HomeFoldPart, string> = {
  goals: "todo:home-fold:goals",
  suggest: "todo:home-fold:suggest",
  dates: "todo:home-fold:dates",
};

/** 1行にたためる欄か。目標は、PC ではいつも開く */
export function homeFoldable(part: HomeFoldPart, phone: boolean): boolean {
  return phone || part !== "goals";
}

/** たたむか。たためる欄で、端末に「開いた」("1")と覚えていない時だけたたむ */
export function homeFolded(part: HomeFoldPart, phone: boolean, stored: string | null): boolean {
  return homeFoldable(part, phone) && stored !== "1";
}

/** 押した後に覚える値。たたんでいれば開く("1")、開いていればたたむ("0") */
export function homeFoldNext(folded: boolean): "1" | "0" {
  return folded ? "1" : "0";
}

/**
 * 1行にたたんだ目標のカードの文。
 * 週の始めに目標を選ぶ間は「今週の目標を選ぶ」。目標があれば並べ、無ければそう書く。
 * 文は画面の幅で … に切るので、計画の数は別の札(planCountLabel)にする(文の後ろに足すと、目標が長い時に切れて見えなかった)
 */
export function goalsSummary(weekGoals: string[], choosing: boolean): string {
  const texts = weekGoals.map((t) => t.trim()).filter(Boolean);
  if (choosing) return "今週の目標を選ぶ";
  return texts.length ? `今週: ${texts.join(" ・ ")}` : "今週はまだ選んでいません";
}

/** たたんだ目標のカードに添える、走っている計画の数の札。計画が無ければ出さない(null) */
export function planCountLabel(plans: number): string | null {
  return Number.isInteger(plans) && plans > 0 ? `計画 ${plans}件` : null;
}

/** 日付の点検の数(たたんだ1行に出す)。種類ごとの数を足す(1つのタスクは1つの種類にだけ入る) */
export function gapTotal(counts: Record<string, number>): number {
  let sum = 0;
  for (const n of Object.values(counts)) if (Number.isFinite(n) && n > 0) sum += n;
  return sum;
}
