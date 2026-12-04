import { planLabel } from "./planLabel";

/**
 * テーマの枠(#640)。テーマごとに「毎週の、何曜の、何時から何時」の枠を決め、その時間に、そのテーマのタスクをやる順で出す。
 * タスクを1件ずつカレンダーに置く手間を無くすための物(利用者:「テーマで枠だけ決めて、その時間に優先度順に処理したい」)。
 * - タスクに「テーマ」の欄は足さない。計画名・タグ・プロジェクトから、ルールで決める。切り方を変えても、タスクを直さずに済む
 * - 枠は目安。時刻がずれた日は、枠を直さず、手で始める
 * ここには、台帳を読まない決まりだけを置く(画面とテストの両方から使う)
 */

export interface FrameCategory {
  id: string;
  name: string;
}
/** タスクの値(計画名・タグ・プロジェクト)を、テーマに割り当てる */
export interface FrameRule {
  kind: RuleKind;
  value: string;
  categoryId: string;
}
/** 週の枠。days は 0=日〜6=土、start と end は "HH:MM"(同じ日の中。日をまたがない) */
export interface FrameSlot {
  id: string;
  categoryId: string;
  days: number[];
  start: string;
  end: string;
}
/**
 * 人間がテーマのページで手で直したテーマ(#752)。ルールより先に効く。
 * 設定とは別に台帳に持ち(lib/themeFixes.ts)、読む時に設定へ添える。設定の画面の保存では消えない
 */
export interface ThemeFixMap {
  /** タスクの ID → テーマ。親に付けた物は、子(親子の計画の段)にも効く */
  tasks: Record<string, string>;
  /** 計画名(題名の頭の【名前】)→ テーマ */
  labels: Record<string, string>;
}
export interface FrameSettings {
  /** 並び順が、同じ種類のルールが重なった時の強さ(上が先) */
  categories: FrameCategory[];
  /** どのルールにも当たらないタスクが入るテーマ(「その他」)。null なら、どこにも入らない */
  restId: string | null;
  rules: FrameRule[];
  slots: FrameSlot[];
  /** 手で直したテーマ(#752)。読む時だけ添える(保存する設定には入れない) */
  fixes?: ThemeFixMap;
}

