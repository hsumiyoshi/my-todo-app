/**
 * 「送って AI に渡す」(#632)。タスクの詳細で、書いた文を送り、担当をAIに替えるまでを1回の操作にする。
 * 前は、コメントを送る → 上へ戻って担当を選ぶ → 確かめる、と3手かかっていた
 */

/** 選び直した渡す先を端末に覚える鍵 */
export const HAND_TO_KEY = "todo:hand-to";

/** 渡せない置き場。片付いた物と、判断待ち(書いた文は質問への回答になる) */
const NO_HAND_OVER = ["done", "archived", "waiting"];

/** ボタンを出すか。担当が人間で、まだ動いているタスクにだけ出す */
export function canHandOver(t: { assigneeType: string; status: string }): boolean {
  return t.assigneeType === "human" && !NO_HAND_OVER.includes(t.status);
}

/**
 * 「自分の担当にする」を出すか(#823)。AI の担当で、AI が着手していない(占有の無い)、まだ動いているタスクにだけ出す。
 * 報告待ちは、報告の選択肢の「自分で続ける」で引き取る(同じ事をする所を2つにしない)
 */
export function canTakeBack(t: { assigneeType: string; status: string; claimedBy?: string | null; reportPending?: boolean }): boolean {
  return t.assigneeType === "ai" && !NO_HAND_OVER.includes(t.status) && !t.claimedBy && !t.reportPending;
}

/**
 * 渡す先の初期値。呼び名のあるAI(named)の中から、タスクを作ったAI → 前に選び直したAI の順に選ぶ。
 * どちらも無ければ空(AI のどれでも)。呼び名の無い名前(メールの取り込みなど、拾う側でないAI)は選ばない
 */
export function defaultHandTo(createdBy: string | null | undefined, remembered: string | null | undefined, named: string[]): string {
  const creator = createdBy?.startsWith("ai:") ? createdBy.slice(3) : "";
  if (creator && named.includes(creator)) return creator;
  if (remembered && named.includes(remembered)) return remembered;
  return "";
}

/** 渡した時に Todo へ移す置き場。Inbox と Backlog のままだと、AIが拾わない */
export function movesToTodo(status: string): boolean {
  return status === "inbox" || status === "backlog";
}

/**
 * 「AIに頼み直す」(#1016)を出すか。完了したタスクにだけ出す。
 * 完了したタスクへのコメントは、AI に届かない(AI は完了したタスクを読まない)。人間は担当の付け替えと状態の戻し方に迷った。
 * 繰り返しのタスクには出さない。次の回が既に開いていて、この回を開き直すと2本になる(続きは次の回で頼む)
 */
export function canAskAgain(t: { status: string; recur?: string | null }): boolean {
  return t.status === "done" && !t.recur;
}

/** 頼み直す先の初期値。AI の担当なら、そのAI(空なら AI のどれでも)。人間の担当なら、渡す先の初期値と同じ */
export function askAgainTo(t: { assigneeType: string; assigneeId: string }, handTo: string): string {
  return t.assigneeType === "ai" ? t.assigneeId : handTo;
}
