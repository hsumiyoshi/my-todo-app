/**
 * 見積りの案(#1539)。題名の似たタスクの長さから、見積りの案を5分刻みで出す。
 * 人間は見積りの入力が手間で、見積りの無いタスクが溜まっていた。案は出すだけで、付けるのは人間が押した時だけ。
 * DB は読まない(テストと画面の文言で使う)
 */
import { SIMILAR_MIN, titleSimilarity } from "./similarTasks";

/** 長さを何から取ったか。人間の画面には実績を入れる欄が無く、実績は AI の報告にしか付かない */
export type EstimateBasis = "actual" | "block" | "estimate";

export const BASIS_LABELS: Record<EstimateBasis, string> = {
  actual: "実績",
  block: "時間の枠",
  estimate: "見積り",
};

/** 案の元にするタスク(DB の行から必要な欄だけ) */
export interface EstimateSource {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  project: string | null;
  actualMin: number | null;
  estimateMin: number | null;
  timeBlockStart: string | null;
  timeBlockEnd: string | null;
}

export interface EstimateSample {
  seq: number | null;
  title: string;
  minutes: number;
  basis: EstimateBasis;
}

export interface EstimateHint {
  /** 案の長さ(分。5分刻み、5分以上) */
  minutes: number;
  /** similar=似たタスクから / usual=似たタスクが無く、同じ持ち場のふだんの長さから */
  from: "similar" | "usual";
  /** 案の元にした件数 */
  count: number;
  /** 似たタスクから出した時の元(近い順。usual の時は空) */
  samples: EstimateSample[];
}

/** 似たタスクから使う件数の上限 */
export const SIMILAR_TAKE = 5;
/** ふだんの長さを出すのに要る件数(少ないと、たまたまの1件が案になる) */
export const USUAL_MIN_COUNT = 5;
/** 時間の枠として数える長さの上限(分)。半日を超える枠は、置き間違いとみなす */
export const BLOCK_MAX_MIN = 720;

/** "YYYY-MM-DDTHH:MM(:SS)" の時刻を分にする(端末の時差に左右されないよう、UTC として読む) */
function localMinutes(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60_000;
}

/**
 * 1件の長さ。実績 → 終えたタスクの時間の枠 → 見積り の順に取る。
 * 時間の枠は、終えたタスクの物だけ数える(終わっていない枠は、まだ予定でしかない)
 */
export function minutesOf(t: EstimateSource): { minutes: number; basis: EstimateBasis } | null {
  if (t.actualMin !== null && t.actualMin > 0) return { minutes: t.actualMin, basis: "actual" };
  if (t.status === "done" && t.timeBlockStart && t.timeBlockEnd) {
    const s = localMinutes(t.timeBlockStart);
    const e = localMinutes(t.timeBlockEnd);
    if (s !== null && e !== null && e - s > 0 && e - s <= BLOCK_MAX_MIN) return { minutes: e - s, basis: "block" };
  }
  if (t.estimateMin !== null && t.estimateMin > 0) return { minutes: t.estimateMin, basis: "estimate" };
  return null;
}

/** 真ん中の値(偶数件は真ん中の2つの平均)。外れた1件に引っ張られないよう、平均でなく真ん中を使う */
export function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** 5分刻みに丸める(5分未満は5分) */
export function roundTo5(minutes: number): number {
  return Math.max(5, Math.round(minutes / 5) * 5);
}

/**
 * 見積りの案を出す。pool は同じ担い手(人間か AI か)のタスクで、案を出すタスク自身は含めない。
 * 1. 題名が似たタスク(近さ SIMILAR_MIN 以上)のうち、長さの分かる物を近い順に SIMILAR_TAKE 件まで使う
 * 2. 似たタスクが無ければ、同じ持ち場で長さの分かる物が USUAL_MIN_COUNT 件以上ある時だけ、その真ん中を使う
 * 3. どちらも無ければ出さない(null)
 */
export function pickEstimate(title: string, project: string | null, pool: EstimateSource[]): EstimateHint | null {
  const sized = pool
    .map((t) => ({ t, size: minutesOf(t) }))
    .filter((x): x is { t: EstimateSource; size: { minutes: number; basis: EstimateBasis } } => x.size !== null);
  const similar = sized
    .map((x) => ({ ...x, score: titleSimilarity(title, x.t.title) }))
    .filter((x) => x.score >= SIMILAR_MIN)
    // 近さが同じ時は、元の並び(新しい順)を保つ
    .sort((a, b) => b.score - a.score)
    .slice(0, SIMILAR_TAKE);
  if (similar.length > 0) {
    return {
      minutes: roundTo5(median(similar.map((x) => x.size.minutes))),
      from: "similar",
      count: similar.length,
      samples: similar.map((x) => ({ seq: x.t.seq, title: x.t.title, minutes: x.size.minutes, basis: x.size.basis })),
    };
  }
  const usual = sized.filter((x) => x.t.project === project);
  if (usual.length < USUAL_MIN_COUNT) return null;
  return { minutes: roundTo5(median(usual.map((x) => x.size.minutes))), from: "usual", count: usual.length, samples: [] };
}

/** 案の元を、人間の画面に出す1行にする(例「似たタスク3件の実績・見積りから」) */
export function hintBasisText(h: EstimateHint): string {
  if (h.from === "usual") return `似たタスクが無いので、ふだんの長さ(${h.count}件の真ん中)`;
  const kinds = (Object.keys(BASIS_LABELS) as EstimateBasis[]).filter((b) => h.samples.some((s) => s.basis === b));
  return `似たタスク${h.count}件の${kinds.map((b) => BASIS_LABELS[b]).join("・")}から`;
}
