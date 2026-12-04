/**
 * タイムラインの予定の下端を引いて、長さを変える時の決まり(#1111。日と週で同じ)。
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
