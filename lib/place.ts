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

/** 「タスク一覧」の「すべて」(#644)。まだ開いている置き場を、まとめて出す */
export const ALL_VIEW = "all";
/** まだ開いている置き場(判断待ちを含む)。他者待ちは Todo に入る */
export const OPEN_PLACES = ["inbox", "backlog", "todo", "doing", "waiting"];

/**
 * 一覧の画面に出すか。「待ち」の画面(waiting_ext)には、判断待ちと他者待ちを一緒に出す
 * (ホームの「待ち」の欄と同じ顔ぶれ。待ちにしたタスクを探す先を1つにする。#237)。
 * 「すべて」には、開いている置き場の物を出す(完了と Archive は出さない)
 */
export function inPlaceView(view: string, t: { status: string; waitingFor?: string | null }): boolean {
  if (view === ALL_VIEW) return OPEN_PLACES.includes(t.status);
  return view === WAITING_PLACE ? t.status === "waiting" || isWaitingOn(t) : t.status === view;
}

/** 一覧の画面で取得するステータス。「待ち」は判断待ちも取る。「すべて」は開いている置き場を取る */
export function viewStatuses(view: string): string {
  if (view === ALL_VIEW) return OPEN_PLACES.join(",");
  return view === WAITING_PLACE ? `waiting,${WAITING_PLACE}` : view;
}
