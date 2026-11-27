/**
 * 1回の利用(#359)。アプリを開いてから、30分より長く離れるまでを1回と数える。
 * 画面の行き来の記録(components/PageLog.tsx)が使う。開いた時にホライズンへ戻す決まりは lib/launch.ts
 */

import { NEW_VISIT_MS, VISIT_STATE_KEY } from "@/lib/launch";

/** これより長く離れて戻ったら、新しい1回の利用として数える(決まりの本体は lib/launch.ts。開いた時の頭のスクリプトも同じ値を使う) */
export { NEW_VISIT_MS };
/**
 * 今の画面と1回の利用の印を、タブの中に持つ。読み込み直した時や、通知を押して開き直した時も、
 * 30分以内なら同じ1回の利用として続ける(続けないと、読み込み直すたびに「開いた」と数えてしまう)
 */
const STATE_KEY = VISIT_STATE_KEY;

/** path・since は今の画面と開いた時刻、seen は最後に見えていた時刻、hidden は離れているか */
export type VisitState = { sid: string; path: string; since: number; seen: number; hidden: boolean };

function readVisitState(): VisitState | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(STATE_KEY) ?? "null") as VisitState | null;
    return s && typeof s.sid === "string" && /^[a-z0-9]{6,16}$/.test(s.sid) && typeof s.path === "string" && Number.isFinite(s.since) && Number.isFinite(s.seen) ? s : null;
  } catch {
    return null;
  }
}

export function writeVisitState(s: VisitState) {
  try {
    sessionStorage.setItem(STATE_KEY, JSON.stringify(s));
  } catch {}
}

let atLoad: { state: VisitState | null } | undefined;
/**
 * このページを読み込んだ時の状態。最初に呼んだ時に読み、以後は同じ値を返す
 * (記録の部品が書き換えた後に読むと、開き直しがいつも「続き」に見える)
 */
export const stateAtLoad = (): VisitState | null => {
  if (atLoad === undefined) atLoad = { state: readVisitState() };
  return atLoad.state;
};

export function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
