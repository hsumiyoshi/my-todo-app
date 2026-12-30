/**
 * Claude アプリの AI への、声で話す時の決まり(APP_HINT)を、いつ全文で添えるか(#1860)。
 * 道具を呼ぶたびに全文を添えると、読む量が増えて、声の返事が遅くなる。
 * 続けて呼んでいる間と、live_start で決まりを渡した後は、短い形にする
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { APP_HINT, APP_HINT_SHORT, isAppActor } from "./app";
import { startedWithin } from "./talks";

const KEY = "live.hint";
/** 前の呼び出しからこの間(分)が空いたら、別の会話かもしれないので、全文を添え直す */
const QUIET_MIN = 10;
/** 続けて呼んでいても、全文を添え直す間(分) */
const FULL_MIN = 60;

interface Last {
  actor: string;
  /** 最後に全文を添えた時刻と、最後に呼ばれた時刻 */
  full: string;
  at: string;
}

/** 道具の返事に添える決まり。Claude アプリの AI でなければ null */
export function hintFor(actor: string, now = new Date()): string | null {
  if (!isAppActor(actor)) return null;
  const db = getDb();
  const raw = db.get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${KEY}`)?.value;
  const last = raw ? (JSON.parse(raw) as Last) : null;
  const within = (iso: string, min: number) => {
    const age = now.getTime() - Date.parse(iso);
    return age >= 0 && age <= min * 60_000;
  };
  const known = last?.actor === actor && within(last.at, QUIET_MIN) && within(last.full, FULL_MIN);
  const brief = known || startedWithin(actor, now);
  const next: Last = { actor, full: brief ? (last?.actor === actor ? last.full : "") : now.toISOString(), at: now.toISOString() };
  db.run(sql`INSERT INTO meta (key, value) VALUES (${KEY}, ${JSON.stringify(next)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return brief ? APP_HINT_SHORT : APP_HINT;
}
