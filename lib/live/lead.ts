/**
 * 声の会話の要約(#1825)のうち、秘書がまだ仕切っていない分(#1837)。
 * 「仕切る」は、決まった事・次の一歩を今あるタスクに照らし、まだの物を札にして、窓に短いまとめを出す事。動かすのは lib/chat/lead.ts。
 *
 * 要約は、話が一段落するたびに何度も届く。どこまで仕切ったかを会話ごとに残し(led_at と led)、次は新しい分だけを渡す
 */
import { sql } from "drizzle-orm";
import { nowLabel } from "../chat/time";
import { getDb } from "../db";
import { actsOf } from "./acts";
import { aboutLines, summaryOf, type TalkRow } from "./talks";

/** 最後の要約から、これだけ静かなら、話が止まったと見る。話の途中で何度も仕切らない */
export const LEAD_QUIET_MS = 3 * 60_000;
/** 窓を開いて待っている時は、短くする */
export const LEAD_OPEN_MS = 30_000;
/** うまくいかなかった時に、同じ分を試す数と、次までの間 */
export const LEAD_TRIES = 5;
export const LEAD_RETRY_MS = 10 * 60_000;
/** 前に仕切った分を、文脈として渡す長さ */
const BEFORE_MAX = 2_000;

/** led の中身。n は仕切った要約の行の数、sum は仕切ったまとめの行、conv は仕切った窓の話 */
interface Led {
  n: number;
  sum: string[];
  conv: number | null;
  /** うまくいかなかった記録。told は、試した時の told_at(新しい要約が届いたら、数え直す) */
  failed?: { told: string; n: number; next: string };
}
const ledOf = (r: Pick<TalkRow, "led">): Led => ({ n: 0, sum: [], conv: null, ...(r.led ? (JSON.parse(r.led) as Partial<Led>) : {}) });
const failedOf = (r: TalkRow) => {
  const f = ledOf(r).failed;
  return f && f.told === r.told_at ? f : null;
};

/** まだ仕切っていない要約のある会話。古い順。要約の無い会話と、この仕組みの前に届いた物は、どちらの時刻も空なので入らない */
export const waitingTalks = (): TalkRow[] => getDb().all<TalkRow>(sql`SELECT * FROM live_talks WHERE led_at IS NOT told_at ORDER BY told_at, id`);

/** この窓の話で、もう全部を仕切ったか。その後に変えた物があれば、まだ伝えていない */
export const ledHere = (r: TalkRow, convId: number | null): boolean => convId !== null && !!r.told_at && r.led_at === r.told_at && ledOf(r).conv === convId && (r.last_at ?? "") <= r.told_at;

/**
 * 自分から仕切り始める時刻(ミリ秒)。待つ物が無ければ null。何度試してもうまくいかない分は、待たない(人間が話しかけた時に渡す)。
 * 会話が2つ続いた時は、後の方が静かになってから、まとめて仕切る
 */
export function leadDue(quietMs: number): number | null {
  const rows = waitingTalks().filter((r) => (failedOf(r)?.n ?? 0) < LEAD_TRIES);
  if (!rows.length) return null;
  return Math.max(...rows.flatMap((r) => [Date.parse(r.told_at!) + quietMs, Date.parse(failedOf(r)?.next ?? r.told_at!)]));
}

const clip = (lines: string[], max: number): string => {
  const s = lines.join(" / ");
  return s.length > max ? `…${s.slice(-max)}` : s;
};

/** 1回分の会話。新しく届いた分・前に仕切った分・会話の間に変えた物 */
function told(r: TalkRow, convId: number): string[] {
  const led = ledOf(r);
  const about = aboutLines(r);
  const sum = summaryOf(r);
  const seen = new Set(led.sum);
  const fresh = (l: string[]) => l.filter((s) => !seen.has(s));
  const acts = actsOf(r.id).filter((a) => !a.undone).map((a) => a.text);
  const rows = [
    ["話した事の要約", about.slice(led.n)],
    ["決まった事", fresh(sum.decided)],
    ["思いつき", fresh(sum.ideas)],
    ["次の一歩", fresh(sum.next)],
  ] as const;
  const before = led.conv === convId ? "" : clip([...about.slice(0, led.n), ...led.sum], BEFORE_MAX);
  return [
    `## ${nowLabel(new Date(r.started_at)).slice(5)} からの会話`,
    ...rows.filter(([, l]) => l.length > 0).flatMap(([k, l]) => [`新しく届いた${k}:`, ...l.map((s) => `- ${s}`)]),
    ...(before ? [`前に仕切った分(もう扱った。思い出すためだけに読む): ${before}`] : led.n + led.sum.length > 0 ? ["前に届いた分は、もうこの話の中で仕切ってあります。"] : []),
    ...(acts.length ? [`会話の間に、もう変えた物: ${acts.join(" / ")}`] : []),
  ];
}

export interface Unled {
  lines: string[];
  /** 仕切り終わった。読んだ分までを済みにする(その間に届いた分は、次に回る) */
  done(): void;
  /** うまくいかなかった。間を空けて、もう一度試す。tries は、使った回数(もう試さない時は LEAD_TRIES) */
  failed(now: Date, tries?: number): void;
}

/** まだ仕切っていない分を、秘書に渡す文にする。無ければ null */
export function unled(convId: number): Unled | null {
  const rows = waitingTalks();
  if (!rows.length) return null;
  const db = getDb();
  const save = (r: TalkRow, led: Led, ledAt: string | null) => db.run(sql`UPDATE live_talks SET led = ${JSON.stringify(led)}, led_at = ${ledAt} WHERE id = ${r.id}`);
  return {
    lines: rows.flatMap((r) => told(r, convId)),
    done: () => {
      for (const r of rows) save(r, { n: aboutLines(r).length, sum: Object.values(summaryOf(r)).flat(), conv: convId }, r.told_at);
    },
    failed: (now, tries = 1) => {
      for (const r of rows) {
        const n = (failedOf(r)?.n ?? 0) + tries;
        save(r, { ...ledOf(r), failed: { told: r.told_at!, n, next: new Date(now.getTime() + n * LEAD_RETRY_MS).toISOString() } }, r.led_at);
      }
    },
  };
}
