/**
 * タイムラインの空いた所を押して、新しいタスクを書く時の時間枠(#1624)。
 * 週の表示・日の表示・右の列の今日のタイムラインで、同じ決まりにする
 * (人間は「週では足せるが、今日のタイムラインでは足せない」と書いた)。
 * 押した15分の枠の頭から1時間。日はまたがない。予定日は押した日にする。
 */

/** 新しい枠の長さ(分)。Googleカレンダーと同じ1時間 */
export const NEW_BLOCK_MIN = 60;
/** 押した位置をそろえる刻み(分)。置く・運ぶ刻みと同じ15分 */
export const NEW_BLOCK_SNAP = 15;
const DAY_MIN = 24 * 60;

/** 押した所(その日の 0時からの分)を、その刻みの枠の頭にする。0時より前・最後の枠より後にはしない */
export function newBlockStart(rawMin: number): number {
  return Math.max(0, Math.min(Math.floor(rawMin / NEW_BLOCK_SNAP) * NEW_BLOCK_SNAP, DAY_MIN - NEW_BLOCK_SNAP));
}

/** 枠の終わり。始まりから1時間で、24:00 で切る(次の日へまたがない) */
export function newBlockEnd(startMin: number): number {
  return Math.min(startMin + NEW_BLOCK_MIN, DAY_MIN);
}

const at = (day: string, min: number) =>
  `${day}T${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}:00`;

/** 追加に添える欄。予定日を押した日に、時間枠を押した時刻から1時間にする */
export function newBlockFields(day: string, startMin: number): { scheduledDate: string; timeBlockStart: string; timeBlockEnd: string } {
  return { scheduledDate: day, timeBlockStart: at(day, startMin), timeBlockEnd: at(day, newBlockEnd(startMin)) };
}
