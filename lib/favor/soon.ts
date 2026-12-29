/**
 * 渡された頼み事(#1826)を、少し待ってから整え、結果を知らせる。
 *
 * - 続けて何通も渡される事がある。最後に渡された物から QUIET_MS だけ待ち、まとめて1回で読む。待ち続けないよう、長くても MAX_WAIT_MS まで
 * - 知らせは、1回に1通。通知の札(tag)を同じにして、前の通知を置き換える。画面から渡した物は、画面に出るので知らせない
 * - 「頼まれた」の印は、10分後に中身を聞く
 * - サーバーは使われない間は眠るので、整え終わるまで・聞くまでの間だけ起きておく(stayAwake)。
 *   それでも眠った時は、次に渡された時・画面を開いた時・毎時の処理で拾う
 */
import { sql } from "drizzle-orm";
import { monthStart } from "../chat/cost";
import { getDb } from "../db";
import { sendFavorNow } from "../pushQueue";
import type { PushPayload } from "../push";
import { FAVOR_RESERVE_USD, sortWaiting, type Sorted } from "./sort";
import { favorKey, favorSpend, nextMarkMs, openFavors, purgeFavors, redoIds, takeDueMarks, waitingItems, type Favor, type Via } from "./store";

/** 続けて渡される物を待つ間(ミリ秒)。コピーして渡すのに、1通で10秒ほどかかる */
export const QUIET_MS = 12_000;
export const MAX_WAIT_MS = 60_000;
/** 画面から渡した時の間。画面の前で待っているので、短くする */
export const PAGE_WAIT_MS = 1_500;

const g = globalThis as unknown as { __favorTimer?: ReturnType<typeof setTimeout> | null; __favorMark?: ReturnType<typeof setTimeout> | null; __favorBusy?: boolean; __favorAwake?: boolean };

/** テストの中では、自分からは動かない(時計を進めて tick を呼ぶ) */
const off = () => !!process.env.NODE_TEST_CONTEXT;

/** 整え始める時刻(ミリ秒)。渡された物が無ければ null */
export function startMs(via: Via, nowMs: number): number | null {
  const first = waitingItems()[0];
  if (!first) return redoIds().length ? nowMs : null;
  const wait = via === "page" ? PAGE_WAIT_MS : QUIET_MS;
  return Math.max(nowMs, Math.min(nowMs + wait, Date.parse(first.at) + MAX_WAIT_MS));
}

/** 物か印を受けた・画面を開いた後に呼ぶ。整える時刻と、印の中身を聞く時刻に、タイマーを掛ける */
export function favorSoon(via: Via = "page", now = new Date()): void {
  if (off()) return;
  const at = startMs(via, now.getTime());
  if (at !== null) {
    if (g.__favorTimer) clearTimeout(g.__favorTimer);
    g.__favorTimer = setTimeout(() => {
      g.__favorTimer = null;
      void favorTick().catch((e) => console.error("favor: tick failed", e instanceof Error ? e.message : e));
    }, at - now.getTime());
    g.__favorTimer.unref?.();
  }
  if (busyUntil(now.getTime())) void stayAwake();
  const mark = nextMarkMs();
  if (g.__favorMark) clearTimeout(g.__favorMark);
  g.__favorMark = null;
  if (mark === null) return;
  // 過ぎた物はすぐ聞く。1日より先には掛けない
  g.__favorMark = setTimeout(() => void askMarks().catch(() => {}), Math.min(Math.max(mark - now.getTime(), 0), 86_400_000));
  g.__favorMark.unref?.();
}

/** 画面を開いた時に呼ぶ。待っている物が有るのに、動く予定が無い時だけ掛け直す(読み直すたびに延ばさない) */
export function favorResume(now = new Date()): void {
  if (!g.__favorTimer && !g.__favorBusy) favorSoon("page", now);
}

const hm = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" });

/** 1回分の結果を、1通の通知にする */
export function sortedPush(favors: Favor[]): PushPayload {
  const asks = favors.filter((f) => f.isAsk !== "no");
  if (!asks.length) return { title: "頼み事は、見つかりませんでした", body: favors[0] ? `「${favors[0].what}」など。7日の間は、画面に残します` : "", url: "/favors", tag: "favor" };
  if (asks.length > 1) return { title: `頼み事が ${asks.length}つあります`, body: asks.map((f) => f.what).join(" / "), url: "/favors", tag: "favor" };
  const f = asks[0];
  const lines = f.plain ? [f.plain] : [`いつまで: ${f.when || "書いていません"}`, ...(f.lack.length ? [`確認する事: ${f.lack[0]}`] : [])];
  return { title: f.what, body: lines.join("\n"), url: `/favors?id=${f.id}`, tag: "favor" };
}

