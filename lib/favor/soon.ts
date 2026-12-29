/**
 * 渡された頼み事(#1826)を、少し待ってから整え、結果を知らせる。
 *
 * - 続けて何通も渡される事がある。最後に渡された物から少し待ち、まとめて1回で読む(時刻の決まりは lib/favor/sort.ts の startMs)
 * - 知らせは、1回に1通。通知の札(tag)を同じにして、前の通知を置き換える。画面から渡した物は、画面に出るので知らせない
 * - 「頼まれた」の印は、10分後に中身を聞く
 * - サーバーは使われない間は眠るので、整え終わるまで・聞くまでの間だけ起きておく(stayAwake)。
 *   それでも眠った時は、次に渡された時・画面を開いた時・毎時の処理で拾う
 */
import { sql } from "drizzle-orm";
import { monthStart } from "../chat/cost";
import { leadNear } from "../chat/leadSoon";
import { getDb } from "../db";
import { sendFavorNow } from "../pushQueue";
import type { PushPayload } from "../push";
import { FAVOR_RESERVE_USD, sortWaiting, startMs, type Sorted } from "./sort";
import { cues, dayOf, favorKey, favorsOf, favorSpend, nextMarkMs, purgeFavors, redoIds, takeDueMarks, waitingItems, whenWord, type Favor } from "./store";

const g = globalThis as unknown as { __favorTimer?: ReturnType<typeof setTimeout> | null; __favorMark?: ReturnType<typeof setTimeout> | null; __favorBusy?: boolean; __favorAwake?: boolean };

/** テストの中では、自分からは動かない(時計を進めて tick を呼ぶ) */
const off = () => !!process.env.NODE_TEST_CONTEXT;

