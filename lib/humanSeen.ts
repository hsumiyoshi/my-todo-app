/**
 * 人間が、最後に画面から読みに来た時刻(#646)。通知を「画面を見ている最中は送らない」「見た物は送らない」に使う。
 * 画面は15秒ごとに読み直すので、開いている間は更新され続ける。
 * サーバーの中だけに持つ(作り直すと消える。消えた時は「見ていない」と扱い、通知を送る側に倒す)
 */
let lastHumanMs: number | null = null;

export function markHumanSeen(nowMs: number = Date.now()): void {
  lastHumanMs = nowMs;
}

export function lastHumanSeenMs(): number | null {
  return lastHumanMs;
}

/** テスト用: 覚えを消す */
export function resetHumanSeen(): void {
  lastHumanMs = null;
}
