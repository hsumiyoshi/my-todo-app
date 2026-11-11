/**
 * 定期の仕事の記録(#596)の見せ方。画面の部品と分けて置く(テストから読むため)
 */

export interface JobRun {
  id: number;
  /** 動いた時刻(UTC の ISO) */
  at: string;
  job: string;
  actor: string;
  ok: boolean;
  summary: string;
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** 時刻の見せ方。今日の回は「11:47」、ほかの日の回は「11/10 19:47」(端末の土地の時刻) */
export function runTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  return sameDay(d, now) ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** 仕事ごとの最後の回(新しい順の一覧から、仕事ごとに最初の1件を拾う) */
export function latestPerJob(runs: JobRun[]): JobRun[] {
  const seen = new Set<string>();
  return runs.filter((r) => (seen.has(r.job) ? false : (seen.add(r.job), true)));
}

/** 最後の回が止まった仕事があるか(上の欄を赤くする) */
export function anyStopped(runs: JobRun[]): boolean {
  return latestPerJob(runs).some((r) => !r.ok);
}
