/**
 * 人間が、画面から読みに来た時刻と、画面で何かをした時刻(#646)。
 * 通知を「画面を見ている最中は送らない」「見た物は送らない」に使う。
 * - 読みに来た時刻(poll): 画面は15秒ごとに読み直すので、開いている間は更新され続ける
 * - 何かをした時刻(act): 画面の移動・書き込みなど、GET でない呼び出し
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

export function humanSeenState(): { pollMs: number | null; actMs: number | null } {
  return { pollMs: lastPollMs, actMs: lastActMs };
}

/** テスト用: 覚えを消す */
export function resetHumanSeen(): void {
  lastPollMs = null;
  lastActMs = null;
}
