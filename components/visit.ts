/**
 * 1回の利用(#359)。アプリを開いてから、30分より長く離れるまでを1回と数える。
 * 画面の行き来の記録(components/PageLog.tsx)と、開いた時にホライズンへ戻す部品(components/LaunchHome.tsx)が使う
 */

/** これより長く離れて戻ったら、新しい1回の利用として数える */
export const NEW_VISIT_MS = 30 * 60_000;
/**
 * 今の画面と1回の利用の印を、タブの中に持つ。読み込み直した時や、通知を押して開き直した時も、
 * 30分以内なら同じ1回の利用として続ける(続けないと、読み込み直すたびに「開いた」と数えてしまう)
 */
const STATE_KEY = "pagelog-state";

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

let atLoad: { state: VisitState | null; href: string } | undefined;
/**
 * このページを読み込んだ時の状態と URL。最初に呼んだ時に読み、以後は同じ値を返す
 * (記録の部品が書き換えた後に読むと、開き直しがいつも「続き」に見え、通知の src も消えている)
 */
function loadInfo() {
  if (atLoad === undefined) atLoad = { state: readVisitState(), href: window.location.href };
  return atLoad;
}

export const stateAtLoad = (): VisitState | null => loadInfo().state;
export const urlAtLoad = (): URL => new URL(loadInfo().href);

/** 読み込んだ時、前の利用の続き(30分以内)だったか */
export function resumedAtLoad(now = Date.now()): boolean {
  const s = stateAtLoad();
  return !!s && now - s.seen <= NEW_VISIT_MS;
}

export function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
