import { sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { ValidationError } from "./tasks";

/**
 * 定期の仕事の記録(#596)。メールの取り込みのように、人間が見ていない間に動く仕事が、回ごとに1行を残す。
 * 起票が0件の回は何も残らず、動いたかどうかを人間が聞かないと分からなかった。
 * 残すのは、仕事の名前・動いた時刻・うまくいったか・1行の結果だけ。時刻はデータベースが付ける(送る側の時計を信じない)。
 * 結果には数と状態だけを書く約束にする(メールの送り主や件名のような中身は書かない)。画面は AI 画面の上に出す
 */

/** 仕事の名前の長さの上限 */
export const JOB_NAME_MAX = 40;
/** 1行の結果の長さの上限 */
export const JOB_SUMMARY_MAX = 120;
/** 残す件数。1日4回の仕事が3つあっても、1か月分は残る */
export const JOB_RUN_KEEP = 400;
/** 1回に読める件数の上限 */
export const JOB_RUN_LIST_MAX = 100;

export interface JobRun {
  id: number;
  /** 動いた時刻(UTC の ISO) */
  at: string;
  job: string;
  /** 送った主体(ai:claude-code:mail など) */
  actor: string;
  ok: boolean;
  summary: string;
}

type Row = { id: number; at: string; job: string; actor: string; ok: number; summary: string };
const toRun = (r: Row): JobRun => ({ id: r.id, at: r.at, job: r.job, actor: r.actor, ok: r.ok === 1, summary: r.summary });

/** 1行にする(改行や続く空白は、空白1つに畳む) */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** 1回の記録を足し、JOB_RUN_KEEP 件より古い物を消す */
export function recordJobRun(input: unknown, actor: Actor, now = new Date()): JobRun {
  const r = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const job = typeof r.job === "string" ? oneLine(r.job) : "";
  if (!job) throw new ValidationError("job(仕事の名前)が要ります");
  if (job.length > JOB_NAME_MAX) throw new ValidationError(`job は${JOB_NAME_MAX}文字までです`);
  const summary = typeof r.summary === "string" ? oneLine(r.summary) : "";
  if (!summary) throw new ValidationError("summary(1行の結果)が要ります");
  if (summary.length > JOB_SUMMARY_MAX) throw new ValidationError(`summary は${JOB_SUMMARY_MAX}文字までです`);
  if (r.ok !== undefined && typeof r.ok !== "boolean") throw new ValidationError("ok は true か false です");
  const ok = r.ok !== false;

  const db = getDb();
  const at = now.toISOString();
  const row = db.get<Row>(
    sql`INSERT INTO job_runs (at, job, actor, ok, summary) VALUES (${at}, ${job}, ${actor}, ${ok ? 1 : 0}, ${summary})
      RETURNING id, at, job, actor, ok, summary`
  )!;
  db.run(sql`DELETE FROM job_runs WHERE id <= ${row.id - JOB_RUN_KEEP}`);
  return toRun(row);
}

/** 新しい順に読む。job を渡すと、その仕事の分だけ */
export function listJobRuns(limit = 20, job?: string): JobRun[] {
  const n = Math.max(1, Math.min(JOB_RUN_LIST_MAX, Math.floor(limit) || 20));
  const rows = job
    ? getDb().all<Row>(sql`SELECT id, at, job, actor, ok, summary FROM job_runs WHERE job = ${job} ORDER BY id DESC LIMIT ${n}`)
    : getDb().all<Row>(sql`SELECT id, at, job, actor, ok, summary FROM job_runs ORDER BY id DESC LIMIT ${n}`);
  return rows.map(toRun);
}
