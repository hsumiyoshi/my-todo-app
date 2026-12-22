"use client";

import { swipeBusy, useSwipeNav } from "./useSwipeNav";
import { useOutsidePan } from "./useOutsidePan";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { QUICKADD_AT_EVENT, REFRESH_EVENT, isPhoneWidth } from "./QuickAdd";
import { NewBlockDraftForm, useNewBlockDraft } from "./NewBlockDraft";
import { NEW_BLOCK_MIN, newBlockStart } from "@/lib/newBlock";
import { usePolling } from "./usePolling";
import StatusIcon from "./StatusIcon";
import { placeOf } from "@/lib/place";
import { resizedEnd } from "@/lib/blockResize";
import { STATUS_DOT, STATUS_LABELS, type ApiTask } from "./types";
import { ASSIGNEE_KEY } from "./Sidebar";
import { useNow } from "./useNow";
import { withoutPlanLabel } from "@/lib/planLabel";
import { matchesTray, md, readOpenPlans, saveOpenPlans, trayChips, trayGroups, type TrayChip, type TrayGroup } from "./trayFilter";

const WEEKDAY_JA = ["日", "月", "火", "水", "木", "金", "土"];

/** 今の時刻の線。1分ごとに動かす(週表示と同じ useNow。#711) */
function NowLine() {
  const now = useNow();
  if (now === null) return null;
  return <div className="now-line" style={{ top: (now.min - DAY_START_HOUR * 60) * PX_PER_MIN }} aria-hidden />;
}

/** 絞るボタンを、はじめに出す数。残りは「ほか N」で開く */
const CHIP_SHOW = 6;

/**
 * 未スケジュールを探す欄と、計画・タグで絞るボタン(#729)。PC の列とスマホの「置く物を選ぶ」で同じ物を使う。
 * ボタンは押すと絞り、もう一度押すと戻す。選んでいるボタンは、たたんだ中に隠さない
 */
