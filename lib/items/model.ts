/**
 * もの・こと・人(#893)の形と、送られた欄の確かめ方。画面でも使うので、台帳を読まないこのファイルに置く(読み書きは store.ts)。
 *
 * 1件の「項目」は、暮らしの中で気にかけ続ける物(人・生き物・習慣・学び・物・決め事など)である。
 * 項目にタスクを結び付けると、最後に関わった日と次の日付が、タスクから自動で動く。
 * 人間が決めた事(#893 の回答・2026-11-27): どの AI からも読める。入力の欄では止めない(健康の数値・金額・番号も書ける)。
 * 題名とタグの決まりで拾う形はやめ、はっきり結び付ける
 */

/** 分類。画面はこの順に並べる。ほかの名前も受ける(後ろに並ぶ) */
export const CATEGORIES = ["自分", "家族", "人づきあい", "仕事", "お金", "住まいと物", "趣味"] as const;
/** 型。ほかの名前も受ける */
export const KINDS = ["人", "生き物", "習慣と手入れ", "学び", "お金と契約", "物", "計画と決め事", "外で回る物"] as const;
/** 見ている・寝かせている・外した。寝かせている間と外した物は「間が空いている物」に出さない */
export const STATES = { active: "見ている", resting: "寝かせている", dropped: "外した" } as const;
export type ItemState = keyof typeof STATES;

/**
 * 関わり方(#1092): 人間がその項目と、どう関わるか。カードに印で出し、「これなんだっけ」と迷った時に見分ける。
 * 人間が「定期的に確かめる物か、日々関わるから意識して確かめる物かを見分けたい」と頼んだ。
 * 決めていない項目は、間と日付から読む(relationOf)
 */
export const RELATIONS = {
  daily: "毎日関わる",
  interval: "間をあけて確かめる",
  dates: "日付が来たら",
  asNeeded: "必要な時だけ",
} as const;
export type ItemRelation = keyof typeof RELATIONS;
/** 関わり方を選ぶ欄に、名前と並べて出す短い言い直し */
export const RELATION_HINTS: Record<ItemRelation, string> = {
  daily: "日々関わる。慣れて見落とさないよう、意識して見る",
  interval: "決めた間で確かめる(間の欄で決める)",
  dates: "誕生日・更新日など、決まった日に動く",
  asNeeded: "何かあった時だけ見る",
};

/** 「日付が近い物」に出す日数(今日を含めて、この日数の内) */
export const SOON_DAYS = 14;

/** 間の選び方(日数)。画面の選ぶ欄に出す。ほかの日数も受ける */
export const INTERVALS: readonly { days: number; label: string }[] = [
  { days: 7, label: "1週ごと" },
  { days: 14, label: "2週ごと" },
  { days: 30, label: "1か月ごと" },
  { days: 60, label: "2か月ごと" },
  { days: 90, label: "3か月ごと" },
  { days: 182, label: "半年ごと" },
  { days: 365, label: "1年ごと" },
];
export const intervalLabel = (days: number | null): string => (days ? (INTERVALS.find((i) => i.days === days)?.label ?? `${days}日ごと`) : "");

/** 文の長さと数の上限 */
export const LIMITS = {
  name: 60,
  category: 20,
  kind: 20,
  what: 300,
  want: 300,
  measure: 200,
  now: 500,
  nextMove: 200,
  label: 30,
  value: 300,
  step: 120,
  ref: 2000,
  note: 200,
  refs: 10,
  dates: 10,
  fields: 20,
  plan: 5,
  intervalDays: 3650,
} as const;

/** 記念日・決まった日など。date は YYYY-MM-DD(その日) か MM-DD(毎年) */
export interface ItemDate {
  label: string;
  date: string;
}
/** 型ごとの行(決まった世話と前回の日・お礼とお返しの残り・決める人 など) */
export interface ItemField {
  label: string;
  value: string;
}
/** 計画の段取り(目安までの2〜3個)。タスクにすると taskId が入る */
export interface PlanStep {
  text: string;
  taskId: string | null;
}

