import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { listOpenSuggestions } from "./suggest/store";
import { getVoiceDb } from "./voice/db";

/**
 * メニューに出す「新着」の数(#566)。おすすめ(/suggest)と聞き取り(/voice)を、開いて確かめに行かなくて済むようにする。
 * 使われ方(#359)では、おすすめは平均5秒・聞き取りは平均8秒で離れていた。記録庫との行き来は14日で68回あった。
 *
 * 新着は「その画面を前に開いた後に来た物」と決めた。前に開いた時刻はデータベース(meta)に持つ。
 * 端末ごとに持つと、PC で見た後も iPhone に数が残る(28回目の D107 と同じ食い違いになる)
 * - おすすめ: 答え待ちのうち、前に開いた後に出た物
 * - 聞き取り: 前に開いた後に始まった会話と、前に開いた後に書かれた1日・1週のまとめ
 * まだ一度も開いていない時は、直近24時間に来た物を数える(初めの数が溜まった全件にならない)
 */

export const NEWS_SCREENS = ["suggest", "voice"] as const;
export type NewsScreen = (typeof NEWS_SCREENS)[number];
export type NavNews = Record<NewsScreen, number>;

const key = (screen: NewsScreen) => `seen.${screen}`;
const FIRST_LOOKBACK_MS = 24 * 3_600_000;

export const isNewsScreen = (v: unknown): v is NewsScreen => (NEWS_SCREENS as readonly unknown[]).includes(v);

/** その画面を前に開いた時刻(ISO)。一度も開いていなければ null */
export function seenAt(screen: NewsScreen): string | null {
  return getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${key(screen)}`)?.value ?? null;
}

/** その画面を開いた。新着の数を0にする */
export function markSeen(screen: NewsScreen, now = new Date()): string {
  const at = now.toISOString();
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${key(screen)}, ${at}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return at;
}

const since = (screen: NewsScreen, now: Date) => seenAt(screen) ?? new Date(now.getTime() - FIRST_LOOKBACK_MS).toISOString();

function voiceNews(after: string): number {
  const db = getVoiceDb();
  // 届いた時刻で数える(#1131。本体に録りためた会話は、録った時刻が前でも、届いた時が新着)。取り込んだ下書きは数えない
  const conversations = db.get<{ n: number }>(
    sql`SELECT COUNT(*) AS n FROM voice_conversations WHERE COALESCE(created_at, started_at) > ${after} AND state != 'merged'`
  )!.n;
  const digests = db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM voice_digests WHERE created_at > ${after}`)!.n;
  return conversations + digests;
}

/** 新着の数。人間の画面だけに返す(聞き取りの数は、名指しの無いAIに渡さない) */
export function navNews(now = new Date()): NavNews {
  const suggestAfter = since("suggest", now);
  return {
    // 答え待ちの一覧と同じ物を数える(閉じたタスクのリマインドは、一覧と同じく数える前に期限切れにする)
    suggest: listOpenSuggestions().filter((s) => s.createdAt > suggestAfter).length,
    voice: voiceNews(since("voice", now)),
  };
}
