import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { humanSeenState } from "./humanSeen";
import { pushEnabled, sendPushToAll, type PushPayload } from "./push";
import {
  bundleText,
  decide,
  dueAtFor,
  isWatching,
  nextCheckMs,
  nightLine,
  planFlush,
  PUSH_KINDS,
  sawAfter,
  type Decision,
  type Hold,
  type PendingPush,
  type PushKind,
  type PushText,
} from "./pushPolicy";

/**
 * 通知の出し方(#646)。質問・報告・返信の通知は、ここを通す。決まりは lib/pushPolicy.ts。
 * - すぐ送る物は、そのまま送る
 * - 持つ物は push_pending に置き、時刻が来たら確かめる(見ていれば捨て、見ていなければ送る)
 * - 夜の分は、朝のリマインド(lib/reminderJob.ts)が件数だけを拾う
 * 確かめるのは、次の出来事が来た時・サーバーの中のタイマー・毎時の処理の3つ。
 * サーバーは使われていない間は眠るので、タイマーだけには頼らない
 */

/** 送る口。テストで差し替える(本番は、ブラウザの通知) */
interface Transport {
  enabled: () => boolean;
  send: (payload: PushPayload) => Promise<number>;
}
const REAL: Transport = { enabled: pushEnabled, send: sendPushToAll };
let transport: Transport = REAL;
/** テスト用: 送る口を差し替える(null で元に戻す) */
export function setPushTransport(t: Transport | null): void {
  transport = t ?? REAL;
}

const META_LAST_BUNDLE = "push.lastBundleAt";
/** 数の記録を残す日数 */
export const PUSH_LOG_KEEP_DAYS = 180;

