/**
 * 他者待ちは、ステータスではなく「Todo + 待ち相手(waitingFor)」で持つ(24回目)。
 * 選ぶステータスを減らすため、データベースには todo で保存する。
 * 判定(AIが動かせない置き場・質問後の戻り先・停滞)の中では、今までの他者待ちと同じ置き場として扱う。
 * 画面とサーバーの両方から読むので、サーバー専用の物を import しない
 */
export const WAITING_PLACE = "waiting_ext";

/** 誰か(何か)を待っている Todo か。判断待ちの「質問: …」は待ち相手ではない */
export function isWaitingOn(t: { status: string; waitingFor?: string | null }): boolean {
  return t.status === "todo" && !!t.waitingFor?.trim() && !t.waitingFor.startsWith("質問:");
}

/** 判定に使う置き場。待ち相手のある Todo は waiting_ext として扱う */
export function placeOf(t: { status: string; waitingFor?: string | null }): string {
  return isWaitingOn(t) ? WAITING_PLACE : t.status;
}