function TrayFilters({
  chips,
  q,
  onQ,
  chip,
  onChip,
  inputClass,
}: {
  chips: TrayChip[];
  q: string;
  onQ: (v: string) => void;
  chip: string | null;
  onChip: (key: string | null) => void;
  inputClass: string;
}) {
  const [more, setMore] = useState(false);
  const shown = more ? chips : chips.filter((c, i) => i < CHIP_SHOW || c.key === chip);
  return (
    <div className="tray-filters">
      <input
        className={inputClass}
        type="search"
        value={q}
        onChange={(e) => onQ(e.target.value)}
        placeholder="題名・番号で探す"
        aria-label="未スケジュールを題名・番号で探す"
      />
      {chips.length > 0 && (
        <div className="tray-chips" role="group" aria-label="計画・タグで絞る">
          {shown.map((c) => (
            <button
              key={c.key}
              type="button"
              className={`tray-chip ${c.kind}${chip === c.key ? " on" : ""}`}
              aria-pressed={chip === c.key}
              onClick={() => onChip(chip === c.key ? null : c.key)}
            >
              {c.kind === "plan" ? `【${c.label}】` : `#${c.label}`}
              <span className="tray-chip-n">{c.count}</span>
            </button>
          ))}
          {chips.length > CHIP_SHOW && (
            <button type="button" className="tray-chip more" aria-expanded={more} onClick={() => setMore((v) => !v)}>
              {more ? "少なく" : `ほか ${chips.length - CHIP_SHOW}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** 計画のまとまりの見出し。押すと開く・たたむ(はじめはたたむ。#729) */
function PlanHead({ group, open, onToggle, className }: { group: TrayGroup; open: boolean; onToggle: () => void; className: string }) {
  return (
    <button type="button" className={`${className} tray-plan-head`} aria-expanded={open} onClick={onToggle}>
      <span className="tray-plan-caret" aria-hidden>
        {open ? "▾" : "▸"}
      </span>
      <span className="tray-plan-name">{group.label}</span>
      <span className="tray-plan-n">{group.tasks.length}</span>
    </button>
  );
}

/** カードに出す題名。計画の見出しの下では、見出しと同じ【名前】を外す */
const cardTitle = (t: ApiTask, plan: string | null) => (plan ? withoutPlanLabel(t.title, plan) : t.title);

/**
 * スマホの候補のリスト。下から開き、区切りごとに縦に並べる。
 * 行を押すと、その予定を置く時刻を選ぶ状態になる(次にタイムラインを押した所に置く)。「開く」で詳細。
 * 探す欄・絞るボタン・計画の見出しは、PC の列と同じ物(#729)
 */
function TraySheet({
  total,
  groups,
  filters,
  misses,
  isOpen,
  onToggle,
  onClose,
  onPick,
  onOpen,
  onOpenMiss,
  todayDay,
}: {
  total: number;
  groups: TrayGroup[];
  filters: ReactNode;
  /** 1か月の下書きに入らない物(#1228) */
  misses: MonthPlanUnplaced[];
  isOpen: (g: TrayGroup) => boolean;
  onToggle: (g: TrayGroup) => void;
  onClose: () => void;
  onPick: (t: ApiTask) => void;
  onOpen: (t: ApiTask) => void;
  onOpenMiss: (id: string) => void;
  /** 今日やるの番号の丸(#1477)を出す日(朝4時の区切り) */
  todayDay: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const hits = groups.reduce((n, g) => n + g.tasks.length, 0);
  return (
    <>
      <div className="tray-sheet-backdrop" onClick={onClose} />
      <div className="tray-sheet" role="dialog" aria-label="置く物を選ぶ">
        <div className="tray-sheet-head">
          <span>置く物を選ぶ({hits === total ? total : `${hits}/${total}`})</span>
          <button type="button" className="tray-sheet-x" aria-label="閉じる" onClick={onClose}>
            ×
          </button>
        </div>
        {total > 0 && filters}
        <div className="tray-sheet-list">
          <PlanMisses items={misses} onOpen={onOpenMiss} />
          {total === 0 && <div className="hint">この日の候補はありません</div>}
          {total > 0 && hits === 0 && <div className="hint">当たる物がありません</div>}
          {groups.map((g) => {
            const open = isOpen(g);
            return (
              <Fragment key={g.key}>
                {g.kind === "plan" ? (
                  <PlanHead group={g} open={open} onToggle={() => onToggle(g)} className="tray-sheet-group" />
                ) : (
                  <div className="tray-sheet-group">{g.label}</div>
                )}
                {open &&
                  g.tasks.map((t) => (
                    <div key={t.id} className="tray-sheet-row">
                      <button type="button" className="tray-sheet-pick" onClick={() => onPick(t)}>
                        <span className="tray-sheet-title">
                          <TodayNoBadge task={t} day={todayDay} />
                          {t.seq !== null && <span className="task-id">#{t.seq}</span>} {cardTitle(t, g.plan)}
                        </span>
                        <span className="tray-sheet-meta">
                          {t.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
                          {t.priority !== null && <span className="prio-chip">P{t.priority}</span>}
                          {t.dueDate && <span className="meta-date due-badge">締切 {md(t.dueDate)}</span>}
                          {t.scheduledDate && <span className="meta-date">予定 {md(t.scheduledDate)}</span>}
                          {t.timeBlockStart && (
                            <span className="meta-date">
                              📅 {md(t.timeBlockStart)} {t.timeBlockStart.slice(11, 16).replace(/^0/, "")}
                            </span>
                          )}
                          <span className="chip-meta">{t.estimateMin ?? DEFAULT_DURATION_MIN}分</span>
                        </span>
                      </button>
                      <button type="button" className="btn small ghost tray-sheet-open" onClick={() => onOpen(t)}>
                        開く
                      </button>
                    </div>
                  ))}
              </Fragment>
            );
          })}
        </div>
        <p className="tray-sheet-hint">押した後、タイムラインの置きたい時刻を押すと置けます</p>
      </div>
    </>
  );
}

/** 候補の並びの区切り(rankOf の順) */
const TRAY_GROUPS = ["締切超過", "この日", "作業中", "そのほか"];

/** サイドバーの担当の絞り込み(all / human / ai) */
function readAssignee(): string {
  try {
    return localStorage.getItem(ASSIGNEE_KEY) ?? "all";
  } catch {
    return "all";
  }
}
import { addDays, fmtLong } from "./dates";
import { applyQueued, changeBlock, fetchTasksCached, placeBlocks, QUEUE_EVENT } from "./taskActions";
import { busyOf, fillable, fillOrder, planFill } from "@/lib/fillGaps";
import { ALLDAY_ROWS, datedOn, pairOf } from "@/lib/datedItems";
import { recurLabel } from "@/lib/recur";
import { isProjected, projectedTasks, type ProjectedRecurrence } from "./projected";
import { DayNotesEditor, isHoliday, useDayLabels } from "./DayLabels";
import { PlanMisses, taskById, tasksSig, useMonthPlan } from "./planDrafts";
import { whyLabel, type MonthPlanUnplaced } from "@/lib/monthPlan";
import { useWeather, WeatherLine } from "./Weather";
import FrameBands, { BAND_NAME_GAP, hasBandsOn, useFrameSettings } from "./FrameBands";
import { TodayNoBadge, useTodayKey } from "./TodayMark";
import {
  DragGhost,
  PlaceBanner,
  floorToSlot,
  roundToSlot,
  startEdgeScroll,
  longPressHandlers,
  useFinePointer,
  type FingerDrag,
  type Ghost,
  type Placing,
} from "./placeMode";

const DAY_START_HOUR = 0;
const DAY_END_HOUR = 24;
/** 初期表示でスクロールを合わせる時刻 */
export const INITIAL_SCROLL_HOUR = 6;
export const PX_PER_MIN = 0.8; // 48px / 時間
/** 置く・動かす時刻の刻み(長さを変える刻みと同じ15分) */
export const SNAP_MIN = 15;
export const DEFAULT_DURATION_MIN = 60;

export function todayLocal(): string {
  return new Date().toLocaleDateString("sv-SE");
}

export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE");
}

export function minutesOf(local: string): number {
  return Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
}

export function toLocalDatetime(date: string, minutes: number): string {
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${date}T${hh}:${mm}:00`;
}

export function formatTime(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** 「空きに詰める」の範囲の初期値: 今日は今から(15分刻みに切り上げ)、ほかの日は9時から。長さは2時間(#346) */
const FILL_SPAN_MIN = 120;
const FILL_DAY_START_MIN = 9 * 60;
/** 時刻の入力欄の値(HH:MM)。終わりの 24:00 は 00:00 と書く */
const timeValue = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const parseTime = (v: string, end: boolean): number | null => {
  const m = /^(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  const min = Number(m[1]) * 60 + Number(m[2]);
  return end && min === 0 ? 24 * 60 : min;
};

interface Block {
  task: ApiTask;
  startMin: number;
  endMin: number;
  lane: number;
  lanes: number;
}

/** 重なるブロックにレーンを割り当てる(貪欲法) */
export function layoutBlocks(blocked: ApiTask[]): Block[] {
  const items = blocked
    .map((task) => ({
      task,
      startMin: minutesOf(task.timeBlockStart!),
      endMin: task.timeBlockEnd
        ? minutesOf(task.timeBlockEnd)
        : minutesOf(task.timeBlockStart!) + DEFAULT_DURATION_MIN,
    }))
    .sort((a, b) => a.startMin - b.startMin);

  const laneEnds: number[] = [];
  const withLane = items.map((item) => {
    let lane = laneEnds.findIndex((end) => end <= item.startMin);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = item.endMin;
    return { ...item, lane, lanes: 1 };
  });

  for (const block of withLane) {
    let lanes = 1;
    for (const other of withLane) {
      if (other !== block && other.startMin < block.endMin && other.endMin > block.startMin) {
        lanes = Math.max(lanes, other.lane + 1, block.lane + 1);
      }
    }
    block.lanes = Math.max(lanes, block.lane + 1);
  }
  return withLane;
}

export default function TimelinePane({
  onEdit,
  initialDate,
  onDateChange,
}: {
  onEdit: (task: ApiTask) => void;
  /** 週・月のカレンダーで日付を押した時に、その日を開く */
  initialDate?: string;
  onDateChange?: (date: string) => void;
}) {
  const router = useRouter();
  // 今日やるの番号(#1477)。今日の旗と番号がある予定に、番号の丸を添える(どの日を見ていても、今日の番号だけ)
  const todayDay = useTodayKey();
  // テーマの枠(#640 の段2)。その曜日の枠を、予定の後ろに帯で敷く
  const frameSettings = useFrameSettings();
  const [date, setDateState] = useState(initialDate ?? todayLocal());
  // 帯がある日は、帯の名前の列(右の細い列)を空け、予定をその手前までにする(#1095)
  const bandGap = hasBandsOn(frameSettings, date) ? ` - ${BAND_NAME_GAP}` : "";
  const lanesArea = `(100% - 52px${bandGap})`;
  const setDate = (d: string) => {
    setDateState(d);
    onDateChange?.(d);
  };
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  // 下端ドラッグでのリサイズ中のプレビュー
  const [preview, setPreview] = useState<{ id: string; endMin: number } | null>(null);
  const resizeRef = useRef<{ id: string; startMin: number; origEnd: number; y0: number } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // HTML5 DnDのdragover中はdataTransferが読めないため、ドラッグ中ブロックの長さをここに保持
  const dragDurationRef = useRef<number | null>(null);
  // 置いてある予定を掴んだ所が、上端から何分下か(マウスのドラッグ用)
  const dragOffsetRef = useRef(0);
  // ドロップ先プレビュー(スナップ済み開始時刻)。ドラッグ中に着地位置を可視化する
  const [dropPreview, setDropPreview] = useState<{ startMin: number; duration: number } | null>(null);
  // タッチ用カスタムドラッグの状態
  const touchDragRef = useRef<{ taskId: string; duration: number } | null>(null);
  // 長押し(またはグリップのタップ)で選んだ、置き先を待っているタスク。次のタップで置く
  const [placing, setPlacing] = useState<Placing | null>(null);
  const cancelPlacing = useCallback(() => setPlacing(null), []);
  // スマホの候補のリスト(下から開くシート)。横に流れる帯は1枚ずつしか見えず、選びにくかった
  const [trayOpen, setTrayOpen] = useState(false);
  // 未スケジュールを探す語・絞るボタン・開いた計画の見出し(#729)。PC の列とスマホの「置く物を選ぶ」で同じ物を使う
  const [trayQ, setTrayQ] = useState("");
  const [trayChip, setTrayChip] = useState<string | null>(null);
  const [openPlans, setOpenPlans] = useState<Set<string>>(() => new Set());
  useEffect(() => setOpenPlans(readOpenPlans()), []);
  const togglePlan = (g: TrayGroup) =>
    setOpenPlans((prev) => {
      const next = new Set(prev);
      if (next.has(g.key)) next.delete(g.key);
      else next.add(g.key);
      saveOpenPlans(next);
      return next;
    });
  const isGroupOpen = (g: TrayGroup) => g.kind !== "plan" || openPlans.has(g.key);
  // 「空きに詰める」(#346)。選んだ範囲(分)と、下書きから外した候補。開いている間、下書きを薄く出す
  // first は先に置く物(今日の3つの「時間に置く」から来た時。#730)
  const [fill, setFill] = useState<{ from: number; to: number; skip: string[]; first?: string[] } | null>(null);
  // マウスの端末だけ HTML5 のドラッグを使う(指では長押しが端末のドラッグやメニューに取られる)
  const finePointer = useFinePointer();
  // 空いた所を押すと、その時刻から1時間の枠で新しいタスクを書く(週の表示と同じ。#1624)。スマホは追加の画面を開く
  const newBlock = useNewBlockDraft();
  const dayLabels = useDayLabels(date, date);
  const weather = useWeather();
  // 横のスワイプで前後の日へめくる(予定を運んでいる間・伸縮の間はめくらない)
  const swipe = useSwipeNav(
    () => setDate(shiftDate(date, -1)),
    () => setDate(shiftDate(date, 1)),
    () => swipeBusy() || !!resizeRef.current || !!touchDragRef.current
  );
  // 指で運んでいる間の、指の上の見出し(指の下の置き先は見えない)
  const [ghost, setGhost] = useState<Ghost | null>(null);
  // ドラッグ移動・リサイズの直後に発火するclickでモーダルが開かないよう抑制する
  const suppressClickRef = useRef(false);
  const armSuppressClick = () => {
    suppressClickRef.current = true;
    setTimeout(() => {
      suppressClickRef.current = false;
    }, 200);
  };
  // 長押しは指を離すまでの長さが決まらないので、次の click 1回だけを抑える
  const holdSuppressClick = () => {
    suppressClickRef.current = true;
  };
  const takeSuppressedClick = () => {
    const was = suppressClickRef.current;
    suppressClickRef.current = false;
    return was;
  };
  /** 指の位置の置き先(15分刻み)。掴んだ所の分(offsetMin)を引く。時間の格子の外なら null */
  const slotAt = (x: number, y: number, duration: number, offsetMin = 0): number | null => {
    const body = bodyRef.current;
    if (!body) return null;
    const rect = body.getBoundingClientRect();
    const scroller = scrollRef.current?.getBoundingClientRect();
    const inside = x >= rect.left && x <= rect.right && y >= Math.max(rect.top, scroller?.top ?? -Infinity) && y <= Math.min(rect.bottom, scroller?.bottom ?? Infinity);
    if (!inside) return null;
    return roundToSlot(DAY_START_HOUR * 60 + (y - rect.top) / PX_PER_MIN - offsetMin, SNAP_MIN, duration);
  };
  /** 指で運ぶ。置いてある予定(grabbed)は掴んだ所を指の下に保ち、運んだ分だけ動かす */
  const fingerDrag = (taskId: string, title: string, duration: number, grabbed = false): FingerDrag => {
    let offsetMin = 0;
    return {
      title,
      grab: grabbed ? (px) => (offsetMin = px / PX_PER_MIN) : undefined,
      target: (x, y) => {
        const startMin = slotAt(x, y, duration, offsetMin);
        setDropPreview(startMin === null ? null : { startMin, duration });
        return startMin === null ? null : `${formatTime(startMin)}–${formatTime(Math.min(startMin + duration, DAY_END_HOUR * 60))}`;
      },
      drop: (x, y) => {
        const startMin = slotAt(x, y, duration, offsetMin);
        if (startMin === null) return; // 格子の外で離したら、タップで置く待ちのまま
        setPlacing(null);
        void patchBlock(taskId, startMin, duration);
      },
      scrollEl: () => scrollRef.current,
      setGhost,
      end: (moved) => {
        setDropPreview(null);
        // 指を動かして離した時は click が来ないので、抑えを解く(次のタップを食べない)
        if (moved) suppressClickRef.current = false;
      },
    };
  };

  // 繰り返しの先の回(#473)。この日に来る、まだ作られていない回を点線で出す
  const [projected, setProjected] = useState<ProjectedRecurrence[]>([]);
  // 1か月の下書き(#1228)。タスクを読み直すたびに、変わっていれば組み直す
  const { plan, refresh: refreshPlan, drop: dropPlan } = useMonthPlan();
  // 圏外では保存済みの結果を出す。保存が無ければ「未取得」と出す
  // (以前は fetch の失敗を受けず、圏外で開くと「読み込み中…」のまま固まった)
  const [offlineEmpty, setOfflineEmpty] = useState(false);
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const mySeq = ++loadSeq.current;
    const result = await fetchTasksCached(`/api/tasks?view=timeline&date=${date}`);
    if (mySeq !== loadSeq.current) return;
    if (result.status === 401) {
      router.push("/login");
      return;
    }
    if (result.tasks) {
      setTasks(result.tasks);
      setProjected(result.projected ?? []);
      setOfflineEmpty(false);
      if (!result.offline) refreshPlan(tasksSig(result.tasks));
    } else if (result.offline) {
      setOfflineEmpty(true);
    }
  }, [date, router, refreshPlan]);

  // 送信待ちの更新が増減したら表示に重ね直す(動かした予定がその場で動いて見えるように)
  const [, setQueueVersion] = useState(0);
  useEffect(() => {
    load();
    const onRefresh = () => load();
    const onQueue = () => setQueueVersion((v) => v + 1);
    window.addEventListener(REFRESH_EVENT, onRefresh);
    window.addEventListener(QUEUE_EVENT, onQueue);
    // つながったら次の見回り(15秒)を待たずに読み直す
    window.addEventListener("online", onRefresh);
    return () => {
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      window.removeEventListener(QUEUE_EVENT, onQueue);
      window.removeEventListener("online", onRefresh);
    };
  }, [load]);

  usePolling(load);

  // 枠の外から縦に払った指も、枠の送りに使う(#652 の続き。週の表示と同じ)。iPad の大きさでも(#992)
  useOutsidePan(scrollRef, { wide: true });

  // スマホでは、時刻の枠を画面の残りの高さにぴったり合わせ、画面(ページ)を動かさない(#370)。
  // 高さを決め打ち(画面 - 280px)にしていたため、上に天気・注記・型・「今日の始め」が並ぶと画面ごと動き、
  // 日付と「置く物を選ぶ」の行がスクロールで上へ流れ、時刻だけを動かせなかった。
  // 枠の上端の位置を測って CSS に渡し(--tl-top)、上の物の高さが変わったら測り直す。
  // PC と iPad でも同じ値を使う(#992)。右の未スケジュールの列も、上端を測って渡す(--tray-top)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const put = (target: HTMLElement, name: string) => {
      const top = `${Math.round(target.getBoundingClientRect().top + window.scrollY)}px`;
      if (target.style.getPropertyValue(name) !== top) target.style.setProperty(name, top);
    };
    const fit = () => {
      put(el, "--tl-top");
      // 列は読み込みの後に出るので、毎回探す
      const tray = el.closest(".timeline-pane")?.querySelector<HTMLElement>(".unscheduled-tray");
      if (tray) put(tray, "--tray-top");
    };
    fit();
    const ro = new ResizeObserver(fit);
    const inner = el.closest(".content-inner");
    if (inner) ro.observe(inner);
    window.addEventListener("resize", fit);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, []);

  // 0時始まりの全日グリッドを、初期表示では朝の時間帯に合わせておく
  // (初回ロード中はDOMがまだ無いので、読み込み完了も発火条件に含める)
  const loaded = tasks !== null;
  useEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollHeight > el.clientHeight) {
      // 今日は今の時刻を上から1/3に置く(夜に開くと、毎回朝6時から送っていた)
      const now = new Date();
      el.scrollTop =
        date === todayLocal()
          ? Math.max(0, (now.getHours() * 60 + now.getMinutes() - DAY_START_HOUR * 60) * PX_PER_MIN - el.clientHeight / 3)
          : INITIAL_SCROLL_HOUR * 60 * PX_PER_MIN - 6;
    }
  }, [date, loaded]);

  // 送信待ちの列に積み、「取り消す」付きのトーストを出す(taskActions.changeBlock)。
  // 以前は直接送り、× の押し損ねで時刻が黙って消え、圏外では黙って元に戻った
  const patchBlock = (taskId: string, startMin: number | null, durationMin: number) => {
    const task = tasks?.find((t) => t.id === taskId);
    if (!task) return;
    if (startMin === null) {
      void changeBlock(task, null, null);
      return;
    }
    const start = toLocalDatetime(date, startMin);
    const end = toLocalDatetime(date, Math.min(startMin + durationMin, DAY_END_HOUR * 60));
    if (start === task.timeBlockStart && end === task.timeBlockEnd) return;
    void changeBlock(task, start, end);
  };

  // 下端のつまみで長さを変える。マウスでも指でも動く(以前はマウスだけだった)
  // 指では 200ms 止めてから伸縮を始める。その前に動いたら何もしない
  // (スクロールのつもりで下端に触れた指で、長さと見積もりが書き換わっていた)
  const startResize = (e: React.PointerEvent, taskId: string, startMin: number, endMin: number) => {
    e.preventDefault();
    e.stopPropagation();
    const touch = e.pointerType !== "mouse";
    const x0 = e.clientX;
    let armed = !touch;
    resizeRef.current = { id: taskId, startMin, origEnd: endMin, y0: e.clientY };
    const holdTimer = touch
      ? setTimeout(() => {
          armed = true;
          if (resizeRef.current) setPreview({ id: taskId, endMin });
        }, 200)
      : null;
    const onMove = (ev: PointerEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      if (!armed) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - r.y0) > 6) {
          if (holdTimer) clearTimeout(holdTimer);
          resizeRef.current = null;
        }
        return;
      }
      const endMinNew = resizedEnd({ startMin: r.startMin, origEnd: r.origEnd, dy: ev.clientY - r.y0, pxPerMin: PX_PER_MIN, dayEnd: DAY_END_HOUR * 60 });
      setPreview({ id: r.id, endMin: endMinNew });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (holdTimer) clearTimeout(holdTimer);
      const r = resizeRef.current;
      resizeRef.current = null;
      armSuppressClick();
      if (!r || !armed) return;
      const endMinNew = resizedEnd({ startMin: r.startMin, origEnd: r.origEnd, dy: ev.clientY - r.y0, pxPerMin: PX_PER_MIN, dayEnd: DAY_END_HOUR * 60 });
      setPreview(null);
      if (endMinNew !== r.origEnd) {
        patchBlock(r.id, r.startMin, endMinNew - r.startMin);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  // 置いてある予定を動かす時は、掴んだ所が上端から何分下か(offsetMin)を引く。
  // 引かないと上端が指の位置へ飛び、15分だけ動かしたつもりが45分動いた
  // 長さを保って丸める(日の終わりに置くと、開始が 23:45 で止まって長さが 15分に縮んでいた)
  const snapFromClientY = (clientY: number, offsetMin: number, duration: number): number | null => {
    if (!bodyRef.current) return null;
    const rect = bodyRef.current.getBoundingClientRect();
    const rawMin = DAY_START_HOUR * 60 + (clientY - rect.top) / PX_PER_MIN - offsetMin;
    return Math.max(DAY_START_HOUR * 60, roundToSlot(rawMin, SNAP_MIN, duration));
  };

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    const duration = dragDurationRef.current ?? DEFAULT_DURATION_MIN;
    const startMin = snapFromClientY(e.clientY, dragOffsetRef.current, duration);
    if (startMin !== null) {
      setDropPreview((prev) =>
        prev?.startMin === startMin && prev?.duration === duration
          ? prev
          : { startMin, duration }
      );
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const taskId = e.dataTransfer.getData("taskId");
    const duration = dragDurationRef.current ?? DEFAULT_DURATION_MIN;
    dragDurationRef.current = null;
    const startMin = snapFromClientY(e.clientY, dragOffsetRef.current, duration);
    dragOffsetRef.current = 0;
    setDropPreview(null);
    if (!taskId || startMin === null) return;
    patchBlock(taskId, startMin, duration);
  };

  // タッチ端末用: グリップを掴んでのポインタドラッグ(プレビュー付き・指の位置に確実に落ちる)。
  // 8px以上動くまでは「タップ」とみなし、何も書き込まない(誤タップでの暴発防止)
  // グリップをタップしただけなら、そのタスクを「置き先待ち」にする(次に時刻をタップして置く)。
  // 指を枠の上下の端に寄せている間は、枠を自動で送る(見えていない時刻へも運べる)
  const startTouchDrag = (e: React.PointerEvent, task: ApiTask, duration: number) => {
    if (e.pointerType === "mouse") return; // マウスはHTML5 DnDに任せる
    e.stopPropagation();
    const taskId = task.id;
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    let lastY = startY;
    // 置いてある予定のグリップなら、掴んだ所が上端から何分下かを保つ(候補カードは上端を指に合わせる)
    const host = (e.currentTarget as HTMLElement).closest(".time-block");
    const offsetMin = host ? (startY - host.getBoundingClientRect().top) / PX_PER_MIN : 0;
    touchDragRef.current = { taskId, duration };
    const showPreview = () => {
      const startMin = snapFromClientY(lastY, offsetMin, duration);
      const d = touchDragRef.current;
      if (startMin !== null && d) {
        setDropPreview({ startMin, duration: d.duration });
        setGhost({ x: startX, y: lastY, title: task.title, label: `${formatTime(startMin)}–${formatTime(Math.min(startMin + d.duration, DAY_END_HOUR * 60))}` });
      }
    };
    const stopScroll = startEdgeScroll(
      () => scrollRef.current,
      () => (started ? lastY : null),
      showPreview
    );
    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 8) return;
        started = true;
      }
      ev.preventDefault();
      lastY = ev.clientY;
      showPreview();
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      stopScroll();
      const d = touchDragRef.current;
      touchDragRef.current = null;
      setDropPreview(null);
      setGhost(null);
      if (!started) {
        // タップだけならデータは変えず、置き先待ちにする
        setPlacing({ taskId, title: task.title, duration });
        return;
      }
      armSuppressClick();
      const startMin = snapFromClientY(ev.clientY, offsetMin, duration);
      if (d && startMin !== null) patchBlock(d.taskId, startMin, d.duration);
    };
    const onCancel = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      stopScroll();
      touchDragRef.current = null;
      setGhost(null);
      setDropPreview(null);
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  // 読み込み中・未取得の間も見出しとスワイプの枠は描く(枠ごと消すと、めくる指を受けられなかった)
  const loadingNote =
    tasks === null ? (offlineEmpty ? "オフラインのため未取得です。接続すると読み直します" : "読み込み中…") : null;

  // 送信待ちの更新も重ねて見せる(圏外で動かした予定が、送るまで元の位置に戻って見えていた)
  const shown = applyQueued(tasks ?? []);
  // 繰り返しの先の回は、時刻があれば格子に、無ければ終日の行に点線で出す。候補・空きに詰めるには入れない
  const ghosts = projectedTasks(projected);
  const blocked = [...shown, ...ghosts.tasks].filter((t) => t.timeBlockStart?.startsWith(date));
  // 別の日に時刻がある物も候補に出す(予定日だけ動いて時刻が元の日に残ると、どこにも出なかった)
  // 候補は「締切超過 → この日の物 → 作業中 → そのほか」の順に並べ、サイドバーの担当の絞り込みも効かせる
  // (起票順で、今日やる物が25件中23番目に埋もれていた)
  const assignee = readAssignee();
  const rankOf = (t: ApiTask) =>
    t.dueDate && t.dueDate < date
      ? 0
      : t.scheduledDate === date || t.dueDate === date || (date === todayLocal() && !!t.scheduledDate && t.scheduledDate < date)
        ? 1
        : t.status === "doing"
          ? 2
          : 3;
  const unscheduled = shown
    .filter((t) => !t.timeBlockStart?.startsWith(date) && t.status !== "archived")
    .filter((t) => assignee === "all" || t.assigneeType === assignee)
    .map((t) => ({ t, rank: rankOf(t) }))
    .sort((a, b) => a.rank - b.rank || (a.t.priority ?? 9) - (b.t.priority ?? 9))
    .map(({ t }) => t);
  // 探す・絞る・まとまりに分ける(#729)。絞っている間は計画の見出しを作らず、当たった物をすべて開いて出す
  const chips = trayChips(unscheduled);
  // 選んでいたボタンが無くなった時(置いて件数が減った等)は、絞らない
  const activeChip = trayChip && chips.some((c) => c.key === trayChip) ? trayChip : null;
  const filtering = !!trayQ.trim() || !!activeChip;
  const trayHits = unscheduled.filter((t) => matchesTray(t, trayQ, activeChip));
  const groups = trayGroups(trayHits, rankOf, TRAY_GROUPS, filtering);
  const trayFilters = (inputClass: string) => (
    <TrayFilters chips={chips} q={trayQ} onQ={setTrayQ} chip={activeChip} onChip={setTrayChip} inputClass={inputClass} />
  );
  const blocks = layoutBlocks(blocked);
  // 時刻の無い物(この日の予定日・締切)。格子の上の「終日」の行に出す(週の画面の終日の行と同じ決まり。#451)
  const allDay = datedOn([...shown, ...ghosts.tasks], date).filter((it) => it.task.status !== "done" && it.task.status !== "archived");
  // 「空きに詰める」の下書き。置いてある予定は避け、締切の近い物 → その日の予定 → 優先度の順に並べる(lib/fillGaps.ts)
  const today = todayLocal();
  const fillCands = fill ? fillOrder(shown.filter((t) => fillable(t, date, today) && !fill.skip.includes(t.id)), date, today) : [];
  const fillFirst = fill?.first ?? [];
  const draft = fill
    ? planFill(
        // 今日の3つ(#730)から来た時は、3つを先に並べる
        [...fillFirst.map((id) => fillCands.find((t) => t.id === id)).filter((t): t is (typeof fillCands)[number] => !!t), ...fillCands.filter((t) => !fillFirst.includes(t.id))],
        busyOf(shown, date),
        fill.from,
        fill.to
      )
    : [];
  const openFill = (first: string[] = []) => {
    const now = new Date();
    const nowMin = Math.ceil((now.getHours() * 60 + now.getMinutes()) / SNAP_MIN) * SNAP_MIN;
    const from = date === today ? Math.min(nowMin, DAY_END_HOUR * 60 - SNAP_MIN) : FILL_DAY_START_MIN;
    setPlacing(null);
    setFill({ from, to: Math.min(from + FILL_SPAN_MIN, DAY_END_HOUR * 60), skip: [], first });
    // 範囲の始まりが見える所まで送る
    const el = scrollRef.current;
    if (el) el.scrollTop = Math.max(0, (from - DAY_START_HOUR * 60) * PX_PER_MIN - 40);
  };
  // 今日の3つの「時間に置く」(/timeline?fill=ID,ID,ID。#730)から来た時は、3つを先にして空きに詰めるを開く
  const fillAsked = useRef(false);
  useEffect(() => {
    if (fillAsked.current) return;
    const q = new URLSearchParams(window.location.search).get("fill");
    if (q === null || date !== todayLocal()) return;
    fillAsked.current = true;
    openFill(q.split(",").filter(Boolean));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);
  const confirmFill = () => {
    const items = draft.map(({ task, startMin, endMin }) => ({
      task,
      start: toLocalDatetime(date, startMin),
      end: toLocalDatetime(date, Math.min(endMin, DAY_END_HOUR * 60)),
    }));
    setFill(null);
    void placeBlocks(items);
  };
  // 1か月の下書き(#1228)。「空きに詰める」を開いている間は出さない(2つの下書きが重なる)。過ぎた日には出さない。
  // 今日から先に時刻のある物(確定して送信待ちの物を含む)の下書きは出さない(台帳へ届く前に組み直すと、置いた予定と重なった)
  const placed = new Set(shown.filter((t) => (t.timeBlockStart?.slice(0, 10) ?? "") >= today).map((t) => t.id));
  const planDrafts = !fill && date >= today ? (plan?.drafts ?? []).filter((d) => d.date === date && !placed.has(d.taskId)) : [];
  const openById = async (id: string) => {
    const task = await taskById(shown, id);
    if (task) onEdit(task);
  };
  // その日の下書きを、まとめて時刻に置く。置き方と「取り消す」は「空きに詰める」と同じ(placeBlocks)
  const confirmPlan = async () => {
    const list = planDrafts;
    const found = await Promise.all(list.map((d) => taskById(shown, d.taskId)));
    const items = list.flatMap((d, i) => {
      const task = found[i];
      return task ? [{ task, start: toLocalDatetime(date, d.startMin), end: toLocalDatetime(date, Math.min(d.endMin, DAY_END_HOUR * 60)) }] : [];
    });
    dropPlan(date, items.map((it) => it.task.id));
    void placeBlocks(items);
  };
  const totalHeight = (DAY_END_HOUR - DAY_START_HOUR) * 60 * PX_PER_MIN;
  const hours = Array.from(
    { length: DAY_END_HOUR - DAY_START_HOUR },
    (_, i) => DAY_START_HOUR + i
  );

  return (
    <div className="timeline-pane">
      <div className="timeline-main" ref={swipe.ref}>
        <div className="timeline-pane-head">
          {/* 前後の日へはスワイプでもめくれる。スマホでは ◀ ▶ を出さず、「今日」は今日以外を見ている時だけ出す */}
          <div className="date-nav">
            <button className="btn small date-step" aria-label="前の日" onClick={() => setDate(shiftDate(date, -1))}>
              ◀
            </button>
            {date !== todayLocal() && (
              <button className="btn small date-today" onClick={() => setDate(todayLocal())}>
                今日
              </button>
            )}
            <button className="btn small date-step" aria-label="次の日" onClick={() => setDate(shiftDate(date, 1))}>
              ▶
            </button>
            <span className={`date-label ${isHoliday(dayLabels.get(date)) ? "holiday" : ""}`}>
              {fmtLong(date)}({WEEKDAY_JA[new Date(`${date}T00:00:00`).getDay()]})
            </span>
          </div>
          {/* スマホ: 候補は縦のリストで選ぶ(押すと置く時刻を選ぶ状態になる) */}
          <button type="button" className="tray-open" onClick={() => setTrayOpen(true)}>
            📥 置く物を選ぶ
            <span className="nav-count">{unscheduled.length}</span>
          </button>
          {/* 1か月の下書き(#1228)。その日の分を、まとめて時刻に置く */}
          {planDrafts.length > 0 && (
            <button type="button" className="btn small plan-confirm" onClick={() => void confirmPlan()}>
              下書きを確定({planDrafts.length}件)
            </button>
          )}
          {/* 空いている時間を選び、候補を下書きで並べる(過ぎた日は組まない。#346) */}
          {date >= today && !fill && (
            <button type="button" className="btn small fill-open" onClick={() => openFill()}>
              空きに詰める
            </button>
          )}
          {/* その日の天気(今日から7日先まで。#330) */}
          <WeatherLine w={weather.get(date)} />
          {/* その日がどういう日か(祝日と、幼稚園の振替休日などの注記) */}
          <DayNotesEditor date={date} labels={dayLabels.get(date)} />
        </div>

        {fill && (
          <div className="fill-bar" role="group" aria-label="空きに詰める">
            <div className="fill-range">
              <label>
                <span>始まり</span>
                <input
                  type="time"
                  step={SNAP_MIN * 60}
                  value={timeValue(fill.from)}
                  onChange={(e) => {
                    const v = parseTime(e.target.value, false);
                    if (v !== null) setFill({ ...fill, from: v });
                  }}
                />
              </label>
              <span aria-hidden>〜</span>
              <label>
                <span>終わり</span>
                <input
                  type="time"
                  step={SNAP_MIN * 60}
                  value={timeValue(fill.to)}
                  onChange={(e) => {
                    const v = parseTime(e.target.value, true);
                    if (v !== null) setFill({ ...fill, to: v });
                  }}
                />
              </label>
            </div>
            <div className="fill-sum" role="status">
              {fill.to <= fill.from
                ? "終わりを始まりより後にしてください"
                : draft.length === 0
                  ? "この範囲に入る候補はありません"
                  : `${draft.length}件・計${draft.reduce((n, d) => n + d.endMin - d.startMin, 0)}分を下書きにしました`}
            </div>
            <div className="fill-actions">
              <button type="button" className="btn primary" disabled={draft.length === 0} onClick={confirmFill}>
                確定{draft.length > 0 ? `(${draft.length}件)` : ""}
              </button>
              <button type="button" className="btn ghost" onClick={() => setFill(null)}>
                やめる
              </button>
            </div>
            <p className="fill-hint">点線の予定は下書きです。押すと外し、次の候補を詰めます</p>
          </div>
        )}
        {loadingNote && <div className="empty timeline-loading">{loadingNote}</div>}
        {placing && !ghost && <PlaceBanner placing={placing} onCancel={cancelPlacing} />}
        {ghost && <DragGhost ghost={ghost} />}
        {allDay.length > 0 && (
          <div className="timeline-allday" role="group" aria-label="この日の時刻なしの予定">
            {/* 予定日の行と締切の行に分け、札には相手の日付を添える(同じ件が別の日の終日に2回出て、どちらが本体か分からなかった。#454) */}
            {ALLDAY_ROWS.map(({ kind, label, name }) => {
              const items = allDay.filter((it) => it.kind === kind);
              if (items.length === 0) return null;
              return (
                <div key={kind} className={`timeline-allday-row cal-row-${kind}`} role="group" aria-label={name}>
                  <span className="timeline-allday-label">{label}</span>
                  {items.map(({ task }) => {
                    // 繰り返しの先の回(#473)。点線の札で出し、運べない。押すと今開いている回を開く
                    if (isProjected(task)) {
                      const src = ghosts.source.get(task.id) ?? task;
                      return (
                        <button
                          key={task.id}
                          type="button"
                          className={`cal-chip cal-kind-${kind} projected`}
                          title={`${task.title}(繰り返しの先の回。${task.recur ? recurLabel(task.recur) : ""}。今の回を完了にすると作られる)`}
                          onClick={() => onEdit(src)}
                        >
                          <span className="cal-chip-title">↻ {task.title}</span>
                        </button>
                      );
                    }
                    const place = placeOf(task);
                    const pair = pairOf(task, kind, date);
                    // 掴んで時間の格子に落とすと、この日の時間枠になる(#472。週の画面の終日の札と同じ)。
                    // マウスはドラッグ、指は長押しで運ぶか、長押しの後に時刻を押す
                    const duration = Math.min(task.estimateMin || DEFAULT_DURATION_MIN, DAY_END_HOUR * 60);
                    const name = pair ? `${task.title}(${pair.text})` : task.title;
                    return (
                      <button
                        key={task.id}
                        type="button"
                        className={`cal-chip cal-kind-${kind} st-${place} ${placing?.taskId === task.id ? "placing-src" : ""}`}
                        style={kind === "due" ? undefined : { borderLeftColor: (STATUS_DOT[place] ?? STATUS_DOT.todo).color }}
                        title={`${name}(時間の格子へドラッグすると時間枠に置く)`}
                        draggable={finePointer}
                        {...longPressHandlers(
                          () => setPlacing({ taskId: task.id, title: task.title, duration }),
                          holdSuppressClick,
                          fingerDrag(task.id, task.title, duration)
                        )}
                        onDragStart={(e) => {
                          e.dataTransfer.setData("taskId", task.id);
                          dragDurationRef.current = duration;
                          dragOffsetRef.current = 0;
                        }}
                        onDragEnd={() => {
                          dragDurationRef.current = null;
                          armSuppressClick();
                        }}
                        onClick={() => {
                          if (!takeSuppressedClick()) onEdit(task);
                        }}
                      >
                        <span className="cal-st" title={STATUS_LABELS[place] ?? place}>
                          <StatusIcon status={place} size={10} />
                        </span>
                        <TodayNoBadge task={task} day={todayDay} />
                        <span className="cal-chip-title">{task.title}</span>
                        {pair && <span className={`cal-chip-pair ${pair.late ? "late" : ""}`}>{pair.text}</span>}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
        <div className="timeline-scroll" ref={scrollRef}>
        <div
          key={swipe.slideKey}
          className={`timeline-body ${placing ? "placing" : ""} ${swipe.slideClass}`}
          ref={bodyRef}
          // 置き先待ちの間は、枠のどこを押しても(既にある予定の上でも)その時刻に置く
          onClickCapture={(e) => {
            if (!placing || !bodyRef.current) return;
            e.stopPropagation();
            // 長押しを離した時の click は、置く操作に数えない
            if (takeSuppressedClick()) return;
            const rect = bodyRef.current.getBoundingClientRect();
            const raw = DAY_START_HOUR * 60 + (e.clientY - rect.top) / PX_PER_MIN;
            const p = placing;
            setPlacing(null);
            // 置き先待ちの元の予定そのものを押したら、置かずにやめる(開くつもりのタップで予定が動いた)
            const own = (e.target as HTMLElement).closest(".time-block.placing-src");
            if (own) return;
            void patchBlock(p.taskId, floorToSlot(raw, SNAP_MIN, p.duration), p.duration);
          }}
          // 空いた所を押したら、その時刻から新しいタスクを書く(週の表示と同じ。#1624)。
          // PC はその場に書く欄を開く。スマホは、その時刻を入れた追加の画面を開く(重なる予定が見える)
          onClick={(e) => {
            if (!bodyRef.current || (e.target as HTMLElement).closest(".time-block, .cal-draft")) return;
            if (takeSuppressedClick()) return;
            const rect = bodyRef.current.getBoundingClientRect();
            const startMin = newBlockStart(DAY_START_HOUR * 60 + (e.clientY - rect.top) / PX_PER_MIN);
            if (isPhoneWidth()) {
              window.dispatchEvent(new CustomEvent(QUICKADD_AT_EVENT, { detail: { date, startMin } }));
              return;
            }
            // 「空きに詰める」の範囲を決めている間は、開かない(範囲の外を押して書く欄が開くと、どちらの操作か分からない)
            if (fill) return;
            newBlock.open(date, startMin);
          }}
          style={{ height: totalHeight }}
          onDragOver={onDragOver}
          onDragLeave={() => setDropPreview(null)}
          onDrop={onDrop}
        >
          <FrameBands settings={frameSettings} date={date} pxPerMin={PX_PER_MIN} startHour={DAY_START_HOUR} />
          {/* 今の時刻の線(今日だけ) */}
          {date === todayLocal() && <NowLine />}
          {hours.map((hour) => (
            <div
              key={hour}
              className="hour-line"
              style={{ top: (hour - DAY_START_HOUR) * 60 * PX_PER_MIN }}
            >
              <span className="hour-label">{hour}:00</span>
            </div>
          ))}
          {dropPreview && (
            <div
              className="drop-preview"
              style={{
                top: (dropPreview.startMin - DAY_START_HOUR * 60) * PX_PER_MIN,
                height: Math.max(dropPreview.duration * PX_PER_MIN, 16),
              }}
            >
              <span className="drop-preview-label">
                {formatTime(dropPreview.startMin)}–{formatTime(dropPreview.startMin + dropPreview.duration)}
              </span>
            </div>
          )}
          {newBlock.at && (
            <NewBlockDraftForm
              d={newBlock}
              className="tl-draft"
              style={{ top: (newBlock.at.startMin - DAY_START_HOUR * 60) * PX_PER_MIN, minHeight: NEW_BLOCK_MIN * PX_PER_MIN }}
            />
          )}
          {/* 「空きに詰める」の範囲と下書き。下書きは置いてある予定と重ならないので、幅いっぱいに出す */}
          {fill && fill.to > fill.from && (
            <div
              className="fill-band"
              style={{ top: (fill.from - DAY_START_HOUR * 60) * PX_PER_MIN, height: (fill.to - fill.from) * PX_PER_MIN }}
              aria-hidden
            />
          )}
          {draft.map(({ task, startMin, endMin }) => (
            <div
              key={`draft-${task.id}`}
              className={`time-block draft ${endMin - startMin < (finePointer ? 45 : 75) ? "compact" : ""}`}
              style={{
                top: (startMin - DAY_START_HOUR * 60) * PX_PER_MIN,
                height: Math.max((endMin - startMin) * PX_PER_MIN, 20),
                left: "46px",
                width: `calc(100% - 56px${bandGap})`,
              }}
              role="button"
              tabIndex={0}
              aria-label={`下書き ${formatTime(startMin)}–${formatTime(endMin)} ${task.title}。押すと外す`}
              onClick={(e) => {
                e.stopPropagation();
                setFill({ ...fill!, skip: [...fill!.skip, task.id] });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setFill({ ...fill!, skip: [...fill!.skip, task.id] });
                }
              }}
            >
              <div className="block-row">
                <div className="block-title">
                  {task.seq !== null && <span className="task-id">#{task.seq}</span>} {task.title}
                </div>
                {startMin % 60 !== 0 && <span className="block-at">{formatTime(startMin)}</span>}
                <span className="draft-x" aria-hidden>
                  外す
                </span>
              </div>
            </div>
          ))}
          {/* 1か月の下書き(#1228)。点線で薄く出す。押すとタスクを開く。置いてある予定とは重ならないので、幅いっぱいに出す */}
          {planDrafts.map((d) => (
            <div
              key={`plan-${d.taskId}`}
              className={`time-block plan-draft ${d.endMin - d.startMin < (finePointer ? 45 : 75) ? "compact" : ""}`}
              style={{
                top: (d.startMin - DAY_START_HOUR * 60) * PX_PER_MIN,
                height: Math.max((d.endMin - d.startMin) * PX_PER_MIN, 20),
                left: "46px",
                width: `calc(100% - 56px${bandGap})`,
              }}
              title={`${formatTime(d.startMin)}–${formatTime(d.endMin)} ${d.title}(下書き。確定するまで、タスクは変わりません)`}
              role="button"
              tabIndex={0}
              aria-label={`下書き ${formatTime(d.startMin)}–${formatTime(d.endMin)} ${d.title}(${whyLabel(d.why, d)})`}
              onClick={(e) => {
                e.stopPropagation();
                void openById(d.taskId);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void openById(d.taskId);
                }
              }}
            >
              <div className="block-row">
                <div className="block-title">
                  {d.seq !== null && <span className="task-id">#{d.seq}</span>} {d.title}
                </div>
                {d.startMin % 60 !== 0 && <span className="block-at">{formatTime(d.startMin)}</span>}
                <span className="plan-draft-tag">下書き・{whyLabel(d.why, d)}</span>
              </div>
            </div>
          ))}
          {blocks.map(({ task, startMin, endMin, lane, lanes }) => {
            // 繰り返しの先の回(#473)。点線の枠で出し、運べない。押すと今開いている回を開く
            if (isProjected(task)) {
              const src = ghosts.source.get(task.id) ?? task;
              return (
                <div
                  key={task.id}
                  className="time-block projected"
                  title={`${formatTime(startMin)}–${formatTime(endMin)} ${task.title}(繰り返しの先の回。今の回を完了にすると作られる)`}
                  style={{
                    top: (startMin - DAY_START_HOUR * 60) * PX_PER_MIN,
                    height: Math.max((endMin - startMin) * PX_PER_MIN, 20),
                    left: `calc(46px + ${lanesArea} * ${lane / lanes})`,
                    width: `calc(${lanesArea} * ${1 / lanes} - 4px)`,
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label={`繰り返しの先の回 ${formatTime(startMin)}–${formatTime(endMin)} ${task.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit(src);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onEdit(src);
                  }}
                >
                  <div className="block-row">
                    <div className="block-title">
                      ↻ {task.title}
                    </div>
                    {startMin % 60 !== 0 && <span className="block-at">{formatTime(startMin)}</span>}
                  </div>
                </div>
              );
            }
            const effEnd = preview?.id === task.id ? preview.endMin : endMin;
            const top = (startMin - DAY_START_HOUR * 60) * PX_PER_MIN;
            const height = Math.max((effEnd - startMin) * PX_PER_MIN, 20);
            const width = 100 / lanes;
            // 進み具合は形(○ ◐ ✓)と色で出す。Todo と Doing は同じ青なので、Doing は中を濃く塗る
            const place = placeOf(task);
            const color = (STATUS_DOT[place] ?? STATUS_DOT.todo).color;
            const struck = task.status === "done" || task.status === "archived";
            // 指の端末では時刻の行が高いので、75分未満(高さ 60px 未満)は時刻と題名を1行にする
            // (45〜60分の予定の題名が枠の外へ切れて読めなかった)
            const compact = effEnd - startMin < (finePointer ? 45 : 75);
            return (
              <div
                key={task.id}
                className={`time-block st-${place} ${struck ? "struck" : ""} ${compact ? "compact" : ""} ${placing?.taskId === task.id ? "placing-src" : ""}`}
                title={`${formatTime(startMin)}–${formatTime(endMin)} ${task.title}`}
                style={{
                  top,
                  height,
                  left: `calc(46px + ${lanesArea} * ${(lane * width) / 100})`,
                  width: `calc(${lanesArea} * ${width / 100} - 4px)`,
                  borderLeftColor: color,
                  background: `color-mix(in srgb, ${color} ${place === "doing" ? 28 : 13}%, var(--surface))`,
                }}
                draggable={finePointer}
                {...longPressHandlers(
                  () => setPlacing({ taskId: task.id, title: task.title, duration: effEnd - startMin }),
                  holdSuppressClick,
                  fingerDrag(task.id, task.title, effEnd - startMin, true)
                )}
                onDragStart={(e) => {
                  e.dataTransfer.setData("taskId", task.id);
                  dragDurationRef.current = endMin - startMin;
                  dragOffsetRef.current = (e.clientY - e.currentTarget.getBoundingClientRect().top) / PX_PER_MIN;
                }}
                onDragEnd={() => {
                  dragDurationRef.current = null;
                  armSuppressClick();
                }}
                onClick={() => {
                  if (!takeSuppressedClick()) onEdit(task);
                }}
                // キーボードだけでも開ける・動かせる(Enter で開く、↑↓ で15分ずつ動かす。取り消しはトースト)
                role="button"
                tabIndex={0}
                aria-label={`${formatTime(startMin)}–${formatTime(effEnd)} ${task.title}`}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onEdit(task);
                  } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                    e.preventDefault();
                    const dur = effEnd - startMin;
                    const next = Math.max(0, Math.min(startMin + (e.key === "ArrowUp" ? -SNAP_MIN : SNAP_MIN), DAY_END_HOUR * 60 - dur));
                    if (next !== startMin) patchBlock(task.id, next, dur);
                  }
                }}
              >
                {/* 時刻は格子の位置で分かるので、行には出さない。正時でない始まり(17:15 など)だけ小さく添える */}
                <div className="block-row">
                  <span
                    className="drag-grip"
                    title="ドラッグして移動"
                    onPointerDown={(e) => startTouchDrag(e, task, effEnd - startMin)}
                    onClick={(e) => e.stopPropagation()}
                  >
                    ⠿
                  </span>
                  <div className="block-title">
                    <span className="block-st" title={STATUS_LABELS[place] ?? place}>
                      <StatusIcon status={place} size={12} />
                    </span>
                    <TodayNoBadge task={task} day={todayDay} />
                    {task.seq !== null && <span className="task-id">#{task.seq}</span>} {task.title}
                  </div>
                  {startMin % 60 !== 0 && <span className="block-at">{formatTime(startMin)}</span>}
                  <button
                    className="block-remove"
                    title="配置を解除"
                    onClick={(e) => {
                      e.stopPropagation();
                      patchBlock(task.id, null, 0);
                    }}
                  >
                    ×
                  </button>
                </div>
                <div
                  className="block-resize"
                  title="下端をドラッグして時間を変更"
                  onPointerDown={(e) => startResize(e, task.id, startMin, endMin)}
                  onClick={(e) => e.stopPropagation()}
                />
              </div>
            );
          })}
          </div>
        </div>
      </div>

      {trayOpen && (
        <TraySheet
          total={unscheduled.length}
          groups={groups}
          filters={trayFilters("tray-sheet-search")}
          misses={plan?.unplaced ?? []}
          todayDay={todayDay}
          isOpen={isGroupOpen}
          onToggle={togglePlan}
          onClose={() => setTrayOpen(false)}
          onPick={(task) => {
            setTrayOpen(false);
            setPlacing({ taskId: task.id, title: task.title, duration: task.estimateMin ?? DEFAULT_DURATION_MIN });
          }}
          onOpen={(task) => {
            setTrayOpen(false);
            onEdit(task);
          }}
          onOpenMiss={(id) => {
            setTrayOpen(false);
            void openById(id);
          }}
        />
      )}
      <div className="unscheduled-tray">
        <PlanMisses items={plan?.unplaced ?? []} onOpen={(id) => void openById(id)} />
        <div className="tray-head">未スケジュール({filtering ? `${trayHits.length}/${unscheduled.length}` : unscheduled.length})</div>
        {unscheduled.length > 0 && trayFilters("tray-search")}
        {unscheduled.length === 0 && <div className="hint">この日の候補はありません</div>}
        {unscheduled.length > 0 && trayHits.length === 0 && <div className="hint">当たる物がありません</div>}
        {groups.map((g) => {
          const open = isGroupOpen(g);
          const plan = g.plan;
          return (
            <Fragment key={g.key}>
              {g.kind === "plan" ? (
                <PlanHead group={g} open={open} onToggle={() => togglePlan(g)} className="tray-group" />
              ) : (
                <div className="tray-group">{g.label}</div>
              )}
              {open &&
                g.tasks.map((task) => {
                  const struck = task.status === "done" || task.status === "archived";
                  return (
                    <div
                      key={task.id}
                      className={`tray-card ${struck ? "struck" : ""} ${placing?.taskId === task.id ? "placing-src" : ""}`}
                      draggable={finePointer}
                      {...longPressHandlers(
                        () => setPlacing({ taskId: task.id, title: task.title, duration: task.estimateMin ?? DEFAULT_DURATION_MIN }),
                        holdSuppressClick,
                        fingerDrag(task.id, task.title, task.estimateMin ?? DEFAULT_DURATION_MIN)
                      )}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("taskId", task.id);
                        dragDurationRef.current = task.estimateMin ?? DEFAULT_DURATION_MIN;
                        dragOffsetRef.current = 0;
                      }}
                      onDragEnd={() => {
                        dragDurationRef.current = null;
                        armSuppressClick();
                      }}
                      title="タイムラインにドラッグして時間を確保"
                      onClick={() => {
                        if (!takeSuppressedClick()) onEdit(task);
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && e.key === "Enter") {
                          e.preventDefault();
                          onEdit(task);
                        }
                      }}
                    >
                      <div className="tray-card-top">
                        <span
                          className="drag-grip"
                          title="ドラッグして配置"
                          onPointerDown={(e) =>
                            startTouchDrag(e, task, task.estimateMin ?? DEFAULT_DURATION_MIN)
                          }
                          onClick={(e) => e.stopPropagation()}
                        >
                          ⠿
                        </span>
                        <StatusIcon status={task.status} size={13} />
                        <TodayNoBadge task={task} day={todayDay} />
                        {task.priority !== null && (
                          <span className="prio-chip" style={{ color: "var(--text-2)" }}>
                            P{task.priority}
                          </span>
                        )}
                        {task.seq !== null && <span className="task-id">#{task.seq}</span>}
                        {/* 自分の分が大半なので、AI担当の時だけ印を付ける */}
                        {task.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
                      </div>
                      <div className="tray-card-title">{cardTitle(task, plan)}</div>
                      {task.timeBlockStart && (
                        <div className="chip-meta tray-elsewhere" title="別の日に時刻があります">
                          📅 {Number(task.timeBlockStart.slice(5, 7))}/{Number(task.timeBlockStart.slice(8, 10))}{" "}
                          {task.timeBlockStart.slice(11, 16).replace(/^0/, "")}
                        </div>
                      )}
                      {(task.dueDate || task.scheduledDate) && (
                        <div className="tray-card-dates">
                          {task.dueDate && (
                            <span className={`meta-date due-badge${task.dueDate < today ? " overdue" : ""}`}>締切 {md(task.dueDate)}</span>
                          )}
                          {task.scheduledDate && <span className="meta-date">予定 {md(task.scheduledDate)}</span>}
                        </div>
                      )}
                      {task.estimateMin && <div className="chip-meta">{task.estimateMin}分</div>}
                    </div>
                  );
                })}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
