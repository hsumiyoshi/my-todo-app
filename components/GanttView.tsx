"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import StatusIcon from "./StatusIcon";
import { REFRESH_EVENT } from "./QuickAdd";
import { usePolling } from "./usePolling";
import { fetchTasksCached, openTask } from "./taskActions";
import { ASSIGNEE_KEY } from "./Sidebar";
import { fmtShort, todayLocal, ymd } from "./dates";
import { isHoliday, useDayLabels, type DayLabel } from "./DayLabels";
import { addDaysUtc, buildGantt, mondayOf, type GanttGrouping, type GanttRow } from "@/lib/gantt";
import { isWaitingOn } from "@/lib/place";
import type { ApiTask } from "./types";

type Task = ApiTask & { doneDate: string | null };

const WEEKS = [2, 4, 8] as const;
type Weeks = (typeof WEEKS)[number];
const PREFS_KEY = "todo:gantt";
const WD = ["日", "月", "火", "水", "木", "金", "土"];

interface Prefs {
  weeks: Weeks;
  grouping: GanttGrouping;
  showDone: boolean;
}
const DEFAULT_PREFS: Prefs = { weeks: 4, grouping: "project", showDone: false };

/** 期間の中の位置(日の番号)を、帯の段の幅に対する割合にする */
const pct = (i: number, n: number) => `${(i / n) * 100}%`;
const wdOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

/**
 * ガント: タスクを「いつからいつまで」の帯にして、日付の軸に並べる。
 * スマホでは題名の行の下に帯の行を置き、期間を画面の幅に収める(横にずらさなくても全体が見える)。
 * PC では左に題名、右に帯を1行で並べる
 */
