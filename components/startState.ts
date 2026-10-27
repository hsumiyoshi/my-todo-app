import { todayLocal } from "./dates";

/**
 * 今日の始め(#359)を、今日もう済ませたか・後にしたかを端末ごとに覚える。
 * 済ませた日はホームのカードを出さない。「後で」は3時間だけ隠す
 */
const DONE_KEY = "start:done-on";
const LATER_KEY = "start:later-until";
export const LATER_MS = 3 * 3600_000;

export function startHidden(now = Date.now()): boolean {
  try {
    if (localStorage.getItem(DONE_KEY) === todayLocal()) return true;
    return Number(localStorage.getItem(LATER_KEY) ?? 0) > now;
  } catch {
    return false;
  }
}

export function markStartDone() {
  try {
    localStorage.setItem(DONE_KEY, todayLocal());
    localStorage.removeItem(LATER_KEY);
  } catch {}
}

export function markStartLater(now = Date.now()) {
  try {
    localStorage.setItem(LATER_KEY, String(now + LATER_MS));
  } catch {}
}