export interface LifeItem {
  id: number;
  name: string;
  category: string | null;
  kind: string | null;
  /** どういう物 */
  what: string | null;
  /** どうなりたいか */
  want: string | null;
  /** 目安(届いたかを確かめられる印) */
  measure: string | null;
  /** 今 */
  now: string | null;
  /** 間(どのくらいの間で関わりたいか。日数) */
  intervalDays: number | null;
  /** 関わり方(#1092)。決めていない時は null(カードには間と日付から読んで出す) */
  relation: ItemRelation | null;
  /** 次の一手 */
  nextMove: string | null;
  /** 資料(URL・パス) */
  refs: string[];
  dates: ItemDate[];
  fields: ItemField[];
  plan: PlanStep[];
  state: ItemState;
  /** 寝かせる期限。この日まで「間が空いている物」に出さない */
  restUntil: string | null;
  /** 「今回は何もしない」と選んだ日付。その日は「日付が近い物」に出さない */
  skipDate: string | null;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

/** 次の日付と、その元(項目の日付なら label、タスクなら taskId と題名) */
export interface NextDate {
  date: string;
  label: string;
  taskId: string | null;
}

/** 一覧で使う形。最後に関わった日・次の日付・間が空いているかを、結び付いたタスクとやった記録から数える */
export interface ItemView extends LifeItem {
  lastTouched: string | null;
  next: NextDate | null;
  /** 間を何日越えたか(越えていなければ null) */
  overdueDays: number | null;
  /** 次の日付が SOON_DAYS の内(過ぎた物も含む) */
  soon: boolean;
  /** 結び付いた、開いているタスクの数 */
  openTasks: number;
}

export class ItemInputError extends Error {}

export interface ItemInput {
  name?: string;
  category?: string | null;
  kind?: string | null;
  what?: string | null;
  want?: string | null;
  measure?: string | null;
  now?: string | null;
  intervalDays?: number | null;
  relation?: ItemRelation | null;
  nextMove?: string | null;
  refs?: string[];
  dates?: ItemDate[];
  fields?: ItemField[];
  plan?: PlanStep[];
  state?: ItemState;
  restUntil?: string | null;
}

const NAMES = {
  name: "名前",
  category: "分類",
  kind: "型",
  what: "どういう物",
  want: "どうなりたいか",
  measure: "目安",
  now: "今",
  nextMove: "次の一手",
} as const;
type TextKey = keyof typeof NAMES;

function text(key: TextKey, v: unknown): string | null {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return null;
  if (typeof v !== "string") throw new ItemInputError(`${NAMES[key]}は文字で送ってください`);
  // 分類と型は見出しに使うので1行にする
  const t = key === "category" || key === "kind" ? v.trim().replace(/\s+/g, " ") : v.trim();
  if (t.length > LIMITS[key]) throw new ItemInputError(`${NAMES[key]}は${LIMITS[key]}字までです`);
  return t;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ANNUAL_RE = /^(\d{2})-(\d{2})$/;

/** その日(YYYY-MM-DD)か。無い日(2月30日など)は断る */
export function isDay(v: string): boolean {
  if (!DAY_RE.test(v)) return false;
  const t = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === v;
}

/** 毎年の日(MM-DD)か。2月29日も受ける(その年に無ければ2月28日として数える) */
export function isAnnual(v: string): boolean {
  const m = ANNUAL_RE.exec(v);
  return !!m && isDay(`2028-${m[1]}-${m[2]}`);
}

export function cleanDay(v: unknown, name: string): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !isDay(v.trim())) throw new ItemInputError(`${name}は YYYY-MM-DD で書いてください(例: 2026-11-27)`);
  return v.trim();
}

const list = <T>(v: unknown, name: string, max: number, each: (x: unknown, i: number) => T): T[] => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new ItemInputError(`${name}は並び(配列)で送ってください`);
  if (v.length > max) throw new ItemInputError(`${name}は${max}個までです`);
  return v.map(each);
};

const pair = (x: unknown, name: string): Record<string, unknown> => {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new ItemInputError(`${name}の1つが読めません`);
  return x as Record<string, unknown>;
};

const shortText = (v: unknown, name: string, max: number, required: boolean): string => {
  if (typeof v !== "string" || v.trim() === "") {
    if (required) throw new ItemInputError(`${name}を書いてください`);
    return "";
  }
  const t = v.trim();
  if (t.length > max) throw new ItemInputError(`${name}は${max}字までです`);
  return t;
};