function lastBundleMs(): number | null {
  const raw = getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${META_LAST_BUNDLE}`)?.value;
  const ms = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(ms) ? ms : null;
}
function setLastBundle(now: Date): void {
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${META_LAST_BUNDLE}, ${now.toISOString()}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}

/** 記録に残す結果。sent = すぐ送った / held_* = 持った / seen = 見たので捨てた / late = 後から1通で送った / bundled = まとめに入れた / digest = 朝のリマインドに入れた */
export type PushOutcome = "sent" | "held_night" | "held_active" | "held_bundle" | "seen" | "late" | "bundled" | "digest" | "push";
function log(kind: PushKind | "bundle", outcome: PushOutcome, now: Date): void {
  getDb().run(sql`INSERT INTO push_log (at, kind, outcome) VALUES (${now.toISOString()}, ${kind}, ${outcome})`);
}

interface PendingRow {
  id: number;
  kind: string;
  hold: string;
  title: string;
  body: string;
  url: string;
  tag: string;
  due_at: string;
  created_at: string;
}
export function pendingPushes(): PendingPush[] {
  return getDb()
    .all<PendingRow>(sql`SELECT id, kind, hold, title, body, url, tag, due_at, created_at FROM push_pending ORDER BY id`)
    .filter((r) => (PUSH_KINDS as string[]).includes(r.kind))
    .map((r) => ({
      id: r.id,
      kind: r.kind as PushKind,
      hold: r.hold as Hold,
      title: r.title,
      body: r.body,
      url: r.url,
      tag: r.tag,
      dueMs: Date.parse(r.due_at),
      createdMs: Date.parse(r.created_at),
    }));
}
function remove(items: PendingPush[]): void {
  for (const i of items) getDb().run(sql`DELETE FROM push_pending WHERE id = ${i.id}`);
}

/** その時刻より後に、人間がアプリで見たか。サーバーの覚え(読み直しと操作)と、画面の行き来の記録の両方で見る */
function seenAfter(createdMs: number): boolean {
  const human = humanSeenState();
  if (sawAfter(createdMs, human.pollMs, human.actMs)) return true;
  const row = getDb().get<{ n: number } | undefined>(sql`SELECT 1 AS n FROM page_views WHERE at > ${new Date(createdMs).toISOString()} LIMIT 1`);
  return !!row;
}

const startOfDay = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

let timer: ReturnType<typeof setTimeout> | null = null;
/** 次に確かめる時刻に、タイマーを掛け直す(サーバーが起きている間だけ効く) */
function schedule(now: Date): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const at = nextCheckMs(pendingPushes(), { hour: now.getHours(), nowMs: now.getTime(), lastBundleMs: lastBundleMs(), startOfDayMs: startOfDay(now) });
  if (at === null) return;
  // setTimeout の上限(約24日)を超えない。夜をまたいでも、1日より先には掛けない
  timer = setTimeout(() => void flushDuePushes().catch(() => {}), Math.min(at - now.getTime(), 86_400_000));
  timer.unref?.();
}

/**
 * 質問・報告・返信を、人間へ知らせる。すぐ送るか、持つかは、決まり(decide)で決める。
 * 戻り値は、どう扱ったか(テストと記録のため)。通知が使えない時は何もしない
 */
export async function notifyHuman(kind: PushKind, payload: PushText, now: Date = new Date()): Promise<Decision | "off"> {
  if (!transport.enabled()) return "off";
  // 先に、時刻の来た物を片付ける(まとめを送った時刻が変わると、今回の扱いも変わる)
  await flushDuePushes(now);
  const last = lastBundleMs();
  const human = humanSeenState();
  const decision = decide(kind, {
    hour: now.getHours(),
    nowMs: now.getTime(),
    watching: isWatching(now.getTime(), human.pollMs, human.actMs),
    lastBundleMs: last,
    pendingBundle: pendingPushes().some((p) => p.kind !== "question" && p.hold !== "night"),
  });
  if (decision === "send") {
    log(kind, "sent", now);
    if (kind !== "question") setLastBundle(now);
    await transport.send(payload).catch(() => 0);
    return decision;
  }
  const hold = decision.slice("hold-".length) as Hold;
  const due = new Date(dueAtFor(decision, now.getTime(), last)).toISOString();
  getDb().run(
    sql`INSERT INTO push_pending (kind, hold, title, body, url, tag, due_at, created_at) VALUES (${kind}, ${hold}, ${payload.title}, ${payload.body}, ${payload.url}, ${payload.tag}, ${due}, ${now.toISOString()})`
  );
  log(kind, `held_${hold}` as PushOutcome, now);
  schedule(now);
  return decision;
}

let flushing = false;
/**
 * 持っている通知のうち、時刻の来た物を片付ける。見た物は捨て、質問は1通ずつ、報告と返信はまとめて1通で送る。
 * 戻り値は、送った通知の数
 */
export async function flushDuePushes(now: Date = new Date()): Promise<number> {
  if (flushing || !transport.enabled()) return 0;
  flushing = true;
  try {
    const items = pendingPushes();
    if (items.length === 0) return 0;
    const plan = planFlush(items, { hour: now.getHours(), nowMs: now.getTime(), lastBundleMs: lastBundleMs(), seenAfter });
    // 先に台帳から外す(送っている間に、次の確かめが同じ物を拾わないように)
    remove([...plan.seen, ...plan.singles, ...plan.bundle]);
    for (const i of plan.seen) log(i.kind, "seen", now);
    const out: PushText[] = [];
    for (const q of plan.singles) {
      log(q.kind, "late", now);
      out.push({ title: q.title, body: q.body, url: q.url, tag: q.tag });
    }
    if (plan.bundle.length > 0) {
      for (const i of plan.bundle) log(i.kind, plan.bundle.length === 1 ? "late" : "bundled", now);
      if (plan.bundle.length > 1) log("bundle", "push", now);
      setLastBundle(now);
      out.push(bundleText(plan.bundle));
    }
    for (const payload of out) await transport.send(payload).catch(() => 0);
    schedule(now);
    return out.length;
  } finally {
    flushing = false;
  }
}

/**
 * 朝のリマインドに足す1行(夜の間に持った分)。拾った物は、台帳から外す。
 * 見た物は数えない。昼に持っている物(まとめ待ち)は、そのまま残す
 */
export function takeNightLine(now: Date = new Date()): string | null {
  if (!transport.enabled()) return null;
  const night = pendingPushes().filter((p) => p.hold === "night");
  if (night.length === 0) return null;
  const seen = night.filter((p) => seenAfter(p.createdMs));
  const rest = night.filter((p) => !seen.includes(p));
  remove(night);
  for (const i of seen) log(i.kind, "seen", now);
  for (const i of rest) log(i.kind, "digest", now);
  return nightLine(rest);
}

/** 古い数の記録を消す(毎時の処理から呼ぶ) */
export function prunePushLog(now: Date = new Date()): void {
  const cutoff = new Date(now.getTime() - PUSH_LOG_KEEP_DAYS * 86_400_000).toISOString();
  getDb().run(sql`DELETE FROM push_log WHERE at < ${cutoff}`);
}

export interface PushCounts {
  /** 出来事の数(質問・報告・返信が起きた回数) */
  events: number;
  /** 端末へ送った通知の数(すぐ送った物 + 後から1通で送った物 + まとめの通知) */
  pushes: number;
  /** 朝のリマインドに回した数 */
  digest: number;
  /** アプリで見たので、送らなかった数 */
  seen: number;
  /** まとめの通知に入れた数 */
  bundled: number;
}

/** 直近 days 日の、通知の数(中身は読まない)。見直しが効いたかを見る */
export function pushCounts(days = 7, now: Date = new Date()): PushCounts {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = getDb().all<{ kind: string; outcome: string; n: number }>(sql`SELECT kind, outcome, COUNT(*) AS n FROM push_log WHERE at >= ${since} GROUP BY kind, outcome`);
  const sum = (pick: (r: { kind: string; outcome: string }) => boolean) => rows.filter(pick).reduce((a, r) => a + r.n, 0);
  const isEvent = (r: { kind: string }) => r.kind !== "bundle";
  return {
    events: sum((r) => isEvent(r) && (r.outcome === "sent" || r.outcome.startsWith("held_"))),
    pushes: sum((r) => r.outcome === "sent" || r.outcome === "late" || r.outcome === "push"),
    digest: sum((r) => r.outcome === "digest"),
    seen: sum((r) => r.outcome === "seen"),
    bundled: sum((r) => r.outcome === "bundled"),
  };
}
