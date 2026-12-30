/**
 * 声の会話の要約(#1825)が届いた後、話が止まった頃に、秘書を自分から動かす(#1837。動かす中身は lib/chat/turn.ts の runLeadTurn)。
 *
 * - 要約は、話が一段落するたびに届く。最後の要約から少し静かになるのを待ち、まとめて1回で仕切る(時間は lib/live/lead.ts)
 * - 要約が届いた時・窓を開いた時・毎時の処理が呼ぶ。人間が先に話しかけた時は、その返事の中で一緒に仕切る
 * - サーバーは使われない間は眠るので、仕切り終わるまで起きておく(頼み事と同じ口。lib/favor/soon.ts の stayAwake)
 * - 鍵が無い時と、月の上限に近い時は動かない。要約は残り、次に人間が話しかけた時に渡る
 *
 * 要約を受け取る所(lib/live/talks.ts)から呼ぶ。turn.ts と favor/soon.ts は後ろでこのファイルを読むので、動かす時に読む
 */
import { leadDue, LEAD_OPEN_MS, LEAD_QUIET_MS } from "../live/lead";
import { monthSpend } from "./cost";
import { chatApiKey } from "./settings";

/** 秘書がほかの返事を書いている時に、試し直すまでの間 */
const BUSY_MS = 15_000;
/** もうすぐ仕切ると見る間。これより先の物(失敗して間を空けている物)のためには、起きておかない */
const NEAR_MS = 5 * 60_000;

const g = globalThis as unknown as { __leadTimer?: ReturnType<typeof setTimeout> | null; __leadRunning?: boolean };

/** 自分からは動かない環境(テストの中・CLONE_AUTO=off) */
const off = () => !!process.env.NODE_TEST_CONTEXT || process.env.CLONE_AUTO === "off";

/** 自分から仕切り始める時刻(ミリ秒)。待つ物が無い・鍵が無い・月の上限に近い時は null */
export function leadAt(now: Date, open = false): number | null {
  const at = leadDue(open ? LEAD_OPEN_MS : LEAD_QUIET_MS);
  return at !== null && chatApiKey() && !monthSpend(now).stopped ? at : null;
}

/** 仕切っている最中か、もうすぐ仕切る。サーバーを起こしておく間と、窓を読み直す間の印 */
export function leadNear(now: Date, open = false): boolean {
  if (g.__leadRunning) return true;
  const at = leadAt(now, open);
  return at !== null && at - now.getTime() <= NEAR_MS;
}

function arm(ms: number): void {
  if (g.__leadTimer) clearTimeout(g.__leadTimer);
  g.__leadTimer = setTimeout(() => {
    g.__leadTimer = null;
    void run().catch((e) => console.error("lead: failed", e instanceof Error ? e.message : e));
  }, ms);
  g.__leadTimer.unref?.();
}

async function run(): Promise<void> {
  if (g.__leadRunning) return;
  g.__leadRunning = true;
  let r: string;
  try {
    r = await (await import("./turn")).runLeadTurn();
  } finally {
    g.__leadRunning = false;
  }
  // 仕切っている間に届いた分と、うまくいかなかった分に、予定を掛け直す
  if (r === "busy") arm(BUSY_MS);
  else leadSoon();
}

/** 要約が届いた・窓を開いた(open)・毎時の処理の時に呼ぶ。話が止まる頃に、タイマーを掛ける。後から届けば、延びる */
export function leadSoon(now = new Date(), open = false): void {
  if (off() || g.__leadRunning) return;
  const at = leadAt(now, open);
  if (at === null) return;
  arm(Math.max(at - now.getTime(), 0));
  if (leadNear(now, open)) void import("../favor/soon").then(({ stayAwake }) => stayAwake());
}
