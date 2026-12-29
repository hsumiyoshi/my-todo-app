import { isAutoMark } from "./dailyMarkRules";
import { settled } from "./talk";
import { dayOf } from "./todayThree";

/**
 * 今日やる(#1477)の決まり。画面とサーバーの両方が使う(データベースは触らない)。
 * 人間は、優先度とは別に、朝の仕分けで「今日やる」と決めた物に印を付けたいと頼んだ。
 * 今日の3つ(#730)と夜の締めは「使わなくなってきた」のでやめ、一覧で旗を付ける形にした(質問646・648)。
 * - 旗を付けた物は、一覧の一番上の「今日やる」に上がる
 * - 上がった物の丸を押すと、押した順に 1, 2, 3… が付く。もう一度押すと外れ、後ろの番号が1つずつ詰まる
 * - 旗と番号は、その日だけ。朝4時に新しい日になると、全部外れる(dayOf と同じ区切り)。予定日は変えない
 * - 毎日の物(#1783)には、朝、アプリが自動で立てる。番号は付けず、人間が付けた物の下に並べる(lib/dailyMarkRules.ts)
 * - 付け外しは人間だけ。AI は読むだけ(#1478 の準備の順に使う)
 * 読み書きは lib/todayMark.ts
 */

/** 見積の無い物の長さ(タイムラインの「空きに詰める」と同じ) */
export const TODAY_DEFAULT_MIN = 60;
/** 空きを数える終わりの時刻(この時刻まで) */
export const TODAY_FREE_UNTIL_HOUR = 22;

/** 今日やるの日。朝4時で区切る(0時を過ぎても、4時までは前の日) */
export function todayKey(now: Date = new Date()): string {
  return dayOf(now).date;
}

export interface TodayFields {
  todayOn?: string | null;
  todayNo?: number | null;
  todayAt?: string | null;
  /** 旗を付けた者(#1783)。auto は、毎日の物に自動で立てた旗 */
  todayBy?: string | null;
}

/** その日の旗が付いているか。前の日の旗は、付いていない物として扱う(朝に外す処理を持たない) */
export function isTodayOn(t: TodayFields, day: string): boolean {
  return !!t.todayOn && t.todayOn === day;
}

/** その日の番号。旗が前の日の物なら、番号も無い */
export function todayNoOf(t: TodayFields, day: string): number | null {
  return isTodayOn(t, day) && typeof t.todayNo === "number" && t.todayNo > 0 ? t.todayNo : null;
}

/**
 * 今日やるの並び。番号の付いた物を番号の順に先に、番号の無い物はその下に、旗を付けた順で。
 * 優先度と今の詰まりは、この並びに効かない(人間が付けた順だけ)。
 * 自動で立てた毎日の物(#1783)は、いちばん下。読むだけの物が、手を動かす物より上に来ないようにする
 */
export function sortToday<T extends TodayFields & { seq?: number | null }>(list: T[], day: string): T[] {
  return [...list].sort((a, b) => {
    const na = todayNoOf(a, day);
    const nb = todayNoOf(b, day);
    if (na !== null && nb !== null) return na - nb;
    if (na !== null) return -1;
    if (nb !== null) return 1;
    if (isAutoMark(a) !== isAutoMark(b)) return isAutoMark(a) ? 1 : -1;
    const ta = a.todayAt ?? "";
    const tb = b.todayAt ?? "";
    if (ta !== tb) return ta < tb ? -1 : 1;
    return (a.seq ?? 0) - (b.seq ?? 0);
  });
}

/** 時刻の書き方「2026-12-17T09:30:00」から、0時からの分 */
const minuteOf = (local: string) => Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));

/** その日の時間枠の始まり(分)。その日の枠が無ければ null */
export function blockStartOn(t: { timeBlockStart?: string | null }, day: string): number | null {
  return t.timeBlockStart && t.timeBlockStart.startsWith(day) ? minuteOf(t.timeBlockStart) : null;
}

/**
 * 番号の順と時間枠の順の食い違い。番号の順に見て、上の物より早い時刻の時間枠を持つ物を返す。
 * 時間枠に合わせて並べ替える処理は作らない(人間が見て気づければよい。#1477 の追加の要望)
 */
export function orderMismatch<T extends TodayFields & { id: string; timeBlockStart?: string | null }>(sorted: T[], day: string): Set<string> {
  const bad = new Set<string>();
  let latest = -1;
  for (const t of sorted) {
    if (todayNoOf(t, day) === null) continue;
    const start = blockStartOn(t, day);
    if (start === null) continue;
    if (start < latest) bad.add(t.id);
    latest = Math.max(latest, start);
  }
  return bad;
}

/** 見積の合計。済んだ物は数えない。見積の無い物は TODAY_DEFAULT_MIN で数え、その件数も返す */
export function estimateTotal(list: { status: string; talk?: unknown; estimateMin?: number | null }[]): { total: number; noEstimate: number; open: number } {
  let total = 0;
  let noEstimate = 0;
  let open = 0;
  for (const t of list) {
    if (settled(t)) continue;
    open++;
    if (t.estimateMin && t.estimateMin > 0) total += t.estimateMin;
    else {
      total += TODAY_DEFAULT_MIN;
      noEstimate++;
    }
  }
  return { total, noEstimate, open };
}

/**
 * 今から終わりの時刻までの空き(分)。ほかの予定の時間枠(今日やるに入っていない物)を引く。
 * 重なった予定は1回だけ引く。今日やるの物の時間枠は、見積の合計で数えるので引かない
 */
