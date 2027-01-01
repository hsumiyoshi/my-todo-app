/**
 * 今夜の順番(#1759)の決まり。画面とサーバーの両方が使う(データベースに触らない)。
 *
 * 人間は、夜に目に付いた物から片付けてしまい、23:45 までにやりたかった物が残ると書いた。
 * 秘書が毎晩、順番と訳を付けて並べる。人間は選ばず、上からやる。違う時だけ入れ替える。
 * - 23:45 までの残り時間に入る分だけを出す。入らない物は件数だけ
 * - 考えないと進まない物は、担当の AI が先に「選ぶだけ」の形へ下ごしらえする。済むまで順番に入れない
 * - 順番が残っている間は、AI の画面の上にも1行で出す。一覧は隠さない(#1904)
 */
import { freeMinutes } from "../todayMarkRules";

/** 夜の始まりと終わり(サーバーの時刻。本番は日本時間)。終わりは、人間が決めた夜の区切り */
export const EVENING_FROM_MIN = 20 * 60;
export const EVENING_UNTIL_MIN = 23 * 60 + 45;
/** 秘書が順番を作り始める時刻。20時までに、AI の下ごしらえが届く間を空ける */
export const EVENING_MAKE_HOUR = 17;

/** 秘書の回に渡す候補の数 */
export const EVENING_CANDIDATES = 40;
/** 1日に、AI へ新しく頼む下ごしらえの数(人間が「考えが要る」を押した分は数えない) */
export const EVENING_PREPS_PER_DAY = 3;
/** 下ごしらえの答えを待つ日数。過ぎたら、もう一度頼める */
export const PREP_WAIT_DAYS = 7;

/** 文の長さの上限(字)。スマホで1〜2行に収まる長さ */
export const EVENING_WHY_MAX = 60;
export const EVENING_FIRST_MAX = 60;
export const EVENING_MEMO_MAX = 200;
export const EVENING_TELL_MAX = 4000;
export const PREP_QUESTION_MAX = 120;
export const PREP_ASK_MAX = 60;
export const PREP_OPTION_MAX = 40;
export const PREP_NOTE_MAX = 60;
export const PREP_REASON_MAX = 80;

/** 分数の下限・上限と、分からない時の長さ */
export const EVENING_MIN_MINUTES = 5;
export const EVENING_MAX_MINUTES = 180;
export const EVENING_DEFAULT_MIN = 30;
export const EVENING_REPLY_MIN = 5;
/** 期限が明日までで、この分数までの物は、時間を先に取る */
export const EVENING_KEEP_MAX = 30;

/**
 * 秘書の見分け。
 * hands = 手を動かせば進む / think = 考えないと進まない(AI の下ごしらえが要る) /
 * pick = AI の質問か報告に答えれば進む物で、今夜やる / reply = AI への返事で、順番の後でよい /
 * day = 昼や外でやる物
 */
export const EVENING_KINDS = ["hands", "think", "pick", "reply", "day"] as const;
export type EveningKind = (typeof EVENING_KINDS)[number];
export const isEveningKind = (v: unknown): v is EveningKind => (EVENING_KINDS as readonly unknown[]).includes(v);

/** 今夜のどこにいるか。before = 20時より前 / on = 20:00〜23:45 / after = 23:45 から日が替わるまで */
export type EveningPhase = "before" | "on" | "after";
const minuteOf = (d: Date) => d.getHours() * 60 + d.getMinutes();
export function eveningPhase(now: Date): EveningPhase {
  const m = minuteOf(now);
  return m < EVENING_FROM_MIN ? "before" : m < EVENING_UNTIL_MIN ? "on" : "after";
}
/** その日の、0時からの分の時刻 */
export function atMinute(now: Date, min: number): number {
  const d = new Date(now);
  d.setHours(Math.floor(min / 60), min % 60, 0, 0);
  return d.getTime();
}

/** 「どこで止まりましたか」の選択肢 */
export const STUCK_REASONS = ["何を決めればよいか、分からない", "やり方が、分からない", "材料が、足りない"] as const;

/** 下ごしらえの答え。選ぶだけの形(ask と options)か、手を動かす一歩(first) */
export interface PrepDecision {
  ask: string;
  options: { text: string; note: string }[];
  /** 勧める選択肢の位置。無ければ null */
  recommended: number | null;
  reason: string | null;
}
export interface PrepAnswer {
  decision: PrepDecision | null;
  first: string | null;
}

/** 順番の1件(画面の形) */
export interface EveningItemView {
  id: number;
  taskId: string;
  seq: number | null;
  title: string;
  /** 計画の名前か、何のためのタスクか */
  sub: string | null;
  /** hands = 手を動かす / pick = AI の質問か報告に答える / choose = 下ごしらえの済んだ物を選ぶ */
  form: "hands" | "pick" | "choose";
  minutes: number;
  why: string | null;
  /** 期限の近い短い物(時間を先に取る) */
  keep: boolean;
  first: string | null;
  steps: string[];
  waits: "question" | "report" | null;
  /** AI が続きをする物。済んだら、AI に渡す事を書ける */
  aiName: string | null;
  decision: PrepDecision | null;
  /** 下ごしらえで分かった事 */
  prepNote: string | null;
  running: boolean;
  /** 始めた時刻(やっている物だけ) */
  since: string | null;
}

