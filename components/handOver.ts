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
