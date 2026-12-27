/**
 * 夜の0時〜朝7時に AI が書いた物を、朝7時まで預かる(#1748)。決まりは lib/nightRule.ts。
 *
 * - 端末への通知は lib/pushQueue.ts が持ち、7時にまとめて1通で送る
 * - 人間の画面(AI の画面・ホーム・質問の箱・履歴)には、中身を出さず、件数だけを帯に出す。
 *   中身が見えると、読んで返し、また届く、が続くため
 * - 人間が「今夜は続ける」とした夜(画面のボタンか、コメントの1行)は、7時まで、昼と同じに届ける
 * - 急ぎの知らせ(alert_human)と、守りの知らせは止めない
 * - AI には何も隠さない(AI の鍵で読む時は、今までどおり全部返す)
 */
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { nextNightEnd, nightOf, type Night, type NightState } from "./nightRule";

/** 「今夜は続ける」が効く終わり(7時の時刻)と、そう決めた時刻 */
const META_OPEN = "night.openUntil";
const META_OPEN_AT = "night.openAt";
/** 夜の決まりを使わない印(1 なら使わない) */
const META_OFF = "night.off";

const meta = (key: string) => getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${key}`)?.value ?? null;
const setMeta = (key: string, value: string) =>
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${key}, ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
const dropMeta = (key: string) => getDb().run(sql`DELETE FROM meta WHERE key = ${key}`);

export const nightOn = (): boolean => meta(META_OFF) !== "1";
export const setNightOn = (on: boolean): void => void (on ? dropMeta(META_OFF) : setMeta(META_OFF, "1"));

/** その夜を、人間が「今夜は続ける」にしているか */
const isOpen = (night: Night) => meta(META_OPEN) === new Date(night.untilMs).toISOString();

/** 預かっている夜なら、その始まりと終わり。昼・決まりを使わない時・「今夜は続ける」の夜は null */
export function nightHold(nowMs: number = Date.now()): Night | null {
  const night = nightOf(nowMs);
  return night && nightOn() && !isOpen(night) ? night : null;
}

/** 「今夜は続ける」。昼に書いた時は、次の夜に効く。効く終わりを返す */
export function openTonight(nowMs: number = Date.now()): string {
  const until = new Date(nextNightEnd(nowMs)).toISOString();
  setMeta(META_OPEN, until);
  setMeta(META_OPEN_AT, new Date(nowMs).toISOString());
  return until;
}
/** 「今夜は続ける」をやめて、朝まで預かる */
export const closeTonight = (): void => void dropMeta(META_OPEN);

/**
 * AI が書いた物を、人間に届けた時刻。夜に預かった物は7時(途中で「今夜は続ける」にした夜は、その時刻)、ほかは書いた時刻。
 * 新着の印に使う。夜に画面を開いていた人間は、預かった物を見ていないので、届いた時に新着として出す
 */
export function deliveredAt(at: string): string {
  const night = nightOf(Date.parse(at));
  if (!night || !nightOn()) return at;
  if (!isOpen(night)) return new Date(night.untilMs).toISOString();
  const openAt = meta(META_OPEN_AT) ?? at;
  return openAt > at ? openAt : at;
}

/**
 * 今預かっているタスク。夜に AI がコメント・報告・質問を書き、その後に人間が何も書いていない物。
 * 人間が後から書いた物は、もう読んでいるので預からない(タスクを自分で開けば、夜でも全部読める)
 */
export function nightHeldTasks(nowMs: number = Date.now()): Set<string> {
  const night = nightHold(nowMs);
  if (!night) return new Set();
  const from = new Date(night.fromMs).toISOString();
  // 注記(kind: note)は、やりとりではないので数えない(lib/aiFeed.ts と同じ)
  const rows = getDb().all<{ id: string }>(
    sql`SELECT s.task_id AS id FROM (
          SELECT task_id, MAX(at) AS at FROM (
            SELECT task_id, created_at AS at FROM activity_log
              WHERE created_at >= ${from} AND action = 'comment' AND actor LIKE 'ai:%' AND ${notNote}
            UNION ALL
            SELECT task_id, created_at AS at FROM questions WHERE created_at >= ${from} AND asked_by LIKE 'ai:%'
          ) GROUP BY task_id
        ) s
        WHERE NOT EXISTS (
          SELECT 1 FROM activity_log h
          WHERE h.task_id = s.task_id AND h.action = 'comment' AND h.actor = 'human' AND h.created_at > s.at
        )`
  );
  return new Set(rows.map((r) => r.id));
}
const notNote = sql.raw(`COALESCE(CASE WHEN json_valid(detail) THEN json_extract(detail, '$.kind') END, '') NOT IN ('note', 'answer', 'withdraw')`);

/**
 * 預かっている物のうち、人間に見せる物の数(帯に出す)。
 * AI が自分で起こして書いているだけの物は、AI の画面にも出ないので数えない
 */
function heldCount(nowMs: number): number {
  const ids = [...nightHeldTasks(nowMs)];
  if (ids.length === 0) return 0;
  const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  return getDb().get<{ n: number }>(
    sql`SELECT COUNT(*) AS n FROM tasks t WHERE t.id IN (${list}) AND t.status NOT IN ('done', 'archived') AND (
          t.reported_at IS NOT NULL
          OR (t.created_by = 'human' AND t.assignee_type = 'ai')
          OR EXISTS (SELECT 1 FROM questions q WHERE q.task_id = t.id)
          OR EXISTS (SELECT 1 FROM activity_log a WHERE a.task_id = t.id AND a.action = 'comment' AND a.actor = 'human')
        )`
  )!.n;
}

/** 画面の帯に出す、今の夜の様子 */
export function nightState(nowMs: number = Date.now()): NightState {
  const night = nightOf(nowMs);
  const on = nightOn();
  const open = !!night && on && isOpen(night);
  const holding = !!night && on && !open;
  return { on, holding, open, until: night ? new Date(night.untilMs).toISOString() : null, count: holding ? heldCount(nowMs) : 0 };
}