/** 物か印を受けた・画面を開いた後に呼ぶ。整える時刻と、印の中身を聞く時刻に、タイマーを掛ける。何度呼んでも、時刻は延びない */
export function favorSoon(now = new Date()): void {
  if (off()) return;
  const at = startMs(now.getTime());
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

const hm = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" });

/** 題名の後ろに、いつやるかを付ける(「クリーニングを受け取る → 土曜の午前」) */
const headOf = (f: Favor, today: string) => (whenWord(f, today) ? `${f.what} → ${whenWord(f, today)}` : f.what);
/** 人間が決める事のある札を、1行で書く */
function needOf(f: Favor): string {
  if (f.plain) return f.plain;
  if (f.lack.length) return `聞く事: ${f.lack.join("、")}`;
  if (f.like) return `同じ用事のタスク(#${f.like.seq})が、もう有ります。足すか、新しく作るかを選んでください`;
  if (f.held) return "前にタスクから戻した頼み事に、続きが来ました";
  if (f.isAsk === "unsure") return "頼み事か、はっきりしません。画面で見てください";
  return "「タスクにする」を押してください";
}

/** 1回分の結果を、1通の通知にする。more は、前からあるタスクに続きを足した札 */
export function sortedPush(favors: Favor[], now = new Date(), more: number[] = []): PushPayload {
  const asks = favors.filter((f) => f.isAsk !== "no");
  const url = asks.length === 1 ? `/favors?id=${asks[0].id}` : "/favors";
  const push = (title: string, lines: string[]): PushPayload => ({ title, body: lines.filter(Boolean).join("\n"), url, tag: "favor" });
  if (!asks.length) return push("新しい頼み事は、見つかりませんでした", [favors.find((f) => f.plain)?.plain ?? (favors[0] ? `「${favors[0].what}」など。7日の間は、画面に残します` : "")]);
  const today = dayOf(now);
  // 続きで、人間が決める事の出来たタスクは、決める方に並べる
  const done = asks.filter((f) => f.made && !f.plain);
  const need = asks.filter((f) => !done.includes(f));
  // 読み違えた頼み事が、知らないうちに7日で消えないように、一緒に知らせる
  const not = favors.length - asks.length;
  const rest = not ? [`ほかに、頼み事ではないと読んだ物が${not}つあります`] : [];
  if (!done.length) {
    if (need.length > 1) return push(`頼み事が ${need.length}つあります`, [...need.map((f) => `${f.what}(${needOf(f)})`), ...rest]);
    return push(need[0].what, [needOf(need[0]), ...rest]);
  }
  const also = need.map((f) => `${need.length > 1 ? "・" : "もう1つ: "}${f.what}(${needOf(f)})`);
  const talk = asks.some((f) => f.items.some((i) => i.talk)) ? ["写したのは、頼まれた文だけです"] : [];
  if (done.length > 1) return push(`${done.length}つを、タスクにしました`, [done.map((f) => headOf(f, today)).join(" / "), ...also, ...talk, ...rest]);
  const f = done[0];
  return push(headOf(f, today), [more.includes(f.id) ? "タスクに、続きを足しました" : "タスクにしました", f.why, ...also, ...talk, ...rest]);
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
  const favors = favorsOf(r.ids);
  if (favors.length) await sendFavorNow(sortedPush(favors, now, r.more), now);
  await warnSpend(now);
}

/** 待っている物を整える。1度に1つだけ動かし、動いている間に来た物は、その回の続きで読むか、予定を掛け直す */
export async function favorTick(clock: () => Date = () => new Date()): Promise<void> {
  if (g.__favorBusy) return;
  g.__favorBusy = true;
  try {
    await sortWaiting(clock, (r) => tell(r, clock()));
  } finally {
    g.__favorBusy = false;
  }
  // 続けて渡している途中で残した物に、予定を掛け直す。失敗した時は掛けない(同じ失敗を、休まず繰り返さないように)
  favorSoon(clock());
}

/** 時刻の来た印の中身を聞く。戻り値は、聞いた数 */
export async function askMarks(now = new Date()): Promise<number> {
  const due = takeDueMarks(now);
  for (const d of due)
    await sendFavorNow({ title: "さっきの頼み事の中身は?", body: `${hm(d.at)} に「${d.mark}」と残した物です。押すと、一言で足せます`, url: `/favors?id=${d.id}`, tag: `favor-mark-${d.id}` }, now);
  if (due.length) favorSoon(now);
  return due.length;
}

/** 毎時の処理から呼ぶ。眠っていた間の分を拾い、古い物を消す。Claude を待つので、毎時の処理は、終わりを待たない */
export async function favorHourly(clock: () => Date = () => new Date()): Promise<void> {
  purgeFavors(clock());
  await askMarks(clock());
  // 読み終わるまで、サーバーを眠らせない
  favorSoon(clock());
  await favorTick(clock);
}

// ---- 眠らないようにする ----

/** 1回のつながりで、起きておく長さの上限 */
export const STAY_MS = 15 * 60_000;
/** つないだままにする間、何かを流す間隔。fly は、60秒流れないつながりを切る */
const BEAT_MS = 20_000;

/** もうすぐ、印の中身を聞く */
function markSoon(nowMs: number): boolean {
  const mark = nextMarkMs();
  return mark !== null && mark - nowMs <= STAY_MS;
}
/** まだ起きている用があるか。整えていない物か、読んでいない合図がある・もうすぐ印の中身を聞く・もうすぐ声の会話を仕切る(#1837) */
export const busyUntil = (nowMs: number): boolean => !!g.__favorBusy || waitingItems().length > 0 || cues().length > 0 || redoIds().length > 0 || markSoon(nowMs) || leadNear(new Date(nowMs));

/**
 * 用が済むまで、サーバーを眠らせない。fly は、つながりが1つも無いと数分で眠らせる。
 * そこで、外から見える自分の住所に1本つなぎ、用が済むまで少しずつ流す(app/api/favors/stay)。fly の上でだけ動かす
 */
export async function stayAwake(): Promise<void> {
  const app = process.env.FLY_APP_NAME;
  if (!app || g.__favorAwake) return;
  g.__favorAwake = true;
  const began = Date.now();
  try {
    const res = await fetch(`https://${app}.fly.dev/api/favors/stay`, { headers: { "x-favor-key": favorKey() }, signal: AbortSignal.timeout(STAY_MS + 60_000) });
    const reader = res.body?.getReader();
    while (reader && !(await reader.read()).done);
  } catch {
    // つなげなくても、次に起きた時に聞く
  } finally {
    g.__favorAwake = false;
  }
  // つないでいる間に残された印が、まだ聞かれていなければ、つなぎ直す(1本の長さの上限で、後の印が置いていかれないように)
  if (Date.now() - began > 60_000 && markSoon(Date.now())) void stayAwake();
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
        timer.unref?.();
      };
      beat();
    },
    cancel() {
      if (timer) clearTimeout(timer);
    },
  });
}