function cleanDates(v: unknown): ItemDate[] {
  return list(v, "日付", LIMITS.dates, (x) => {
    const r = pair(x, "日付");
    const label = shortText(r.label, "日付の名前(例: 誕生日)", LIMITS.label, true);
    const d = typeof r.date === "string" ? r.date.trim() : "";
    if (!isDay(d) && !isAnnual(d)) throw new ItemInputError(`「${label}」の日付は YYYY-MM-DD(その日)か MM-DD(毎年)で書いてください`);
    return { label, date: d };
  });
}

function cleanFields(v: unknown): ItemField[] {
  return list(v, "型ごとの行", LIMITS.fields, (x) => {
    const r = pair(x, "型ごとの行");
    return { label: shortText(r.label, "行の名前", LIMITS.label, true), value: shortText(r.value, "行の中身", LIMITS.value, false) };
  });
}

function cleanPlan(v: unknown): PlanStep[] {
  return list(v, "段取り", LIMITS.plan, (x) => {
    const r = typeof x === "string" ? { text: x } : pair(x, "段取り");
    const taskId = typeof r.taskId === "string" && r.taskId ? r.taskId : null;
    return { text: shortText(r.text, "段取り", LIMITS.step, true), taskId };
  });
}

function cleanRefs(v: unknown): string[] {
  return list(v, "資料", LIMITS.refs, (x) => shortText(x, "資料", LIMITS.ref, true));
}

/** 間(日数)。空で外す */
export function cleanInterval(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > LIMITS.intervalDays) throw new ItemInputError(`間は1〜${LIMITS.intervalDays}の日数で書いてください(例: 14)`);
  return n;
}

/** 関わり方。空で外す(外すと、間と日付から読む) */
export function cleanRelation(v: unknown): ItemRelation | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !Object.hasOwn(RELATIONS, v))
    throw new ItemInputError(`関わり方は ${Object.entries(RELATIONS).map(([k, l]) => `${k}(${l})`).join("・")} のどれかです`);
  return v as ItemRelation;
}

/**
 * カードに出す関わり方(#1092)。人間かAIが決めた物を先に出す。
 * 決めていない時は、間があれば「間をあけて確かめる」、日付があれば「日付が来たら」と読む(auto)。どちらも無ければ出さない。
 * 間をあけて確かめる物は、間を言葉に入れる(例: 1か月ごとに確かめる)
 */
export function relationOf(it: Pick<LifeItem, "relation" | "intervalDays" | "dates">): { key: ItemRelation; label: string; auto: boolean } | null {
  const key: ItemRelation | null = it.relation ?? (it.intervalDays ? "interval" : it.dates.length > 0 ? "dates" : null);
  if (!key) return null;
  const label = key === "interval" && it.intervalDays ? `${intervalLabel(it.intervalDays)}に確かめる` : RELATIONS[key];
  return { key, label, auto: !it.relation };
}

/** 渡された欄だけを確かめる。足す時は名前が要る */
export function cleanItemInput(raw: unknown, adding: boolean): ItemInput {
  if (!raw || typeof raw !== "object") throw new ItemInputError("中身が読めません");
  const r = raw as Record<string, unknown>;
  const out: ItemInput = {};
  if (adding || r.name !== undefined) {
    const n = text("name", r.name);
    if (!n) throw new ItemInputError("名前を書いてください");
    out.name = n;
  }
  for (const k of ["category", "kind", "what", "want", "measure", "now", "nextMove"] as const) if (r[k] !== undefined) out[k] = text(k, r[k]);
  if (r.intervalDays !== undefined) out.intervalDays = cleanInterval(r.intervalDays);
  if (r.relation !== undefined) out.relation = cleanRelation(r.relation);
  if (r.refs !== undefined) out.refs = cleanRefs(r.refs);
  if (r.dates !== undefined) out.dates = cleanDates(r.dates);
  if (r.fields !== undefined) out.fields = cleanFields(r.fields);
  if (r.plan !== undefined) out.plan = cleanPlan(r.plan);
  if (r.state !== undefined) {
    if (typeof r.state !== "string" || !Object.hasOwn(STATES, r.state)) throw new ItemInputError(`状態は ${Object.entries(STATES).map(([k, l]) => `${k}(${l})`).join("・")} のどれかです`);
    out.state = r.state as ItemState;
  }
  if (r.restUntil !== undefined) out.restUntil = cleanDay(r.restUntil, "寝かせる期限");
  return out;
}