const WARNED = "favor.warned";
/** 費用が上限の8割を超えた時と、上限に届いた時に、月に1回ずつ知らせる(黙って止めない) */
async function warnSpend(now: Date): Promise<void> {
  const { usd, cap, near } = favorSpend(now);
  if (!near) return;
  const full = usd + FAVOR_RESERVE_USD > cap;
  const step = `${monthStart(now).toISOString()}:${full ? "full" : "near"}`;
  const db = getDb();
  if (db.get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${WARNED}`)?.value === step) return;
  db.run(sql`INSERT INTO meta (key, value) VALUES (${WARNED}, ${step}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  await sendFavorNow({
    title: full ? `頼み事の費用が、今月の上限(${cap}ドル)に届きました` : `頼み事の費用が、今月 ${usd.toFixed(1)}ドルになりました`,
    body: full ? "来月の1日まで、渡した物は整えずに、文のまま残します" : `上限は ${cap}ドルです。届くと、渡した物は整えずに、文のまま残します`,
    url: "/favors",
    tag: "favor-spend",
  });
}

async function tell(r: Sorted, now: Date): Promise<void> {
  const favors = openFavors().filter((f) => r.ids.includes(f.id));
  if (!r.quiet && favors.length) await sendFavorNow(sortedPush(favors), now);
  await warnSpend(now);
}

/** 待っている物を整える。1度に1つだけ動かし、動いている間に来た物は、その回の続きで読む */
export async function favorTick(clock: () => Date = () => new Date()): Promise<void> {
  if (g.__favorBusy) return;
  g.__favorBusy = true;
  try {
    await sortWaiting(clock, (r) => tell(r, clock()));
  } finally {
    g.__favorBusy = false;
  }
}

/** 時刻の来た印の中身を聞く。戻り値は、聞いた数 */
export async function askMarks(now = new Date()): Promise<number> {
  const due = takeDueMarks(now);
  for (const d of due)
    await sendFavorNow({ title: "さっきの頼み事の中身は?", body: `${hm(d.at)} に「${d.mark}」と残した物です。押すと、一言で足せます`, url: `/favors?id=${d.id}`, tag: `favor-mark-${d.id}` }, now);
  if (due.length) favorSoon("page", now);
  return due.length;
}

/** 毎時の処理から呼ぶ。眠っていた間の分を拾い、古い物を消す */
export async function favorHourly(now = new Date()): Promise<void> {
  purgeFavors(now);
  await askMarks(now);
  await favorTick(() => now);
}

// ---- 眠らないようにする ----

/** 1回のつながりで、起きておく長さの上限 */
export const STAY_MS = 15 * 60_000;
/** つないだままにする間、何かを流す間隔。fly は、60秒流れないつながりを切る */
const BEAT_MS = 20_000;

/** まだ起きている用があるか。整えていない物がある・もうすぐ印の中身を聞く */
export function busyUntil(nowMs: number): boolean {
  const mark = nextMarkMs();
  return !!g.__favorBusy || waitingItems().length > 0 || redoIds().length > 0 || (mark !== null && mark - nowMs <= STAY_MS);
}

/**
 * 用が済むまで、サーバーを眠らせない。fly は、つながりが1つも無いと数分で眠らせる。
 * そこで、外から見える自分の住所に1本つなぎ、用が済むまで少しずつ流す(app/api/favors/stay)。fly の上でだけ動かす
 */
async function stayAwake(): Promise<void> {
  const app = process.env.FLY_APP_NAME;
  if (!app || g.__favorAwake) return;
  g.__favorAwake = true;
  try {
    const res = await fetch(`https://${app}.fly.dev/api/favors/stay`, { headers: { "x-favor-key": favorKey() }, signal: AbortSignal.timeout(STAY_MS + 60_000) });
    const reader = res.body?.getReader();
    while (reader && !(await reader.read()).done);
  } catch {
    // つなげなくても、次に起きた時に聞く
  } finally {
    g.__favorAwake = false;
  }
}

/** 用がある間だけ、少しずつ流す */
export function stayStream(beatMs = BEAT_MS, startedMs = Date.now()): ReadableStream<Uint8Array> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return new ReadableStream({
    start(c) {
      const beat = () => {
        const now = Date.now();
        if (!busyUntil(now) || now - startedMs > STAY_MS) return c.close();
        c.enqueue(new Uint8Array([46]));
        timer = setTimeout(beat, beatMs);
      };
      beat();
    },
    cancel() {
      if (timer) clearTimeout(timer);
    },
  });
}
