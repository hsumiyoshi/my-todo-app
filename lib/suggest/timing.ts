import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { listOpenSuggestions } from "./store";

/**
 * AIのおすすめ(#401)を知らせる時刻。人間は「開きそうな時を狙って通知を出して」と頼んだ。
 * 画面の行き来の記録(page_views)から、その日に最初にアプリを開く時刻を見積もり、その時間に1日1回だけ送る
 */

/** 記録が少ない間に送る時刻 */
export const DEFAULT_HOUR = 8;
/** 見積もりに要る日数(開いた日の数) */
export const MIN_DAYS = 5;
/** 送ってよい時間の幅(早朝と夜遅くは送らない) */
export const EARLIEST_HOUR = 6;
export const LATEST_HOUR = 21;

/** その日に最初に開いた時刻(時)の、いちばん多い物。開いた日が MIN_DAYS に足りなければ null */
export function likelyOpenHour(now = new Date(), days = 28): { hour: number; basedOn: number } | null {
  const since = new Date(now.getTime() - days * 86400_000).toISOString();
  const rows = getDb().all<{ at: string }>(sql`SELECT at FROM page_views WHERE kind = 'view' AND at >= ${since} ORDER BY at`);
  const first = new Map<string, number>();
  for (const r of rows) {
    const d = new Date(r.at);
    const day = d.toLocaleDateString("sv-SE");
    if (!first.has(day)) first.set(day, d.getHours());
  }
  if (first.size < MIN_DAYS) return null;
  const counts = new Array<number>(24).fill(0);
  for (const h of first.values()) counts[h]++;
  let best = 0;
  for (let h = 1; h < 24; h++) if (counts[h] > counts[best]) best = h;
  return { hour: best, basedOn: first.size };
}

/** 今日送る時刻(見積もりを送ってよい幅に収める) */
export function notifyHour(now = new Date()): number {
  const h = likelyOpenHour(now)?.hour ?? DEFAULT_HOUR;
  return Math.min(LATEST_HOUR, Math.max(EARLIEST_HOUR, h));
}

export interface SuggestionNotice {
  ids: number[];
  title: string;
  body: string;
  url: string;
}

/**
 * 今知らせるおすすめ。知らせない時は理由を返す。
 * - まだ知らせていない、答え待ちのおすすめがある
 * - 送る時刻を過ぎ、夜遅くではない
 * - おすすめが出てから、まだアプリを開いていない(開いていれば、画面で見えたので送らずに済ませる)
 */
export function suggestionNotice(now = new Date()): { notice: SuggestionNotice } | { skip: "none" | "early" | "late" | "seen"; ids?: number[] } {
  const pending = listOpenSuggestions().filter((s) => !s.notifiedAt);
  if (pending.length === 0) return { skip: "none" };
  const hour = now.getHours();
  if (hour > LATEST_HOUR) return { skip: "late" };
  if (hour < notifyHour(now)) return { skip: "early" };
  const ids = pending.map((s) => s.id);
  const since = pending.map((s) => s.createdAt).sort()[0];
  const seen = getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM page_views WHERE kind = 'view' AND at >= ${since}`)!.n > 0;
  if (seen) return { skip: "seen", ids };
  const titles = pending.slice(0, 2).map((s) => s.title);
  return {
    notice: {
      ids,
      title: `AIのおすすめ ${pending.length}件`,
      body: `${titles.join(" / ")}${pending.length > 2 ? " ほか" : ""}`,
      url: "/suggest",
    },
  };
}
