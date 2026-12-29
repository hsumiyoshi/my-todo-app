/**
 * AI の報告・質問に、人間がどう返したかを数える(#1625 の3つ目の段)。
 *
 * 報告に選択肢を付けた前と後で、打つ手間と待たせた時間が減ったかを比べる。任せる範囲を見直す時の材料にする。
 * - 数だけを返す。返事の文も報告の文も返さない
 * - 前 = 選択肢の付いた最初の報告より前の14日。後 = それから今まで(14日を越えたら、直近の14日)
 * - AI に返す時(includePrivate: false)は、私用のタスクを数えない
 */
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { planLabel } from "./planLabel";
import { answerIsOption } from "./questions";
import { isTapped } from "./reportDecisions";

export const REPLY_DAYS = 14;
/** 「長く待たせた」と数える長さ(分) */
export const LONG_WAIT_MIN = 60;
export const TOPICS_MAX = 8;
const DAY_MS = 86_400_000;

export interface ReplyWindow {
  from: string;
  to: string;
  /** AI の報告の数。下の5つ(tapped・typed・closed・other・waiting)の合計 */
  reports: number;
  /** 選択肢を押して返した */
  tapped: number;
  /** 文を打って返した(続けて依頼する) */
  typed: number;
  /** そのまま「完了にする」 */
  closed: number;
  /** 自分で続ける・取り下げる */
  other: number;
  /** まだ返していない(次の報告が先に来た物も) */
  waiting: number;
  /** 報告から返すまでの真ん中の値(分)。返した物が無ければ null */
  medianMin: number | null;
  /** 返すまでに1時間を越えた報告 */
  long: number;
  /** 返す前に、秘書の案が付いていた報告 */
  drafted: number;
  /** 後に回した数(「あとで」にしまった・決める事の「あとで」を押した)。数え始める前の期間は null */
  later: number | null;
  /** 人間が答えた質問の数と、そのうち選択肢から答えた数 */
  answered: number;
  answeredByOption: number;
}

export interface ReplyTopic {
  name: string;
  reports: number;
  typed: number;
  later: number;
  medianMin: number | null;
}

export interface ReplyStats {
  /** 選択肢の付いた最初の報告の時刻。まだ無ければ null */
  startedAt: string | null;
  before: ReplyWindow | null;
  now: ReplyWindow;
  /** 後の期間を、話(題名の頭の【名前】。無ければプロジェクト)ごとに分けた物。打った数の多い順 */
  topics: ReplyTopic[];
}

interface Event {
  id: number;
  task_id: string;
  created_at: string;
  action: string;
  kind: string | null;
  result: string | null;
  reason: string | null;
  carried: string | null;
}
interface TaskInfo {
  id: string;
  title: string;
  project: string | null;
}
interface Reply {
  task: TaskInfo;
  at: string;
  how: "tapped" | "typed" | "closed" | "other" | "waiting";
  min: number | null;
  drafted: boolean;
}

const mark = (ids: string[]) => sql.join(ids.map((id) => sql`${id}`), sql`, `);
const minutes = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60_000;

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

const how = (e: Event): Reply["how"] =>
  e.result === "approve" ? "closed" : e.result === "reject" ? (isTapped(e.reason ?? "") ? "tapped" : "typed") : "other";

/** 期間の中の報告と、それぞれに人間が選んだ物 */
function replies(from: string, to: string, includePrivate: boolean): Reply[] {
  const db = getDb();
  const reported = db.all<{ task_id: string }>(
    sql`SELECT DISTINCT task_id FROM activity_log WHERE action = 'comment' AND actor LIKE 'ai:%' AND created_at >= ${from} AND created_at < ${to}
      AND json_valid(detail) AND json_extract(detail, '$.kind') = 'report' AND json_extract(detail, '$.talk') IS NULL`
  );
  if (reported.length === 0) return [];
  const ids = mark(reported.map((r) => r.task_id));
  const infos = new Map(
    db
      .all<TaskInfo>(sql`SELECT id, title, project FROM tasks WHERE id IN (${ids})`)
      .filter((t) => includePrivate || t.project !== "private")
      .map((t) => [t.id, t])
  );
  const events = db.all<Event>(
    sql`SELECT id, task_id, created_at, action, json_extract(detail, '$.kind') AS kind, json_extract(detail, '$.result') AS result, json_extract(detail, '$.reason') AS reason,
        json_extract(detail, '$.carriedFrom') AS carried
      FROM activity_log WHERE task_id IN (${ids}) AND created_at >= ${from} AND json_valid(detail) AND json_extract(detail, '$.talk') IS NULL
        AND ((action = 'comment' AND actor LIKE 'ai:%' AND json_extract(detail, '$.kind') = 'report') OR (action = 'review' AND actor = 'human'))
      ORDER BY created_at, id`
  );
  const drafts = db.all<{ task_id: string; created_at: string }>(
    sql`SELECT task_id, created_at FROM clone_drafts WHERE target_kind = 'report' AND task_id IN (${ids}) AND created_at >= ${from}`
  );
  const byTask = new Map<string, Event[]>();
  for (const e of events) byTask.set(e.task_id, [...(byTask.get(e.task_id) ?? []), e]);
  const out: Reply[] = [];
  for (const [taskId, list] of byTask) {
    const task = infos.get(taskId);
    if (!task) continue;
    list.forEach((r, i) => {
      if (r.kind !== "report" || r.created_at >= to) return;
      let picked: Event | null = null;
      let next: string | null = null;
      for (const e of list.slice(i + 1)) {
        if (e.kind === "report") {
          next = e.created_at;
          break;
        }
        // 日課の前の回から引き継いだ判断は、この回の報告への返事ではない
        if (e.carried) continue;
        // 数秒の内に取り消した判断は、無かった事にする
        if (e.result === "undo") picked = null;
        else if (!picked && ["approve", "reject", "withdraw", "takeover"].includes(e.result ?? "")) picked = e;
      }
      const end = picked?.created_at ?? next ?? "9999";
      out.push({
        task,
        at: r.created_at,
        how: picked ? how(picked) : "waiting",
        min: picked ? minutes(r.created_at, picked.created_at) : null,
        drafted: drafts.some((d) => d.task_id === taskId && d.created_at >= r.created_at && d.created_at < end),
      });
    });
  }
  return out;
}

