"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout } from "./taskActions";
import { usePolling } from "./usePolling";
import { actorInfo } from "./types";
import { anyStopped, runTime, type JobRun } from "./jobRunTime";

/** 一覧に出す件数 */
const SHOWN = 30;
export const JOB_RUNS_PANEL_ID = "job-runs-panel";

/**
 * 定期の仕事の記録(#596。lib/jobRuns.ts)を読む。読めない時は、前に読めた物をそのまま出す
 * (記録は添え物なので、読めないことで AI 画面を止めない)
 */
export function useJobRuns(): JobRun[] {
  const [runs, setRuns] = useState<JobRun[]>([]);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const my = ++seq.current;
    try {
      const res = await fetchWithTimeout(`/api/job-runs?limit=${SHOWN}`);
      if (!res.ok || my !== seq.current) return;
      const data = (await res.json()) as { runs?: JobRun[] };
      if (Array.isArray(data.runs)) setRuns(data.runs);
    } catch {
      // 前に読めた物を残す
    }
  }, []);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(REFRESH_EVENT, on);
    return () => window.removeEventListener(REFRESH_EVENT, on);
  }, [load]);
  usePolling(load, 60000, { whileEditing: true });
  return runs;
}

/** 上の欄のボタン。最後に動いた時刻を出す。記録が1件も無い間は出さない */
export function JobRunsChip({ runs, open, onToggle }: { runs: JobRun[]; open: boolean; onToggle: () => void }) {
  if (runs.length === 0) return null;
  const stopped = anyStopped(runs);
  const time = runTime(runs[0].at);
  return (
    <button
      type="button"
      className={`btn small job-chip${stopped ? " bad" : ""}`}
      aria-expanded={open}
      aria-controls={JOB_RUNS_PANEL_ID}
      aria-label={`定期の仕事。最後に動いたのは ${time}${stopped ? "。止まった回があります" : ""}`}
      onClick={onToggle}
    >
      定期の仕事
      <span className="job-chip-time">{time}</span>
    </button>
  );
}

/** 最近の回の一覧。新しい順 */
export function JobRunsPanel({ runs }: { runs: JobRun[] }) {
  return (
    <section id={JOB_RUNS_PANEL_ID} className="job-runs" aria-label="定期の仕事の記録">
      <ul className="job-runs-list">
        {runs.map((r) => (
          <li key={r.id} className={`job-run${r.ok ? "" : " bad"}`} title={`${actorInfo(r.actor).label}が送った記録`}>
            <span className="job-run-time">{runTime(r.at)}</span>
            <span className="job-run-name">{r.job}</span>
            <span className="job-run-summary">
              {!r.ok && <span className="job-run-stopped">止まった: </span>}
              {r.summary}
            </span>
          </li>
        ))}
      </ul>
      <div className="job-runs-hint">仕事が、回の終わりに1行を残します。記録の無い時刻は、動いていないか、途中で止まっています</div>
    </section>
  );
}