export default function GanttView() {
  const router = useRouter();
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<ApiTask[] | null>(null);
  const [done, setDone] = useState<ApiTask[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<Prefs> | null;
      if (saved)
        setPrefs({
          weeks: WEEKS.includes(saved.weeks as Weeks) ? (saved.weeks as Weeks) : DEFAULT_PREFS.weeks,
          grouping: saved.grouping === "none" ? "none" : "project",
          showDone: !!saved.showDone,
        });
    } catch {
      // 覚えた設定が読めなければ既定のまま
    }
  }, []);
  const change = (patch: Partial<Prefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        // 覚えられなくても切り替えはできる
      }
      return next;
    });
  };

  const today = todayLocal();
  const nDays = prefs.weeks * 7;
  const from = addDaysUtc(mondayOf(today), offset * 7);
  const to = addDaysUtc(from, nDays - 1);
  const step = prefs.weeks === 2 ? 1 : prefs.weeks / 2;

  // 取得の連番。後から投げた取得の応答だけを使う
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const mySeq = ++loadSeq.current;
    let assignee = "all";
    try {
      assignee = localStorage.getItem(ASSIGNEE_KEY) ?? "all";
    } catch {
      // ストレージ不可なら全部
    }
    const who = assignee !== "all" ? `&assignee_type=${assignee}` : "";
    const [o, d] = await Promise.all([
      fetchTasksCached(`/api/tasks?status=inbox,backlog,todo,doing,waiting,waiting_ext${who}`),
      // 終わった物は、期間に予定日・締切・時間枠がある物だけを取る(カレンダーと同じ母集合)
      prefs.showDone
        ? fetch(`/api/tasks?view=calendar&from=${from}&to=${to}&status=done${who}`)
            .then((r) => (r.ok ? (r.json() as Promise<{ tasks: ApiTask[] }>) : null))
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    if (mySeq !== loadSeq.current) return;
    if (o.status === 401) {
      router.push("/login");
      return;
    }
    if (o.tasks) {
      setOpen(o.tasks);
      setFailed(false);
    } else setFailed(true);
    setDone(d?.tasks ?? []);
  }, [router, prefs.showDone, from, to]);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(REFRESH_EVENT, on);
    return () => window.removeEventListener(REFRESH_EVENT, on);
  }, [load]);
  usePolling(load);

  const labels = useDayLabels(from, to);
  const plan = useMemo(() => {
    const all: Task[] = [...(open ?? []), ...done].map((t) => ({
      ...t,
      doneDate: t.completedAt ? ymd(new Date(t.completedAt)) : null,
    }));
    return buildGantt(all, { from, days: nDays, today, grouping: prefs.grouping });
  }, [open, done, from, nDays, today, prefs.grouping]);

  const rowCount = plan.groups.reduce((a, g) => a + g.rows.length, 0);
  const todayIdx = plan.days.indexOf(today);
  const notes = useMemo(() => noteLanes(labels, from, to), [labels, from, to]);

  return (
    <div className="gantt-page">
      <div className="page-header">
        <h1 className="view-title">ガント</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>

      <div className="gantt-toolbar">
        <div className="seg-control" role="tablist" aria-label="期間の長さ">
          {WEEKS.map((w) => (
            <button key={w} type="button" role="tab" aria-selected={prefs.weeks === w} className={prefs.weeks === w ? "on" : ""} onClick={() => change({ weeks: w })}>
              {w}週
            </button>
          ))}
        </div>
        <div className="gantt-nav">
          <button type="button" className="btn small" onClick={() => setOffset((o) => o - step)} aria-label={`${step}週前へ`}>
            ←
          </button>
          <span className="gantt-period">
            {fmtShort(from)}〜{fmtShort(to)}
          </span>
          <button type="button" className="btn small" onClick={() => setOffset((o) => o + step)} aria-label={`${step}週先へ`}>
            →
          </button>
          {offset !== 0 && (
            <button type="button" className="btn small" onClick={() => setOffset(0)}>
              今週
            </button>
          )}
        </div>
        <label className="meta-chip">
          <select value={prefs.grouping} onChange={(e) => change({ grouping: e.target.value as GanttGrouping })} aria-label="まとめ方">
            <option value="project">プロジェクトごと</option>
            <option value="none">日付順</option>
          </select>
        </label>
        <label className="deps-toggle">
          <input type="checkbox" checked={prefs.showDone} onChange={(e) => change({ showDone: e.target.checked })} />
          終わった物も出す
        </label>
      </div>

      {failed && !open ? (
        <div className="empty">読み込めませんでした。電波の良い所で開き直してください</div>
      ) : !open ? (
        <div className="empty">読み込み中…</div>
      ) : (
        <div className="gantt" style={{ "--gantt-days": nDays } as React.CSSProperties}>
          <div className="gantt-head">
            <span className="gantt-head-label">タスク</span>
            <Axis days={plan.days} weeks={prefs.weeks} today={today} labels={labels} />
          </div>
          {notes.length > 0 && (
            <div className="gantt-notes" aria-label="日の注記">
              {notes.map((lane, i) => (
                <div key={i} className="gantt-note-lane">
                  <span className="gantt-head-label" />
                  <span className="gantt-track">
                    {lane.map((n) => (
                      <span key={`${n.label}-${n.from}`} className="gantt-note" style={{ left: pct(n.from, nDays), width: pct(n.to - n.from + 1, nDays) }} title={n.title}>
                        🏷 {n.label}
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="gantt-body">
            <div className="gantt-grid" aria-hidden="true">
              {plan.days.map((d, i) =>
                wdOf(d) === 0 || wdOf(d) === 6 || isHoliday(labels.get(d)) ? <span key={d} className="gantt-off" style={{ left: pct(i, nDays), width: pct(1, nDays) }} /> : null
              )}
              {plan.days.map((d, i) => (i > 0 && wdOf(d) === 1 ? <span key={`w${d}`} className="gantt-week" style={{ left: pct(i, nDays) }} /> : null))}
              {todayIdx >= 0 && <span className="gantt-today" style={{ left: pct(todayIdx + 0.5, nDays) }} />}
            </div>
            {rowCount === 0 && <div className="gantt-empty">この期間に日付のあるタスクはありません</div>}
            {plan.groups.map((g) => (
              <section key={g.key} className="gantt-group" aria-label={g.label || "タスク"}>
                {g.label && (
                  <h2 className="gantt-group-label">
                    {g.label}
                    <span className="gantt-group-count">{g.rows.length}</span>
                  </h2>
                )}
                {g.rows.map((r) => (
                  <Row key={r.task.id} r={r} n={nDays} />
                ))}
              </section>
            ))}
          </div>
        </div>
      )}

      {open && (
        <div className="gantt-foot">
          {plan.earlier > 0 && (
            <button type="button" className="btn small" onClick={() => setOffset((o) => o - step)}>
              ← この前に {plan.earlier}件
            </button>
          )}
          {plan.later > 0 && (
            <button type="button" className="btn small" onClick={() => setOffset((o) => o + step)}>
              この先に {plan.later}件 →
            </button>
          )}
          {plan.undated > 0 && (
            <Link href="/" className="gantt-undated">
              日付の無いタスク {plan.undated}件はホライズンの「日付なし」に出ます
            </Link>
          )}
        </div>
      )}

      <details className="gantt-legend">
        <summary>見方</summary>
        <ul>
          <li>
            <span className="gantt-key plan" /> 予定日から締切まで。<span className="gantt-key-mark sched" /> 予定日、<span className="gantt-key-mark due" /> 締切
          </li>
          <li>
            <span className="gantt-key lead" /> 締切だけのタスクの、今日から締切までの残り
          </li>
          <li>
            <span className="gantt-key late" /> 締切を過ぎて今日まで。<span className="gantt-key carry" /> 予定日を過ぎた持ち越し
          </li>
          <li>
            <span className="gantt-key plan me" /> 自分の番 <span className="gantt-key plan ai" /> AIの番 <span className="gantt-key done" /> 終わった物
          </li>
          <li>前提のあるタスクは、前提のすぐ下に並べます。題名を押すと詳細が開きます</li>
        </ul>
      </details>
    </div>
  );
}

/** 日付の軸。2週は毎日の日付と曜日、4週・8週は週の頭(月曜)の日付だけを出す */
function Axis({ days, weeks, today, labels }: { days: string[]; weeks: Weeks; today: string; labels: Map<string, DayLabel[]> }) {
  const n = days.length;
  const todayIdx = days.indexOf(today);
  // 月の名前は月の初日に置く。初日が期間の始めから離れていれば、左端にも置く
  const firstMonthStart = days.findIndex((d) => d.endsWith("-01"));
  const months = days
    .map((d, i) => ({ d, i }))
    .filter(({ d, i }) => d.endsWith("-01") || (i === 0 && (firstMonthStart < 0 || firstMonthStart > 5)));
  return (
    <span className="gantt-axis">
      <span className="gantt-axis-row months">
        {months.map(({ d, i }) => (
          <span key={d} className="gantt-tick" style={{ left: pct(i, n) }}>
            {Number(d.slice(5, 7))}月
          </span>
        ))}
      </span>
      <span className="gantt-axis-row dates">
        {days.map((d, i) => {
          const daily = weeks === 2;
          if (!daily && wdOf(d) !== 1) return null;
          // 日曜・祝日は赤、土曜は青(カレンダーの慣れた色)
          const red = wdOf(d) === 0 || isHoliday(labels.get(d));
          const tone = red ? " off" : wdOf(d) === 6 ? " sat" : "";
          return daily ? (
            <span key={d} className={`gantt-tick day${d === today ? " today" : ""}${tone}`} style={{ left: pct(i, n), width: pct(1, n) }}>
              {Number(d.slice(8))}
              <span className="gantt-wd">{WD[wdOf(d)]}</span>
            </span>
          ) : (
            <span key={d} className="gantt-tick" style={{ left: pct(i, n) }}>
              {Number(d.slice(5, 7))}/{Number(d.slice(8))}
            </span>
          );
        })}
      </span>
      {/* 4週・8週は日付を週の頭にしか書かないので、今日は軸の下の印と縦の線で示す */}
      {weeks !== 2 && todayIdx >= 0 && <span className="gantt-axis-now" style={{ left: pct(todayIdx + 0.5, n) }} title="今日" />}
    </span>
  );
}

/** 帯の右に出す日付の言葉(帯が短くても、いつの話かを文字で読めるように) */
function whenText(r: GanttRow<Task>): string {
  const t = r.task;
  const s = t.scheduledDate ?? t.timeBlockStart?.slice(0, 10) ?? null;
  const time = !t.scheduledDate && t.timeBlockStart ? ` ${t.timeBlockStart.slice(11, 16)}` : "";
  if (t.status === "done") return t.doneDate ? `✓ ${fmtShort(t.doneDate)}` : "✓";
  if (r.late && t.dueDate) return `締切 ${fmtShort(t.dueDate)} 超過`;
  if (s && t.dueDate) return `${fmtShort(s)}→${fmtShort(t.dueDate)}`;
  if (t.dueDate) return `締切 ${fmtShort(t.dueDate)}`;
  if (s) return r.carried ? `予定 ${fmtShort(s)} 持ち越し` : `予定 ${fmtShort(s)}${time}`;
  return "";
}

function Row({ r, n }: { r: GanttRow<Task>; n: number }) {
  const t = r.task;
  const when = whenText(r);
  const waiting = isWaitingOn(t);
  const tone = t.status === "done" ? "done" : r.late ? "late" : r.carried ? "carry" : "";
  const who = t.assigneeType === "ai" ? "ai" : "me";
  return (
    <button
      type="button"
      className={`gantt-row ${who} ${tone} ${waiting ? "held" : ""} status-${t.status}`}
      onClick={() => openTask(t.id, t)}
      aria-label={`${t.seq != null ? `#${t.seq} ` : ""}${t.title}、${when}${waiting ? `、${t.waitingFor}を待っている` : ""}`}
    >
      <span className="gantt-label">
        <StatusIcon status={t.status} size={12} />
        {t.seq != null && <span className="gantt-seq">#{t.seq}</span>}
        <span className="gantt-title" title={t.title}>
          {t.title}
        </span>
        {waiting && (
          <span className="gantt-chip" title={`待ち: ${t.waitingFor}`}>
            ⏳
          </span>
        )}
        {!!t.blockedBy?.length && (
          <span className="gantt-chip" title={`前提待ち: ${t.blockedBy.map((x) => `#${x}`).join(" ")}`}>
            🔒#{t.blockedBy[0]}
          </span>
        )}
        {t.recur && (
          <span className="gantt-chip" title="繰り返し">
            ↻
          </span>
        )}
        <span className={`gantt-when ${tone}`}>{when}</span>
      </span>
      <span className="gantt-track" aria-hidden="true">
        {r.segments
          // 1日だけの実線は、予定日の点で示す(実線と点を重ねると目のような形になった)
          .filter((s) => !(s.tone === "plan" && s.from === s.to && r.marks.some((m) => m.kind === "sched" && m.at === s.from)))
          .map((s, i) => (
            <span
              key={i}
              className={`gantt-seg ${s.tone}${s.clipL ? " clip-l" : ""}${s.clipR ? " clip-r" : ""}`}
              style={{ left: pct(s.from, n), width: pct(s.to - s.from + 1, n) }}
            />
          ))}
        {r.marks.map((m) => {
          // 実線の上に無い予定日は、塗りつぶした点にする
          const solo = m.kind === "sched" && !r.segments.some((s) => s.tone === "plan" && s.to > s.from && m.at >= s.from && m.at <= s.to);
          const late = m.kind === "due" && r.late;
          return <span key={`${m.kind}${m.at}`} className={`gantt-mark ${m.kind}${solo ? " solo" : ""}${late ? " late" : ""}`} style={{ left: pct(m.at + 0.5, n) }} />;
        })}
      </span>
    </button>
  );
}

interface NoteBar {
  label: string;
  title: string;
  from: number;
  to: number;
}

/** 日の注記(旅行など)を帯にし、重なる物は段を分ける。祝日は軸の色だけで示す */
function noteLanes(labels: Map<string, DayLabel[]>, from: string, to: string): NoteBar[][] {
  const base = Date.parse(`${from}T00:00:00Z`);
  const idx = (d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - base) / 86_400_000);
  const seen = new Map<string, NoteBar>();
  for (const list of labels.values())
    for (const l of list) {
      if (l.kind !== "note") continue;
      const s = l.span?.start ?? l.date;
      const e = l.span?.end ?? l.date;
      const key = `${l.id ?? l.label}|${s}`;
      // 期間を変えた直後は、前の期間の注記が残っていることがある。期間に掛からない物は出さない
      if (seen.has(key) || e < from || s > to) continue;
      const a = Math.max(0, idx(s < from ? from : s));
      const b = idx(e > to ? to : e);
      seen.set(key, { label: l.label, title: s === e ? `${l.label}(${fmtShort(s)})` : `${l.label}(${fmtShort(s)}〜${fmtShort(e)})`, from: a, to: b });
    }
  const lanes: NoteBar[][] = [];
  for (const bar of [...seen.values()].sort((x, y) => x.from - y.from || y.to - x.to)) {
    const lane = lanes.find((ln) => ln[ln.length - 1].to < bar.from);
    if (lane) lane.push(bar);
    else lanes.push([bar]);
  }
  return lanes;
}