/** 後に回した記録。「あとで」にしまった物と、報告の「決める事」で「あとで」を押した物 */
function laters(from: string, to: string, includePrivate: boolean): TaskInfo[] {
  const db = getDb();
  const rows = db.all<TaskInfo>(
    sql`SELECT t.id, t.title, t.project FROM aside_log a JOIN tasks t ON t.id = a.task_id WHERE a.at >= ${from} AND a.at < ${to}
      UNION ALL
      SELECT t.id, t.title, t.project FROM activity_log a JOIN tasks t ON t.id = a.task_id
        WHERE a.action = 'comment' AND a.actor = 'human' AND a.created_at >= ${from} AND a.created_at < ${to} AND json_valid(a.detail)
          AND json_extract(a.detail, '$.kind') = 'reject' AND json_extract(a.detail, '$.picks') LIKE '%"later":true%'`
  );
  return rows.filter((t) => includePrivate || t.project !== "private");
}

function windowOf(from: string, to: string, includePrivate: boolean, rows: Reply[], later: number | null): ReplyWindow {
  const n = (h: Reply["how"]) => rows.filter((r) => r.how === h).length;
  const waits = rows.flatMap((r) => (r.min === null ? [] : [r.min]));
  const asked = getDb()
    .all<{ answer: string; options: string | null; project: string | null }>(
      sql`SELECT q.answer, q.options, t.project FROM questions q JOIN tasks t ON t.id = q.task_id
        WHERE q.answered_by = 'human' AND q.answer IS NOT NULL AND q.created_at >= ${from} AND q.created_at < ${to}`
    )
    .filter((q) => includePrivate || q.project !== "private");
  const listed = asked.filter((q) => {
    try {
      const o = JSON.parse(q.options ?? "[]") as unknown;
      return Array.isArray(o) && o.some((x) => typeof x === "string" && answerIsOption(q.answer, x));
    } catch {
      return false;
    }
  });
  return {
    from,
    to,
    reports: rows.length,
    tapped: n("tapped"),
    typed: n("typed"),
    closed: n("closed"),
    other: n("other"),
    waiting: n("waiting"),
    medianMin: median(waits),
    long: waits.filter((w) => w > LONG_WAIT_MIN).length,
    drafted: rows.filter((r) => r.drafted).length,
    later,
    answered: asked.length,
    answeredByOption: listed.length,
  };
}

const topicOf = (t: TaskInfo) => planLabel(t.title) ?? t.project ?? "そのほか";

export function replyStats(opts: { includePrivate: boolean }, now = new Date()): ReplyStats {
  const db = getDb();
  const startedAt =
    db.get<{ at: string | null }>(
      sql`SELECT min(created_at) AS at FROM activity_log WHERE action = 'comment' AND actor LIKE 'ai:%' AND json_valid(detail)
        AND json_extract(detail, '$.kind') = 'report' AND json_extract(detail, '$.decisions') IS NOT NULL`
    )?.at ?? null;
  const back = (iso: string) => new Date(Date.parse(iso) - REPLY_DAYS * DAY_MS).toISOString();
  // 今の瞬間に届いた物も入れる(期間の終わりは、その時刻を含まない)
  const to = new Date(now.getTime() + 1).toISOString();
  const recent = back(now.toISOString());
  const from = startedAt && startedAt > recent ? startedAt : recent;
  const rows = replies(from, to, opts.includePrivate);
  const later = laters(from, to, opts.includePrivate);
  const topics = new Map<string, { rows: Reply[]; later: number }>();
  const slot = (t: TaskInfo) => {
    const k = topicOf(t);
    if (!topics.has(k)) topics.set(k, { rows: [], later: 0 });
    return topics.get(k)!;
  };
  for (const r of rows) slot(r.task).rows.push(r);
  for (const t of later) slot(t).later++;
  return {
    startedAt,
    // 「あとで」の記録は、この数え方と一緒に付け始めた。前の期間は、少なく見えるので数を出さない
    before: startedAt ? windowOf(back(startedAt), startedAt, opts.includePrivate, replies(back(startedAt), startedAt, opts.includePrivate), null) : null,
    now: windowOf(from, to, opts.includePrivate, rows, later.length),
    topics: [...topics.entries()]
      .map(([name, v]) => ({
        name,
        reports: v.rows.length,
        typed: v.rows.filter((r) => r.how === "typed").length,
        later: v.later,
        medianMin: median(v.rows.flatMap((r) => (r.min === null ? [] : [r.min]))),
      }))
      .filter((t) => t.typed + t.later > 0)
      .sort((a, b) => b.typed + b.later - (a.typed + a.later) || b.reports - a.reports || a.name.localeCompare(b.name, "ja"))
      .slice(0, TOPICS_MAX),
  };
}
