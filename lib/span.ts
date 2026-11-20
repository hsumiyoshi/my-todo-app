/**
 * 期間の印(#737)。予定日を始まり、締切を終わりとする、日をまたぐタスク。
 * 人間は「#723 のような期間にまたがるタスクの扱いが難しい。終わるまでずっとリストに出続ける」と書き、案A(期間の印)を選んだ。
 * 前は、予定日を過ぎた物を毎日「今日」に持ち越して橙で出し、朝の「持ち越しを決め直す」にも毎日出していた。
 * 期間の間は、ホームの「期間中」に1行だけ出し、持ち越しにも決め直しにも数えない。終わりの日は、ふだんの「締切 今日」で出す。
 * ここは DB を読まない(画面とサーバーの両方で使う)
 */

export interface SpanTask {
  span?: boolean | null;
  scheduledDate: string | null;
  dueDate: string | null;
}

/** 期間の印が効いているか。印があり、始まり(予定日)と終わり(締切)がそろい、始まり ≦ 終わり */
export function hasSpan(t: SpanTask): boolean {
  return !!t.span && !!t.scheduledDate && !!t.dueDate && t.scheduledDate <= t.dueDate;
}

/**
 * 詳細の「期間にする」を押せない理由(#789)。押せる時は空。
 * 期間は予定日を始まり、締切を終わりにする。両方がそろい、予定日が締切より前の時だけ押せる
 * (同じ日の期間は、期間の間が無い)。人間は、日付が片方だけの時に箱が消え「期間の設定が消えた」と思い、
 * 箱をいつも出して、足りない時は薄く出す案を選んだ
 */
export function spanBlocked(scheduledDate: string | null, dueDate: string | null): string {
  if (!scheduledDate || !dueDate) return "予定と締切を入れると選べます";
  if (scheduledDate >= dueDate) return "予定を締切より前の日にすると選べます";
  return "";
}

/**
 * その日が期間の中か。始まり ≦ その日 < 終わり。
 * 終わりの日は入れない(ふだんの「締切 今日」で出し、やり忘れを防ぐ)
 */
export function inSpan(t: SpanTask, day: string): boolean {
  return hasSpan(t) && t.scheduledDate! <= day && day < t.dueDate!;
}

/** 終わりまでの日数(終わりの日が明日なら 1) */
export function spanDaysLeft(t: SpanTask, day: string): number {
  if (!t.dueDate) return 0;
  const ms = Date.parse(`${t.dueDate}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

/** 期間の札の言葉。「期間 〜11/27・残り9日」 */
export function spanLabel(t: SpanTask, day: string): string {
  const d = t.dueDate ?? "";
  const md = `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return `期間 〜${md}・残り${spanDaysLeft(t, day)}日`;
}
