/**
 * Claude アプリの AI と話した事(#1825)を、秘書に知らせる文。秘書は、その会話を聞いていない。
 * 窓で続きを話せるように、話の要約と、決まった事・変えた物(戻した物は除く)を渡す
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { nowLabel } from "../chat/time";
import { actsOf } from "./acts";
import { aboutLines, summaryOf, type TalkRow, talksOn } from "./talks";

/** 渡す会話の数(新しい順) */
const TALKS = 3;

/** 1回分。何も残っていない会話は、出さない */
function told(r: TalkRow): string[] {
  const s = summaryOf(r);
  const acts = actsOf(r.id).filter((a) => !a.undone).map((a) => a.text);
  const parts = ([["話した事の要約", aboutLines(r)], ["決まった事", s.decided], ["思いつき", s.ideas], ["次の一歩", s.next], ["変えた物", acts]] as const).filter(([, l]) => l.length > 0).map(([k, l]) => `${k}: ${l.join(" / ")}`);
  return parts.length ? [`- 人間が Claude アプリの AI と話した(${nowLabel(new Date(r.started_at)).slice(5)})。${parts.join("。")}`] : [];
}

/** 前に秘書と話した時刻(from)から後に、何かが届いた会話。古い順 */
export function talkDigest(from: string): string[] {
  const rows = getDb().all<TalkRow>(sql`SELECT * FROM live_talks WHERE coalesce(last_at, created_at) >= ${from} ORDER BY coalesce(last_at, created_at) DESC, id DESC LIMIT ${TALKS}`);
  return rows.reverse().flatMap(told);
}

/** その日の会話の全部。秘書が get_day で、前の日の話を読み返す */
export const dayTalks = (day: string): string[] => talksOn(day).flatMap(told);
