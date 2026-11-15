/**
 * 人間が、画面から読みに来た時刻と、画面で何かをした時刻(#646)。
 * 通知を「画面を見ている最中は送らない」「見た物は送らない」に使う。
 * - 読みに来た時刻(poll): 画面は15秒ごとに読み直すので、開いている間は更新され続ける
 * - 何かをした時刻(act): 書き込み(GET でない呼び出し)と、画面の移動・タスクを開いた事(画面の行き来の記録の中の時刻)
 * 画面が自分で送る記録(画面の行き来・画面の測り値)の呼び出しそのものは、どちらにも数えない。アプリを閉じる時にも送るため
 * 2つを分けるのは、PC で画面を開いたまま席を離れた時のため。読み直しだけが続いても「見ている」とはしない
 * (見ているとしてしまうと、スマホへの通知が、いつまでも止まる)。決まりは lib/pushPolicy.ts の isWatching・sawAfter。
 * サーバーの中だけに持つ(作り直すと消える。消えた時は「見ていない」と扱い、通知を送る側に倒す)
 */
let lastPollMs: number | null = null;
let lastActMs: number | null = null;

export function markHumanSeen(nowMs: number = Date.now(), acted = false): void {
  lastPollMs = nowMs;
  if (acted) lastActMs = nowMs;
}

/**
 * 画面の行き来の記録から分かった「画面で何かをした時刻」を覚える(30回目のレビュー)。
 * 記録は、15秒ためてから、またはアプリを閉じる時に、まとめて届く。届いた時刻ではなく、記録の中の時刻で覚える
 * (閉じる時に届いた事を「出来事の後に何かをした」に数えない)。
 * 端末の時計が進んでいても、今より先にはしない。前の覚えより古い時刻では、戻さない
 */
export function markHumanActed(atMs: number, nowMs: number = Date.now()): void {
  const t = Math.min(atMs, nowMs);
  if (lastActMs === null || t > lastActMs) lastActMs = t;
  if (lastPollMs === null || t > lastPollMs) lastPollMs = t;
}

export function humanSeenState(): { pollMs: number | null; actMs: number | null } {
  return { pollMs: lastPollMs, actMs: lastActMs };
}

/** テスト用: 覚えを消す */
export function resetHumanSeen(): void {
  lastPollMs = null;
  lastActMs = null;
}
