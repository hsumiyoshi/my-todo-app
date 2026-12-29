/**
 * 声の会話(#1825)で決まった事を、秘書に知らせる文。話した相手は Claude アプリの AI で、秘書は聞いていない。
 * 窓で続きを話せるように、まとめと、声で変えた物(戻した物は除く)を渡す
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { nowLabel } from "../chat/time";
import { actsOf } from "./acts";
import { summaryOf, type TalkRow } from "./talks";

/** 渡す会話の数(新しい順) */
const TALKS = 3;

export function talkDigest(from: string): string[] {
  const rows = getDb().all<TalkRow>(sql`SELECT * FROM live_talks WHERE created_at >= ${from} ORDER BY id DESC LIMIT ${TALKS}`).reverse();
  return rows.flatMap((r) => {
    const s = summaryOf(r);
    const acts = actsOf(r.id).filter((a) => !a.undone).map((a) => a.text);
    const parts = ([["決まった事", s.decided], ["思いつき", s.ideas], ["次の一歩", s.next], ["声で変えた物", acts]] as const).filter(([, l]) => l.length > 0).map(([k, l]) => `${k}: ${l.join(" / ")}`);
    return parts.length ? [`- 人間が Claude アプリの AI と声で話した(${nowLabel(new Date(r.started_at)).slice(5)})。${parts.join("。")}`] : [];
  });
}
