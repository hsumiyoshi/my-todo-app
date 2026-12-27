/**
 * 秘書の今週(#1486)。秘書の画面の「秘書の今週」に出す、今週(育ちの記録と同じ週)に秘書がした事の数。
 *
 * - どれも、秘書が作った時刻で数える。あなたが答えたか・合ったかは数えない(合ったかは、育ちの記録の合った割合で見る)
 * - 札は、窓に出した判断・振り分け・順番の札(#1336・#1348)。受付の窓の秘書が出した物も、秘書の物に数える(#1371 で1人にまとめた)
 * - 仕分けは、日付なしの仕分けの下書き(#1485)の行の数
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";

export interface WeekDone {
  /** AI の質問と報告に付けた、答えの下書き */
  drafts: number;
  /** 任された種類の質問に、代わりに答えた */
  answers: number;
  /** あなたへの質問 */
  asks: number;
  /** 朝の報告(#1754)で、あなたに聞いた物 */
  stall: number;
  /** 窓に出した札(判断・振り分け・順番) */
  cards: number;
  /** 日付なしの仕分けの下書き */
  triage: number;
}

const count = (q: ReturnType<typeof sql>) => getDb().get<{ n: number }>(q)?.n ?? 0;

/** from から to まで(to は含まない。ISO)に、秘書がした事の数 */
export function weekDone(from: string, to: string): WeekDone {
  return {
    drafts: count(sql`SELECT count(*) AS n FROM clone_drafts WHERE created_at >= ${from} AND created_at < ${to}`),
    answers: count(sql`SELECT count(*) AS n FROM clone_answers WHERE at >= ${from} AND at < ${to}`),
    asks: count(sql`SELECT count(*) AS n FROM clone_asks WHERE created_at >= ${from} AND created_at < ${to}`),
    stall: count(sql`SELECT count(*) AS n FROM stall_items i JOIN stall_reports r ON r.id = i.report_id WHERE r.created_at >= ${from} AND r.created_at < ${to}`),
    cards: count(sql`SELECT count(*) AS n FROM chat_proposals WHERE kind IN ('judgment', 'route', 'order') AND created_at >= ${from} AND created_at < ${to}`),
    triage: count(sql`SELECT count(*) AS n FROM triage_drafts WHERE created_at >= ${from} AND created_at < ${to}`),
  };
}