export interface EveningRef {
  taskId: string;
  seq: number | null;
  title: string;
}

/** 夜に届く、毎日の物(lib/evening/nightly.ts)。順番の最後に置く */
export interface EveningLast {
  name: string;
  /** 今夜の分。まだ届いていなければ null */
  task: EveningRef | null;
  /** 前の回が届いた時刻 */
  before: { yesterday: boolean; time: string };
  /** 選ぶ物が付いている(AI の質問が開いている) */
  ask: boolean;
  read: boolean;
}

/** GET /api/evening の返事 */
export interface EveningView {
  day: string;
  phase: Exclude<EveningPhase, "before">;
  untilMs: number;
  /** 今夜のほかの予定の時間枠([始まり, 終わり]。0時からの分) */
  busy: [number, number][];
  /** 秘書の見立てを作れなかった時の、訳の1行 */
  note: string | null;
  /** 「今夜は休む」を押した夜 */
  rest: boolean;
  /** まだの物(やる順) */
  items: EveningItemView[];
  /** 「今夜はやらない」にした物 */
  later: (EveningRef & { id: number })[];
  /** 済んだ物 */
  done: (EveningRef & { id: number; minutes: number; text: string; canUndo: boolean })[];
  /** AI が下ごしらえ中の物 */
  prepping: (EveningRef & { id: number; ask: string; aiName: string | null; canUndo: boolean })[];
  /** 順番の物が済むと始められる物 */
  next: (EveningRef & { after: string })[];
  /** 昼や外でやる物 */
  daytime: EveningRef[];
  /** AI への返事(短い順) */
  replies: (EveningRef & { minutes: number; urgent: boolean })[];
  /** 夜の締めに読む物。順番の最後に置く */
  last: EveningLast[];
  /** この7日の、1件でも済ませた夜(古い順。今日が最後) */
  nights: { day: string; done: boolean }[];
}

/** 23:45 までの、使える分(ほかの予定の時間枠を引く) */
export function eveningLeft(view: Pick<EveningView, "untilMs" | "busy">, nowMs: number): number {
  if (nowMs >= view.untilMs) return 0;
  return freeMinutes(minuteOf(new Date(nowMs)), view.busy, minuteOf(new Date(view.untilMs)));
}

export interface EveningPack<T> {
  /** 残り時間に入る物(やる順) */
  fit: T[];
  /** 入らない物 */
  over: T[];
  /** 空く分 */
  free: number;
}

/**
 * 残り時間に入る物を選ぶ。やっている物を必ず残し、期限の近い短い物の時間を先に取り、残りを順番のとおりに詰める。
 * 長い物が入らない時は飛ばして、次の短い物を入れる。並びは変えない
 */
export function packEvening<T extends { minutes: number; keep: boolean; running: boolean }>(items: T[], left: number): EveningPack<T> {
  const ok = new Set<T>();
  let rest = left;
  const take = (it: T, always = false) => {
    if (ok.has(it) || (!always && it.minutes > rest)) return;
    ok.add(it);
    rest -= it.minutes;
  };
  if (left > 0) {
    for (const it of items) if (it.running) take(it, true);
    for (const it of items) if (it.keep) take(it);
    for (const it of items) take(it);
  }
  return { fit: items.filter((it) => ok.has(it)), over: items.filter((it) => !ok.has(it)), free: Math.max(0, rest) };
}

/** やっている物の、残りの分。始めてから過ぎた分を引く(5分は残す) */
export function stillMinutes(it: Pick<EveningItemView, "minutes" | "running" | "since">, nowMs: number): number {
  if (!it.running || !it.since) return it.minutes;
  return Math.max(EVENING_MIN_MINUTES, it.minutes - Math.max(0, Math.floor((nowMs - Date.parse(it.since)) / 60_000)));
}

/** 今の時刻で、残り時間に入る物を選ぶ */
export function eveningPlan(view: Pick<EveningView, "items" | "untilMs" | "busy">, nowMs: number): EveningPack<EveningItemView> & { left: number } {
  const left = eveningLeft(view, nowMs);
  return { ...packEvening(view.items.map((it) => ({ ...it, minutes: stillMinutes(it, nowMs) })), left), left };
}

/** 残り時間で返せる、AI への返事(短い物から) */
export function repliesThatFit<T extends { minutes: number }>(replies: T[], left: number): T[] {
  let rest = left;
  return [...replies]
    .sort((a, b) => a.minutes - b.minutes)
    .filter((r) => {
      if (r.minutes > rest) return false;
      rest -= r.minutes;
      return true;
    });
}

/** 今夜の順番が残っているか。夜の間で、順番に、残り時間に入る物が残っている時だけ。AI の画面の上の1行に使う */
export function eveningRemains(view: EveningView | null, nowMs: number): boolean {
  return !!view && view.phase === "on" && !view.rest && eveningPlan(view, nowMs).fit.length > 0;
}

/** 分を、5分刻みで範囲に収める */
export function cleanMinutes(v: unknown, fallback: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return Math.min(EVENING_MAX_MINUTES, Math.max(EVENING_MIN_MINUTES, Math.round(n / 5) * 5));
}
