import { sql } from "drizzle-orm";
import { getDb } from "./db";

/**
 * 画面下のボタンが上にずれる不具合(#240 #244 #322 #333)の測り値を、サーバーにも残す。
 * 端末だけに残すと、ずれた時に人間が記録を開いてスクショを送る必要があった。4回目(#333)はスクショだけが届き、原因を絞れなかった。
 * 入れるのは画面の高さなどの数字だけで、タスクの中身は入れない。本番の記録を読む時は人間に断る
 */
const META_KEY = "viewport.log";
/** 残す件数。1件200字ほどなので、400件で 80KB ほど */
export const VIEWPORT_LOG_KEEP = 400;
/** 1回に受け取る件数 */
const PER_POST = 40;

/** 数字で受け取る項目(components/ViewportHeal.tsx の LogEntry と同じ名前) */
const NUMBERS = ["ih", "vh", "vt", "sh", "max", "shift", "doc", "dvh", "lvh", "fab", "sy", "w", "fx", "sc"] as const;

export type ViewportEntry = { at: string; why: string; kb?: boolean; el?: string } & Partial<Record<(typeof NUMBERS)[number], number>>;

/** 1件を確かめて、知らない項目を落とす。読めない物は null */
export function cleanEntry(raw: unknown, now = new Date()): ViewportEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const at = typeof r.at === "string" ? Date.parse(r.at) : NaN;
  // 端末の時計のずれは許すが、1週間より前・5分より先の時刻は捨てる
  if (!Number.isFinite(at) || at < now.getTime() - 7 * 86400_000 || at > now.getTime() + 5 * 60_000) return null;
  if (typeof r.why !== "string" || !/^[\w:+/.?=&%-]{1,60}$/.test(r.why)) return null;
  const e: ViewportEntry = { at: new Date(at).toISOString(), why: r.why };
  for (const k of NUMBERS) {
    const v = r[k];
    if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100_000) e[k] = Math.round(v);
  }
  if (typeof r.kb === "boolean") e.kb = r.kb;
  if (typeof r.el === "string" && /^[\w:-]{1,30}$/.test(r.el)) e.el = r.el;
  return e;
}

export function readViewportLog(): ViewportEntry[] {
  const v = getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${META_KEY}`)?.value;
  if (!v) return [];
  try {
    const list = JSON.parse(v);
    return Array.isArray(list) ? (list as ViewportEntry[]) : [];
  } catch {
    return [];
  }
}

/** 受け取った記録を足し、新しい方から VIEWPORT_LOG_KEEP 件だけ残す。足した件数を返す */
export function appendViewportLog(entries: unknown, now = new Date()): number {
  if (!Array.isArray(entries)) return 0;
  const fresh = entries
    .slice(-PER_POST)
    .map((e) => cleanEntry(e, now))
    .filter((e): e is ViewportEntry => e !== null);
  if (fresh.length === 0) return 0;
  const all = [...readViewportLog(), ...fresh].slice(-VIEWPORT_LOG_KEEP);
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${META_KEY}, ${JSON.stringify(all)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return fresh.length;
}

/**
 * 開発のAIが読む記録(MCP の get_viewport_log)。around を渡すと、その時刻の前後 minutes 分を返す。
 * 無ければ新しい方から limit 件。人間が「ずれた」と知らせた時に、スクショの時刻で引く(#342)
 */
export function viewportLogAround(around?: string, minutes = 30, limit = 100): { total: number; entries: ViewportEntry[] } {
  const all = readViewportLog();
  const center = around ? Date.parse(around) : NaN;
  const picked = Number.isFinite(center)
    ? all.filter((e) => Math.abs(Date.parse(e.at) - center) <= minutes * 60_000)
    : all;
  return { total: all.length, entries: picked.slice(-limit) };
}
