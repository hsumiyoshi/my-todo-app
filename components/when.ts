/**
 * 時刻の書き方(#1831)。一覧の「12分前」と、詳細・コメントの「3時間前 · 12/29 17:02」を、どの画面でも同じ形で出す。
 * 日付は端末の時刻で切る(サーバーの時刻(UTC)の文字を切ると、朝9時より前の分が前の日になる)
 */
import { fmtShort, ymd } from "./dates";

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (d: Date) => `${d.getHours()}:${pad(d.getMinutes())}`;
/** 12/29。ほかの年は 2025/12/29 */
const dayOf = (d: Date, now: Date) => (d.getFullYear() === now.getFullYear() ? fmtShort(ymd(d)) : ymd(d).replace(/-/g, "/"));

/** 正確な日時: 12/29 17:02 */
export const stamp = (iso: string, nowMs = Date.now()): string => {
  const d = new Date(iso);
  return `${dayOf(d, new Date(nowMs))} ${clock(d)}`;
};

/** 24時間より前か(前なら日付で出す)。null は、24時間以上たった */
function ago(iso: string, nowMs: number): string | null {
  const min = Math.floor((nowMs - Date.parse(iso)) / 60_000);
  if (min < 1) return "たった今";
  if (min < 60) return `${min}分前`;
  return min < 24 * 60 ? `${Math.floor(min / 60)}時間前` : null;
}

/** 一覧の行に出す短い形: 12分前 / 5時間前 / 12/25 */
export const shortWhen = (iso: string, nowMs = Date.now()): string => ago(iso, nowMs) ?? dayOf(new Date(iso), new Date(nowMs));

/** コメントや報告に出す形。何時間前かと、正確な日時の両方: 3時間前 · 17:02 / 2日前 · 12/27 9:05 / 12/1 9:05 */
export function fullWhen(iso: string, nowMs = Date.now()): string {
  const d = new Date(iso);
  const now = new Date(nowMs);
  const exact = ymd(d) === ymd(now) ? clock(d) : stamp(iso, nowMs);
  const days = Math.floor((nowMs - d.getTime()) / 86_400_000);
  const rel = ago(iso, nowMs) ?? (days < 7 ? `${days}日前` : null);
  return rel ? `${rel} · ${exact}` : exact;
}