/** ルールの種類。細かい物から見る(計画名 → タグ → プロジェクト) */
export const RULE_KINDS = ["plan", "tag", "project"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const RULE_KIND_LABELS: Record<RuleKind, string> = { plan: "計画名", tag: "タグ", project: "プロジェクト" };

export const MAX_CATEGORIES = 12;
export const MAX_RULES = 300;
export const MAX_SLOTS = 60;
export const MAX_NAME = 20;

/** 最初の形(利用者が決めた4つ)。枠の時間は、利用者が決める */
export const DEFAULT_FRAME_SETTINGS: FrameSettings = {
  categories: [
    { id: "trade", name: "トレード" },
    { id: "robot", name: "ロボット" },
    { id: "home", name: "家のこと" },
    { id: "other", name: "その他" },
  ],
  restId: "other",
  rules: [
    { kind: "plan", value: "トレード", categoryId: "trade" },
    { kind: "plan", value: "ロボット", categoryId: "robot" },
  ],
  slots: [],
};

export interface CategorizedTask {
  /** 手で直したテーマ(#752)を引くのに使う。無ければ、ルールだけで決める */
  id?: string;
  parentId?: string | null;
  title: string;
  tags: string[];
  project: string | null;
}

/** タスクの値を、ルールの種類ごとに取り出す */
export function ruleValues(t: CategorizedTask, kind: RuleKind): string[] {
  if (kind === "plan") {
    const label = planLabel(t.title);
    return label ? [label] : [];
  }
  if (kind === "tag") return t.tags;
  return t.project ? [t.project] : [];
}

/**
 * タスクのテーマ。計画名 → タグ → プロジェクトの順にルールを見て、最初に当たったテーマにする。
 * 細かい物を先に見るのは、広いルール(プロジェクト)の中から、一部の計画だけを別のテーマへ出せるようにするため。
 * 同じ種類のルールが2つ当たった時(タグが2つ、など)は、並びが上のテーマにする。
 * どれにも当たらなければ「その他」(restId)。無ければ null。
 * 人間が手で直したテーマ(#752)は、ルールより先に効く。順は、そのタスク → 親(親子の計画の段) → 計画名。
 * 消したテーマを指す直しは、無い物として扱う
 */
export function categoryOf(t: CategorizedTask, s: FrameSettings): string | null {
  const order = new Map(s.categories.map((c, i) => [c.id, i]));
  const fixed = (c: string | undefined) => (c && order.has(c) ? c : null);
  const byTask = (t.id ? fixed(s.fixes?.tasks[t.id]) : null) ?? (t.parentId ? fixed(s.fixes?.tasks[t.parentId]) : null);
  if (byTask) return byTask;
  const label = planLabel(t.title);
  const byLabel = label ? fixed(s.fixes?.labels[label]) : null;
  if (byLabel) return byLabel;
  for (const kind of RULE_KINDS) {
    const values = new Set(ruleValues(t, kind));
    const hit = s.rules
      .filter((r) => r.kind === kind && values.has(r.value) && order.has(r.categoryId))
      .sort((a, b) => order.get(a.categoryId)! - order.get(b.categoryId)!)[0];
    if (hit) return hit.categoryId;
  }
  return s.restId !== null && order.has(s.restId) ? s.restId : null;
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** "HH:MM" を、0時からの分にする。形が違えば null */
export function minutesOf(time: string): number | null {
  const m = TIME_RE.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export class FrameSettingsError extends Error {}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * 画面から届いた設定を確かめて、形を整える。おかしい所は、どこが違うかを日本語で返す。
 * - テーマ: 1件以上・12件まで。名前は20字までで、重ならない
 * - ルール: 無いテーマを指す物と、値の空の物は捨てる。同じ値を2つのテーマに割り当てた時は、先に書いた方を残す
 * - 枠: 曜日が1つ以上で、始まりが終わりより前(同じ日の中)
 */
export function validateFrameSettings(input: unknown): FrameSettings {
  const src = (input ?? {}) as Record<string, unknown>;
  const rawCats = Array.isArray(src.categories) ? src.categories : [];
  if (rawCats.length === 0) throw new FrameSettingsError("テーマを1つ以上入れてください");
  if (rawCats.length > MAX_CATEGORIES) throw new FrameSettingsError(`テーマは ${MAX_CATEGORIES} 件までです`);
  const categories: FrameCategory[] = [];
  for (const c of rawCats as Record<string, unknown>[]) {
    const id = str(c?.id, 32);
    const name = str(c?.name, MAX_NAME);
    if (!ID_RE.test(id)) throw new FrameSettingsError("テーマの ID が正しくありません");
    if (!name) throw new FrameSettingsError("名前の無いテーマがあります");
    if (categories.some((x) => x.id === id)) throw new FrameSettingsError("テーマの ID が重なっています");
    if (categories.some((x) => x.name === name)) throw new FrameSettingsError(`テーマ「${name}」が2つあります`);
    categories.push({ id, name });
  }
  const ids = new Set(categories.map((c) => c.id));
  const restId = typeof src.restId === "string" && ids.has(src.restId) ? src.restId : null;

  const rules: FrameRule[] = [];
  const seen = new Set<string>();
  for (const r of (Array.isArray(src.rules) ? src.rules : []) as Record<string, unknown>[]) {
    const kind = r?.kind as RuleKind;
    const value = str(r?.value, 100);
    const categoryId = str(r?.categoryId, 32);
    if (!RULE_KINDS.includes(kind) || !value || !ids.has(categoryId)) continue;
    const key = `${kind}\u0000${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push({ kind, value, categoryId });
  }
  if (rules.length > MAX_RULES) throw new FrameSettingsError(`ルールは ${MAX_RULES} 件までです`);

  const slots: FrameSlot[] = [];
  const rawSlots = (Array.isArray(src.slots) ? src.slots : []) as Record<string, unknown>[];
  if (rawSlots.length > MAX_SLOTS) throw new FrameSettingsError(`枠は ${MAX_SLOTS} 件までです`);
  for (const [i, sl] of rawSlots.entries()) {
    const categoryId = str(sl?.categoryId, 32);
    if (!ids.has(categoryId)) continue;
    const name = categories.find((c) => c.id === categoryId)!.name;
    const days = [...new Set((Array.isArray(sl?.days) ? sl.days : []).filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
    if (days.length === 0) throw new FrameSettingsError(`「${name}」の枠に、曜日が入っていません`);
    const start = str(sl?.start, 5);
    const end = str(sl?.end, 5);
    const from = minutesOf(start);
    const to = minutesOf(end);
    if (from === null || to === null) throw new FrameSettingsError(`「${name}」の枠の時刻が正しくありません`);
    if (from >= to) throw new FrameSettingsError(`「${name}」の枠は、始まりを終わりより前にしてください(日をまたぐ枠は、2つに分けます)`);
    const id = ID_RE.test(str(sl?.id, 32)) ? str(sl?.id, 32) : `s${i + 1}`;
    slots.push({ id: slots.some((x) => x.id === id) ? `${id}-${i + 1}` : id, categoryId, days, start, end });
  }
  return { categories, restId, rules, slots };
}

export interface SlotAt {
  slot: FrameSlot;
  /** 0時からの分 */
  startMin: number;
  endMin: number;
}

/**
 * その曜日・その時刻に掛かっている枠。重なっている時は、後から始まった枠にする(広い枠の中に、狭い枠を置けるように)。
 * minutes は、0時からの分。終わりの時刻ちょうどは、枠の外
 */
export function slotAt(s: FrameSettings, day: number, minutes: number): SlotAt | null {
  const known = new Set(s.categories.map((c) => c.id));
  let best: SlotAt | null = null;
  for (const slot of s.slots) {
    if (!known.has(slot.categoryId) || !slot.days.includes(day)) continue;
    const startMin = minutesOf(slot.start);
    const endMin = minutesOf(slot.end);
    if (startMin === null || endMin === null || minutes < startMin || minutes >= endMin) continue;
    if (!best || startMin > best.startMin) best = { slot, startMin, endMin };
  }
  return best;
}

export interface NextSlot extends SlotAt {
  /** 0 = 今日、1 = 明日 … */
  daysAhead: number;
  /** 始まりまでの分 */
  inMin: number;
}

/** 今より後に始まる、いちばん近い枠(7日先の同じ時刻まで)。無ければ null */
export function nextSlot(s: FrameSettings, day: number, minutes: number): NextSlot | null {
  const known = new Set(s.categories.map((c) => c.id));
  let best: NextSlot | null = null;
  for (const slot of s.slots) {
    if (!known.has(slot.categoryId)) continue;
    const startMin = minutesOf(slot.start);
    const endMin = minutesOf(slot.end);
    if (startMin === null || endMin === null) continue;
    for (const d of slot.days) {
      let daysAhead = (d - day + 7) % 7;
      // 今日の、もう始まった(終わった)枠は、来週の同じ曜日に回す
      if (daysAhead === 0 && startMin <= minutes) daysAhead = 7;
      const inMin = daysAhead * 1440 + startMin - minutes;
      if (!best || inMin < best.inMin) best = { slot, startMin, endMin, daysAhead, inMin };
    }
  }
  return best;
}

/** タイムラインに出す、1日ぶんの枠の帯(#640 の段2) */
export interface DayBand {
  slotId: string;
  categoryId: string;
  /** テーマの名前 */
  name: string;
  /** テーマの並び順(色を決める) */
  order: number;
  /** 0時からの分 */
  startMin: number;
  endMin: number;
}

/**
 * その曜日に掛かる枠を、帯として返す(#640 の段2)。タイムラインの日と週で、予定の後ろに敷く。
 * 始まりの早い順(同じなら、短い枠を後にして上に重ねる)。消したテーマの枠は出さない
 */
export function bandsOn(s: FrameSettings, day: number): DayBand[] {
  const bands: DayBand[] = [];
  for (const slot of s.slots) {
    const order = s.categories.findIndex((c) => c.id === slot.categoryId);
    if (order < 0 || !slot.days.includes(day)) continue;
    const startMin = minutesOf(slot.start);
    const endMin = minutesOf(slot.end);
    if (startMin === null || endMin === null || endMin <= startMin) continue;
    bands.push({ slotId: slot.id, categoryId: slot.categoryId, name: s.categories[order].name, order, startMin, endMin });
  }
  return bands.sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
}

/**
 * タイムラインで、帯の名前を伸ばしてよい長さ(分。#1095)。名前は帯の右の細い列に縦書きで出すので、30分の帯には2字ほどしか入らない。
 * 名前の列には予定が来ないので、次の帯の始まり(無ければ日の終わり)まで伸ばす。帯が重なる時は、次の帯の名前とぶつからないよう、次の帯の始まりで切る
 */
export function bandNameRoom(bands: Pick<DayBand, "startMin">[], i: number): number {
  const start = bands[i].startMin;
  const next = bands.find((x) => x.startMin > start);
  return (next?.startMin ?? 24 * 60) - start;
}

/** 「1時間20分」「45分」「2日」のように、長さを短く言う */
export function spanLabel(min: number): string {
  if (min >= 2880) return `${Math.floor(min / 1440)}日`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h === 0 ? `${m}分` : m === 0 ? `${h}時間` : `${h}時間${m}分`;
}

export const DAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];

/** 枠の曜日と時刻を「火・木 21:00〜23:00」のように言う */
export function slotLabel(slot: Pick<FrameSlot, "days" | "start" | "end">): string {
  return `${slot.days.map((d) => DAY_LABELS[d]).join("・")} ${slot.start}〜${slot.end}`;
}
