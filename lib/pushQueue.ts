import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { humanSeenState } from "./humanSeen";
import { nightHold, openTonight, setNightOn, shownBy } from "./night";
import { pushEnabled, sendPushToAll, type PushPayload } from "./push";
import {
  bundleText,
  decide,
  dueAtFor,
  isWatching,
  nextCheckMs,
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
 * - 夜の0時〜朝7時の分は、朝まで持つ(#1748。lib/night.ts)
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

/**
 * 記録に残す結果。sent = すぐ送った / held_* = 持った / seen = 見たので捨てた / late = 後から1通で送った / bundled = まとめに入れた / push = まとめの通知そのもの
 * nobody = 送ったが、どの届け先にも届かなかった(#1122。前は送った事だけを数え、届いていない事に気付けなかった)
 */
export type PushOutcome = "sent" | "held_active" | "held_bundle" | "held_night" | "seen" | "late" | "bundled" | "push" | "nobody";
function log(kind: PushKind | "bundle" | "alert" | "favor", outcome: PushOutcome, now: Date): void {
  getDb().run(sql`INSERT INTO push_log (at, kind, outcome) VALUES (${now.toISOString()}, ${kind}, ${outcome})`);
}
/** 送って、どこにも届かなかった時は nobody を残す。戻り値は届いた数 */
async function deliver(kind: PushKind | "bundle" | "alert" | "favor", payload: PushPayload, now: Date): Promise<number> {
  const n = await transport.send(payload).catch(() => 0);
  if (n === 0) log(kind, "nobody", now);
  return n;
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

/**
 * 持っている通知のうち、その札(tag)の物を捨てる。戻り値は捨てた数。
 * クローン(#1261 の段3)が答えた質問の通知を、後から人間へ送らないため(答えの済んだ質問を知らせない)
 */
export function dropPendingPush(tag: string): number {
  const rows = getDb().all<{ id: number }>(sql`SELECT id FROM push_pending WHERE tag = ${tag}`);
  for (const r of rows) getDb().run(sql`DELETE FROM push_pending WHERE id = ${r.id}`);
  return rows.length;
}

/**
 * その時刻より後に、人間がアプリで見たか。サーバーの覚え(読み直しと操作)と、画面の行き来の記録の両方で見る。
 * 記録のうち、アプリを離れた記録(leave)は数えない(30回目のレビュー。見ないまま閉じた事を「見た」にしていた)
 */
function seenAfter(createdMs: number): boolean {
  const human = humanSeenState();
  if (sawAfter(createdMs, human.pollMs, human.actMs)) return true;
  const row = getDb().get<{ n: number } | undefined>(sql`SELECT 1 AS n FROM page_views WHERE at > ${new Date(createdMs).toISOString()} AND kind <> 'leave' LIMIT 1`);
  return !!row;
}

const nightUntil = (now: Date): number | null => nightHold(now.getTime())?.untilMs ?? null;

/**
 * 人間が「今夜は続ける」とした(#1748)。朝7時まで、昼と同じに届ける。効く終わりを返す。
 * 預かっていた物は、画面にすぐ全部出るので、通知を送らない。ただし、朝までは持っておく。
 * すぐ「朝にまとめる」に戻した時に、朝の1通から抜けていた(36回目のレビュー)。朝に捨てるかは flushDuePushes が決める
 */
export function keepGoingTonight(now: Date = new Date()): string {
  const until = openTonight(now.getTime());
  schedule(now);
  return until;
}
/** 夜の決まりを使うかを切り替える。夜に外した時に預かっていた物は、外したまま朝になれば捨てる(画面に出ているため) */
export function switchNight(on: boolean, now: Date = new Date()): void {
  setNightOn(on);
  schedule(now);
}

/**
 * 朝に届ける時に、もう済んでいる物か(夜に自分で開いて答えた・AI が取り下げた・閉じた・消した物)。
 * 朝の1通の件数に、済んだ物まで数えていた(36回目のレビュー)。何の通知かは札(tag)で見る。知らない札は、済んでいないとする
 */
function doneByMorning(p: PendingPush): boolean {
  const [, kind, id] = /^(question|delivered|reply)-(.+)$/.exec(p.tag) ?? [];
  if (!kind) return false;
  const open = sql`t.status NOT IN ('done', 'archived')`;
  const quiet = sql`NOT EXISTS (SELECT 1 FROM activity_log a WHERE a.task_id = t.id AND a.action = 'comment' AND a.actor = 'human' AND a.created_at > ${new Date(p.createdMs).toISOString()})`;
  const row = getDb().get(
    kind === "question"
      ? sql`SELECT 1 AS n FROM questions q JOIN tasks t ON t.id = q.task_id WHERE q.id = ${id} AND q.answered_at IS NULL AND ${open}`
      : kind === "delivered"
        ? sql`SELECT 1 AS n FROM tasks t WHERE t.id = ${id} AND t.status = 'doing' AND t.reported_at IS NOT NULL AND ${quiet}`
        : sql`SELECT 1 AS n FROM tasks t WHERE t.id = ${id} AND ${open} AND ${quiet}`
  );
  return !row;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let timerAtMs: number | null = null;
/** テスト用: タイマーを掛けてある時刻(掛けていなければ null) */
export function nextTimerMs(): number | null {
  return timerAtMs;
}
/** 次に確かめる時刻に、タイマーを掛け直す(サーバーが起きている間だけ効く) */
function schedule(now: Date): void {
  if (timer) clearTimeout(timer);
  timer = null;
  timerAtMs = null;
  const at = nextCheckMs(pendingPushes(), { nowMs: now.getTime(), lastBundleMs: lastBundleMs(), nightUntilMs: nightUntil(now) });
  if (at === null) return;
  timerAtMs = at;
  // setTimeout の上限(約24日)を超えない。1日より先には掛けない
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
  const night = nightUntil(now);
  const decision = decide(kind, {
    nowMs: now.getTime(),
    watching: isWatching(now.getTime(), human.pollMs, human.actMs),
    lastBundleMs: last,
    // 「今夜は続ける」の前に預かった物は、朝まで置いてあるだけなので、次の通知を待たせない
    pendingBundle: pendingPushes().some((p) => p.kind !== "question" && p.hold !== "night"),
    nightUntilMs: night,
  });
  if (decision === "send") {
    log(kind, "sent", now);
    if (kind !== "question") setLastBundle(now);
    await deliver(kind, payload, now);
    return decision;
  }
  const hold = decision.slice("hold-".length) as Hold;
  const due = new Date(dueAtFor(decision, now.getTime(), last, night)).toISOString();
  getDb().run(
    sql`INSERT INTO push_pending (kind, hold, title, body, url, tag, due_at, created_at) VALUES (${kind}, ${hold}, ${payload.title}, ${payload.body}, ${payload.url}, ${payload.tag}, ${due}, ${now.toISOString()})`
  );
  log(kind, `held_${hold}` as PushOutcome, now);
  schedule(now);
  return decision;
}

/**
 * 急ぎの知らせ(#877)を、すぐ送る。まとめず、画面を見ている最中でも持たず、見た事にして捨てない。
 * 数は lib/alerts.ts が絞る(AI 1つにつき、直近24時間に5件まで)。送った事は push_log に残す
 */
export async function sendAlertNow(payload: PushPayload, now: Date = new Date()): Promise<boolean> {
  if (!transport.enabled()) return false;
  log("alert", "sent", now);
  await deliver("alert", payload, now);
  return true;
}

/**
 * 人間が自分で渡した頼み事(#1826)への返事を、すぐ送る。本人が押した直後の結果なので、まとめず、夜も朝まで持たない。
 * 同じ札(tag)の通知は、後の物が前の物を置き換える
 */
export async function sendFavorNow(payload: PushPayload, now: Date = new Date()): Promise<boolean> {
  if (!transport.enabled()) return false;
  log("favor", "sent", now);
  await deliver("favor", payload, now);
  return true;
}

let flushing = false;
/**
 * 持っている通知のうち、時刻の来た物を片付ける。見た物は捨て、質問は1通ずつ、報告と返信と夜の分はまとめて1通で送る。
 * 戻り値は、送った通知の数
 */
export async function flushDuePushes(now: Date = new Date()): Promise<number> {
  if (flushing || !transport.enabled()) return 0;
  flushing = true;
  try {
    const items = pendingPushes();
    if (items.length === 0) return 0;
    const plan = planFlush(items, { nowMs: now.getTime(), lastBundleMs: lastBundleMs(), seenAfter, nightUntilMs: nightUntil(now), settled: (p) => shownBy(p.dueMs) || doneByMorning(p) });
    // 先に台帳から外す(送っている間に、次の確かめが同じ物を拾わないように)
    remove([...plan.seen, ...plan.singles, ...plan.bundle]);
    for (const i of plan.seen) log(i.kind, "seen", now);
    const out: { kind: PushKind | "bundle"; payload: PushText }[] = [];
    for (const q of plan.singles) {
      log(q.kind, "late", now);
      out.push({ kind: q.kind, payload: { title: q.title, body: q.body, url: q.url, tag: q.tag } });
    }
    if (plan.bundle.length > 0) {
      for (const i of plan.bundle) log(i.kind, plan.bundle.length === 1 ? "late" : "bundled", now);
      if (plan.bundle.length > 1) log("bundle", "push", now);
      setLastBundle(now);
      out.push({ kind: plan.bundle.length > 1 ? "bundle" : plan.bundle[0].kind, payload: bundleText(plan.bundle) });
    }
    for (const o of out) await deliver(o.kind, o.payload, now);
    schedule(now);
    return out.length;
  } finally {
    flushing = false;
  }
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
  /** アプリで見たので、送らなかった数 */
  seen: number;
  /** まとめの通知に入れた数 */
  bundled: number;
  /** 送ったが、どの届け先にも届かなかった通知の数(#1122) */
  undelivered: number;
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
    seen: sum((r) => r.outcome === "seen"),
    bundled: sum((r) => r.outcome === "bundled"),
    undelivered: sum((r) => r.outcome === "nobody"),
  };
}