export function freeMinutes(nowMin: number, busy: [number, number][], untilMin = TODAY_FREE_UNTIL_HOUR * 60): number {
  if (nowMin >= untilMin) return 0;
  const parts = busy
    .map(([s, e]) => [Math.max(s, nowMin), Math.min(e, untilMin)] as [number, number])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  let used = 0;
  let curS = -1;
  let curE = -1;
  for (const [s, e] of parts) {
    if (s > curE) {
      if (curE > curS) used += curE - curS;
      curS = s;
      curE = e;
    } else curE = Math.max(curE, e);
  }
  if (curE > curS) used += curE - curS;
  return untilMin - nowMin - used;
}

/** ほかの予定の時間枠(その日の物。今日やるの物・Archive・済んだ物を除く) */
export function busyBlocks(
  list: { id: string; status: string; timeBlockStart?: string | null; timeBlockEnd?: string | null }[],
  day: string,
  todayIds: Set<string>
): [number, number][] {
  const out: [number, number][] = [];
  for (const t of list) {
    if (todayIds.has(t.id) || t.status === "archived" || t.status === "done") continue;
    const s = blockStartOn(t, day);
    if (s === null) continue;
    const e = t.timeBlockEnd && t.timeBlockEnd.startsWith(day) ? minuteOf(t.timeBlockEnd) : t.timeBlockEnd ? 24 * 60 : s + TODAY_DEFAULT_MIN;
    out.push([s, Math.max(e, s)]);
  }
  return out;
}

/** 分を「3時間20分」の形に */
export function fmtMinutes(m: number): string {
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r}分`;
  return r ? `${h}時間${r}分` : `${h}時間`;
}

/** 今日やりたい事(#1478)の長さ。1行で書く一言 */
export const TODAY_NOTE_MAX = 120;

/** 今日の現況(#1531)の長さ。スマホの今日やるの行で、1行か2行に収まる */
export const TODAY_STATUS_MAX = 60;

/** 今日の現況。書いた文・書いた人(actor)・時刻 */
export interface TodayStatus {
  text: string;
  by: string;
  at: string;
}

/**
 * 今日の現況(#1531)。今日の旗が付いていて、今日(朝4時の区切りで同じ日)に書いた物だけを返す。
 * 前の日の現況は、旗を付け直しても出さない(今日やりたい事と同じく、朝4時に消える。人間が A を選んだ。質問675)
 */
export function todayStatusOf(
  t: TodayFields & { todayStatus?: string | null; todayStatusAt?: string | null; todayStatusBy?: string | null },
  day: string
): TodayStatus | null {
  if (!isTodayOn(t, day) || !t.todayStatus || !t.todayStatusAt) return null;
  if (todayKey(new Date(t.todayStatusAt)) !== day) return null;
  return { text: t.todayStatus, by: t.todayStatusBy ?? "unknown", at: t.todayStatusAt };
}

/** AI への決まりの1文(#1531)。作業指示書と get_task に添える */
export const TODAY_STATUS_RULE = `報告・コメントを書く時は、today_status に現況の1行(今どこまで進んだか。${TODAY_STATUS_MAX}字まで)も添える。人間のホームの今日やるの行に出る`;

/**
 * AI に見せる今日やるの様子(#1531)。今日の旗が無ければ null。
 * AI は、これで今日やるのタスクだと知り、報告・コメントと一緒に現況を書き直す
 */
export function todayForAi(
  t: TodayFields & { todayNote?: string | null; todayStatus?: string | null; todayStatusAt?: string | null; todayStatusBy?: string | null },
  day: string
): { note: string | null; status: TodayStatus | null; rule: string } | null {
  if (!isTodayOn(t, day)) return null;
  return { note: todayNoteOf(t, day), status: todayStatusOf(t, day), rule: TODAY_STATUS_RULE };
}

/** 今日やりたい事。旗の日だけ効く(前の日の一言は、無い物として扱う) */
export function todayNoteOf(t: TodayFields & { todayNote?: string | null }, day: string): string | null {
  return isTodayOn(t, day) && t.todayNote ? t.todayNote : null;
}

/**
 * 今日の準備(#1478)の様子。下調べ(#458)の子タスクから決める。
 * 人間は「やりたいことの下に状況も出るといいな、日中それで進捗が見える」と書いた(質問649)
 */
export type PrepState = "asked" | "working" | "asking" | "ready" | "received" | "dropped";
export function prepState(c: { status: string; reportedAt?: string | null; claimedBy?: string | null }): PrepState {
  if (c.status === "archived") return "dropped";
  if (c.status === "done") return "received";
  if (c.reportedAt) return "ready";
  if (c.status === "waiting") return "asking";
  if (c.status === "doing" || c.claimedBy?.startsWith("ai:")) return "working";
  return "asked";
}
export const PREP_STATE_LABEL: Record<PrepState, string> = {
  asked: "頼んだ",
  working: "AIが準備中",
  asking: "AIが質問しています(あなたの番)",
  ready: "準備できた",
  received: "受け取った",
  dropped: "取り下げた",
};

/**
 * 分野(テーマ)ごとの今日やるの数(#1483)。済んだ物も数え、済みの数を添える。分野の決まらない物は数えない。
 * 目標の欄が「今日 2件」「今日やるに無し」を出すのに使う。自動で立てた毎日の物(#1783)は数えない
 * (読む物だけの日に、目標に手を付けたように見えるため)
 */
export function themeCounts(list: { todayTheme?: string | null; status: string; talk?: unknown; todayBy?: string | null }[]): Record<string, { total: number; done: number }> {
  const out: Record<string, { total: number; done: number }> = {};
  for (const t of list) {
    if (!t.todayTheme || isAutoMark(t)) continue;
    const c = (out[t.todayTheme] ??= { total: 0, done: 0 });
    c.total++;
    if (settled(t)) c.done++;
  }
  return out;
}
