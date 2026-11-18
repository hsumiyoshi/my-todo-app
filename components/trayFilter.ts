import { planLabel } from "@/lib/planLabel";
import type { ApiTask } from "./types";

/**
 * タイムラインの「未スケジュール」の一覧を、選びやすくする(#729)。
 * 前は細い列に64件が並ぶだけで、62件が「そのほか」に入り、選びにくかった。人間は「探す・絞る」と
 * 「まとまりに分ける」の両方を選んだ。PC の列とスマホの「置く物を選ぶ」で、同じ決まりを使う
 */

/** 絞るボタン。計画(題名の頭の【】)とタグ。2件以上ある物だけを出す(1件だけのボタンは、探すのと変わらない) */
export interface TrayChip {
  key: string;
  kind: "plan" | "tag";
  label: string;
  count: number;
}

export const CHIP_MIN = 2;

/** 計画の見出しを作る数。1件だけの計画は「単発」に入れる(見出しを押して開く手間だけが増える) */
export const PLAN_GROUP_MIN = 2;

export const chipKey = (kind: TrayChip["kind"], label: string) => `${kind}:${label}`;

/** 絞るボタンの一覧。計画を先に、それぞれ件数の多い順(同じ数なら名前の順) */
export function trayChips(tasks: ApiTask[]): TrayChip[] {
  const plans = new Map<string, number>();
  const tags = new Map<string, number>();
  for (const t of tasks) {
    const p = planLabel(t.title);
    if (p) plans.set(p, (plans.get(p) ?? 0) + 1);
    for (const tag of new Set(t.tags)) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  const list = (m: Map<string, number>, kind: TrayChip["kind"]) =>
    [...m.entries()]
      .filter(([, n]) => n >= CHIP_MIN)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja"))
      .map(([label, count]) => ({ key: chipKey(kind, label), kind, label, count }));
  return [...list(plans, "plan"), ...list(tags, "tag")];
}

/** 探す語の形をそろえる(全角と半角・大文字と小文字の違いは見ない) */
const norm = (s: string) => s.normalize("NFKC").toLowerCase();

/**
 * 探す欄と絞るボタンに当たるか。探す語は空白で区切り、すべてを題名か番号に含む物を返す。
 * 「#729」「729」は番号で当てる
 */
export function matchesTray(task: ApiTask, query: string, chip: string | null): boolean {
  if (chip) {
    const [kind, ...rest] = chip.split(":");
    const label = rest.join(":");
    if (kind === "plan" && planLabel(task.title) !== label) return false;
    if (kind === "tag" && !task.tags.includes(label)) return false;
  }
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const title = norm(task.title);
  return words.every((w) => {
    const num = /^#?(\d+)$/.exec(w);
    if (num && task.seq !== null && String(task.seq) === num[1]) return true;
    return title.includes(w);
  });
}

/** 一覧の1つのまとまり */
export interface TrayGroup {
  key: string;
  /** rank: 締切超過・この日・作業中(いつも開いて出す) plan: 計画ごと single: 計画の無い物 */
  kind: "rank" | "plan" | "single";
  label: string;
  /** 計画のまとまりの時だけ。カードの題名から外す【名前】 */
  plan: string | null;
  tasks: ApiTask[];
}

/** 予定日・締切・置いた時刻のうち、いちばん早い日(無ければ null) */
export function soonestDate(t: ApiTask): string | null {
  const ds = [t.dueDate, t.scheduledDate, t.timeBlockStart?.slice(0, 10) ?? null].filter((d): d is string => !!d);
  return ds.length ? ds.sort()[0] : null;
}

const byPriorityThenDate = (a: ApiTask, b: ApiTask) =>
  (a.priority ?? 9) - (b.priority ?? 9) ||
  (soonestDate(a) ?? "9999").localeCompare(soonestDate(b) ?? "9999") ||
  (a.seq ?? 0) - (b.seq ?? 0);

/**
 * まとまりに分ける。rankOf の 0〜2(締切超過・この日・作業中)はそのまま。3(そのほか)は、計画ごとの見出しと「単発」に分ける。
 * - 計画の中は番号の順(段は作った順に並ぶ)
 * - 計画の並びは、中のいちばん高い優先度 → いちばん早い日 → 名前の順。「単発」は最後で、優先度 → 日の順
 * 絞っている時(探す語かボタンがある時)は、分けずに rank の見出しだけで並べる(当たった物を、たたんだ中に隠さない)
 */
export function trayGroups(
  tasks: ApiTask[],
  rankOf: (t: ApiTask) => number,
  rankLabels: readonly string[],
  filtering: boolean
): TrayGroup[] {
  const ranked = tasks.map((t) => ({ t, r: rankOf(t) })).sort((a, b) => a.r - b.r || (a.t.priority ?? 9) - (b.t.priority ?? 9));
  const out: TrayGroup[] = [];
  const restRank = rankLabels.length - 1;
  for (let r = 0; r < rankLabels.length; r++) {
    const items = ranked.filter((x) => x.r === r).map((x) => x.t);
    if (items.length === 0) continue;
    if (r < restRank || filtering) {
      out.push({ key: `rank:${r}`, kind: "rank", label: rankLabels[r], plan: null, tasks: items });
      continue;
    }
    const byPlan = new Map<string, ApiTask[]>();
    const singles: ApiTask[] = [];
    for (const t of items) {
      const p = planLabel(t.title);
      if (p) byPlan.set(p, [...(byPlan.get(p) ?? []), t]);
      else singles.push(t);
    }
    const plans: TrayGroup[] = [];
    for (const [p, list] of byPlan) {
      if (list.length < PLAN_GROUP_MIN) {
        singles.push(...list);
        continue;
      }
      plans.push({ key: `plan:${p}`, kind: "plan", label: `【${p}】`, plan: p, tasks: [...list].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)) });
    }
    const head = (g: TrayGroup) => [...g.tasks].sort(byPriorityThenDate)[0];
    plans.sort((a, b) => byPriorityThenDate(head(a), head(b)) || a.label.localeCompare(b.label, "ja"));
    out.push(...plans);
    if (singles.length) out.push({ key: "single", kind: "single", label: plans.length ? "単発" : rankLabels[r], plan: null, tasks: singles.sort(byPriorityThenDate) });
  }
  return out;
}

/** 計画の見出しは、はじめはたたむ(64件のうち、見出しだけで全体が見える)。開いた物は端末に覚える */
export const TRAY_OPEN_KEY = "tray-open-plans";

export function readOpenPlans(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(TRAY_OPEN_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveOpenPlans(open: Set<string>): void {
  try {
    localStorage.setItem(TRAY_OPEN_KEY, JSON.stringify([...open]));
  } catch {
    // 覚えられない時は、開いたままにするだけ
  }
}

/** カードに出す日付(M/D)。締切は過ぎていれば印を付ける */
export const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
