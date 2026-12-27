import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { yourTurnCounts } from "./waitOn";
import { nightHeldTasks } from "./night";

/**
 * おかえりのまとめ(#1122 の A)。人間は「間が空くと状況を忘れる」と書いた。
 * 12時間以上あけてアプリを開くと、ホームの一番上に1枚だけ出す。前に開いた時から何が変わったかと、最後に触っていたタスクを並べる。
 * データベースにある記録だけで作る(AI の手間は掛からない)
 */

/** これだけあけて開いたら、まとめを出す */
export const AWAY_MS = 12 * 60 * 60 * 1000;
/** 戻ってから、これだけの間はまとめを出す(閉じれば、それまで) */
export const SHOW_MS = 3 * 60 * 60 * 1000;
/** 前の利用を探す範囲 */
const LOOKBACK_DAYS = 30;
/** 近づいた締切に入れる日数(今日から) */
export const DUE_SOON_DAYS = 3;
const META_DISMISSED = "welcome.dismissedAt";

export interface AwayGap {
  /** 前の利用の最後に、画面で何かをした時刻 */
  since: string;
  /** 戻ってきた時刻(今の利用の最初の記録。まだ届いていなければ今) */
  back: string;
}

/**
 * 画面で何かをした時刻の並び(古い順)から、今の利用の前に、AWAY_MS 以上あいた所を探す。
 * 今から遡り、記録の間が AWAY_MS より短い間は、同じ利用とみなす。
 * 今の利用の記録がまだ届いていない時(開いた直後)は、今を戻った時刻にする。
 * 範囲の中に前の利用が無い時(初めて使う時など)は null
 */
export function awayGap(times: string[], now: Date, awayMs = AWAY_MS): AwayGap | null {
  let back = now.getTime();
  let backIso = now.toISOString();
  for (let i = times.length - 1; i >= 0; i--) {
    const t = Date.parse(times[i]);
    if (!Number.isFinite(t) || t > back) continue;
    if (back - t >= awayMs) return { since: new Date(t).toISOString(), back: backIso };
    back = t;
    backIso = new Date(t).toISOString();
  }
  return null;
}

/** まとめを出すか。戻ってから SHOW_MS の間だけ。戻った後に閉じていれば出さない */
export function shouldShow(gap: AwayGap | null, now: Date, dismissedAt: string | null): gap is AwayGap {
  if (!gap) return false;
  if (now.getTime() - Date.parse(gap.back) > SHOW_MS) return false;
  if (dismissedAt && dismissedAt >= gap.back) return false;
  return true;
}

export interface WelcomeTask {
  id: string;
  seq: number | null;
  title: string;
}
export interface WelcomeCard {
  since: string;
  back: string;
  /** 前に開いた後に、AI が出した報告(新しい順に3件と、全部の数) */
  reports: { count: number; items: WelcomeTask[] };
  /** 今のあなたの番(報告・質問の数) */
  turn: { review: number; questions: number };
  /** 済んでいない、あなたの締切(過ぎた物と、今日から3日以内) */
  due: (WelcomeTask & { dueDate: string })[];
  /** 前の利用で、最後に触っていたタスク(済んだ物を除く。新しい順に3件) */
  touched: (WelcomeTask & { status: string; digest: string | null; note: string | null; touchedAt: string })[];
}

/** 日付に日数を足す(YYYY-MM-DD) */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function dismissedAt(): string | null {
  return getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${META_DISMISSED}`)?.value ?? null;
}

/** まとめを閉じる(次に12時間以上あけて開くまで出さない) */
export function dismissWelcome(now: Date = new Date()): void {
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${META_DISMISSED}, ${now.toISOString()}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}

/**
 * 今出すまとめ。出さない時は null。
 * today は、締切を比べる今日(YYYY-MM-DD。サーバーのタイムゾーンの日付)
 */
export function welcomeCard(now: Date = new Date(), today: string = now.toLocaleDateString("sv-SE")): WelcomeCard | null {
  const db = getDb();
  const from = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString();
  const times = db
    .all<{ at: string }>(sql`SELECT at FROM page_views WHERE at >= ${from} AND kind IN ('view', 'modal') ORDER BY at`)
    .map((r) => r.at);
  // 閉じた時刻も、画面を使った記録に数える。数えないと、画面の記録が届く前に閉じて開き直した時、
  // 戻った時刻が「今」になり、閉じた物をもう一度出していた
  const closedAt = dismissedAt();
  const gap = awayGap(closedAt && closedAt >= from ? [...times, closedAt].sort() : times, now);
  if (!shouldShow(gap, now, closedAt)) return null;

  // 夜の間に預かっている物(#1748)は、朝7時まで出さない
  const held = nightHeldTasks(now.getTime());
  const reportRows = db
    .all<{ id: string; seq: number | null; title: string }>(
      sql`SELECT id, seq, title FROM tasks WHERE reported_at > ${gap.since} AND reported_by LIKE 'ai:%' AND status != 'archived' ORDER BY reported_at DESC`
    )
    .filter((r) => !held.has(r.id));
  const turn = yourTurnCounts(now.getTime(), { night: true });
  const due = db.all<{ id: string; seq: number | null; title: string; due_date: string }>(
    sql`SELECT id, seq, title, due_date FROM tasks
        WHERE due_date IS NOT NULL AND due_date <= ${addDays(today, DUE_SOON_DAYS)}
          AND status NOT IN ('done', 'archived') AND assignee_type = 'human'
        ORDER BY due_date, seq LIMIT 5`
  );
  // 前の利用で触ったタスク: 人間の記録の新しい順。離れた時刻より前で、14日以内
  const touchedFrom = new Date(Date.parse(gap.since) - 14 * 86_400_000).toISOString();
  const touched = db.all<{ id: string; seq: number | null; title: string; status: string; ai_digest: string | null; resume_note: string | null; at: string }>(
    sql`SELECT t.id, t.seq, t.title, t.status, t.ai_digest, t.resume_note, a.at FROM
          (SELECT task_id, MAX(created_at) AS at FROM activity_log
            WHERE actor = 'human' AND created_at <= ${gap.since} AND created_at >= ${touchedFrom}
            GROUP BY task_id) a
        JOIN tasks t ON t.id = a.task_id
        WHERE t.status NOT IN ('done', 'archived')
        ORDER BY a.at DESC LIMIT 3`
  );
  return {
    since: gap.since,
    back: gap.back,
    reports: { count: reportRows.length, items: reportRows.slice(0, 3) },
    turn: { review: turn.review, questions: turn.questions },
    due: due.map((r) => ({ id: r.id, seq: r.seq, title: r.title, dueDate: r.due_date })),
    touched: touched.map((r) => ({
      id: r.id,
      seq: r.seq,
      title: r.title,
      status: r.status,
      digest: r.ai_digest?.split("\n")[0]?.trim() || null,
      // タスクのしおり(#1122 の B)。あれば、AI の要約より先に出す
      note: r.resume_note,
      touchedAt: r.at,
    })),
  };
}
