/**
 * タスクの詳細で、担当を付け替える時の決まり。
 * 前は、コメントの欄に「送って渡す」(#632)・「頼み直す」(#1016)もあった。書いた文は「AI に送る」だけで届くようにしたので、外した(#1792)
 */

/** 付け替えられない置き場。片付いた物と、判断待ち(答えるまで、質問した AI の番) */
const SETTLED = ["done", "archived", "waiting"];

/**
 * 「自分の担当に戻す」を出すか(#823)。AI の担当で、AI が着手していない(占有の無い)、まだ動いているタスクにだけ出す。
 * 報告待ちは、報告の選択肢の「自分で続ける」で引き取る(同じ事をする所を2つにしない)
 */
export function canTakeBack(t: { assigneeType: string; status: string; claimedBy?: string | null; reportPending?: boolean }): boolean {
  return t.assigneeType === "ai" && !SETTLED.includes(t.status) && !t.claimedBy && !t.reportPending;
}

/** AI の担当に変えた時に Todo へ移す置き場。Inbox と Backlog のままだと、AIが拾わない */
export function movesToTodo(status: string): boolean {
  return status === "inbox" || status === "backlog";
}
