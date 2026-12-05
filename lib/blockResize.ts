/**
 * タイムラインの予定の下端を引いて、長さを変える時の決まり(#1111。日と週と右の列で同じ)。
 * - 引いた量(px)を分に直し、15分刻みに丸める
 * - 短くしても、始まりから15分は残す
 * - その日の終わり(24:00)を越えない。23:50 始まりのように15分が残せない時も、24:00 で止める
 */
export const RESIZE_SNAP_MIN = 15;

export function resizedEnd(o: {
  startMin: number;
  /** 引き始めた時の終わり(分) */
  origEnd: number;
  /** 引いた量(px。下へ引くと正) */
  dy: number;
  pxPerMin: number;
  snap?: number;
  dayEnd?: number;
}): number {
  const snap = o.snap ?? RESIZE_SNAP_MIN;
  const dayEnd = o.dayEnd ?? 24 * 60;
  const snapped = Math.round((o.origEnd + o.dy / o.pxPerMin) / snap) * snap;
  return Math.min(dayEnd, Math.max(o.startMin + snap, snapped));
}

/**
 * 予定を掴んで運んだ時の、新しい始まり(#1123。右の列の今日のタイムライン)。
 * - 指している所の時刻から、掴んだ所が上端から何分下か(grabMin)を引く。引かないと、上端が指の位置へ飛ぶ
 * - 15分刻みに丸める
 * - 長さは保つ。0:00 より前へは置かず、終わりが 24:00 を越える所へも置かない
 */
export function movedStart(o: {
  /** 指している所の、0時からの分 */
  pointerMin: number;
  /** 掴んだ所が、予定の上端から何分下か。終日の札を運ぶ時は 0 */
  grabMin: number;
  /** 予定の長さ(分) */
  duration: number;
  snap?: number;
  dayEnd?: number;
}): number {
  const snap = o.snap ?? RESIZE_SNAP_MIN;
  const dayEnd = o.dayEnd ?? 24 * 60;
  // 24時間より長い物は latest が負になり、下の 0 で止まる(0:00 に置く)
  const latest = dayEnd - o.duration;
  const snapped = Math.round((o.pointerMin - o.grabMin) / snap) * snap;
  return Math.max(0, Math.min(snapped, latest));
}