const addDays = (day: string, n: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
export { addDays as addDay };

/** 毎年の日(MM-DD)の、今日以降の次の回。2月29日は、無い年は2月28日 */
export function nextAnnual(mmdd: string, today: string): string {
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1]) {
    let d = `${y}-${mmdd}`;
    if (!isDay(d)) d = `${y}-02-28`;
    if (d >= today) return d;
  }
  return `${year + 1}-${mmdd}`;
}

/** 結び付いたタスクの、数えるのに使う所 */
export interface LinkedTask {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  dueDate: string | null;
  scheduledDate: string | null;
  /** 作った日・終えた日(その土地の日付) */
  createdOn: string;
  completedOn: string | null;
}
const CLOSED = ["done", "archived"];
export const isOpenTask = (t: Pick<LinkedTask, "status">) => !CLOSED.includes(t.status);

/**
 * 最後に関わった日・次の日付・間が空いているかを数える。
 * - 最後に関わった日: 結び付いたタスクの、作った日と終えた日の新しい方。タスクにしないでやった日(marks)も入れる
 * - 次の日付: 開いているタスクの締切(無ければ予定日)と、項目の日付(その日・毎年)のうち、一番早い日。
 *   項目の日付は、今日より前の物と「今回は何もしない」と選んだ日を除く。タスクの日付は過ぎていても出す(遅れている)
 * - 間が空いている: 見ている項目で、最後に関わった日(無ければ作った日)から、間より日が経った。寝かせる期限の日までは出さない
 */
export function viewOf(item: LifeItem, tasks: LinkedTask[], marks: string[], today: string): ItemView {
  const touched = [...tasks.flatMap((t) => [t.createdOn, t.completedOn ?? ""]), ...marks].filter((d) => d && d <= today);
  const lastTouched = touched.length ? touched.reduce((a, b) => (a > b ? a : b)) : null;
  const open = tasks.filter(isOpenTask);
  const candidates: NextDate[] = [];
  for (const t of open) {
    const d = t.dueDate ?? t.scheduledDate;
    if (d) candidates.push({ date: d, label: t.title, taskId: t.id });
  }
  for (const d of item.dates) {
    const day = isAnnual(d.date) ? nextAnnual(d.date, today) : d.date;
    if (day >= today && day !== item.skipDate) candidates.push({ date: day, label: d.label, taskId: null });
    // 今回は何もしないと選んだ毎年の日は、次の年の回を出す
    else if (isAnnual(d.date) && day === item.skipDate) candidates.push({ date: nextAnnual(d.date, addDays(day, 1)), label: d.label, taskId: null });
  }
  const next = candidates.length ? candidates.reduce((a, b) => (b.date < a.date ? b : a)) : null;
  let overdueDays: number | null = null;
  if (item.state === "active" && item.intervalDays && !(item.restUntil && item.restUntil >= today)) {
    const base = lastTouched ?? new Date(item.createdAt).toLocaleDateString("sv-SE");
    const over = daysBetween(base, today) - item.intervalDays;
    if (over > 0) overdueDays = over;
  }
  const soon = item.state !== "dropped" && !!next && next.date <= addDays(today, SOON_DAYS - 1);
  return { ...item, lastTouched, next, overdueDays, soon, openTasks: open.length };
}

/** 分類の並び。決まった分類を先に、ほかの名前は後ろに、名前の無い物は最後 */
export function categoryOrder(a: string | null, b: string | null): number {
  const rank = (c: string | null) => (c === null ? 1000 : (CATEGORIES as readonly string[]).indexOf(c) === -1 ? 500 : (CATEGORIES as readonly string[]).indexOf(c));
  return rank(a) - rank(b) || (a ?? "").localeCompare(b ?? "");
}

/** 「(仮)」の付いた値か(AI が置いた仮の値。人間が直す) */
export const isTentative = (v: string | null | undefined) => !!v && v.includes("(仮)");
