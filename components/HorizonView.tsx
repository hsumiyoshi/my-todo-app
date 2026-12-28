"use client";

import { inSpan } from "@/lib/span";
import { isWaitingOn } from "@/lib/place";
import AttentionBell from "./AttentionBell";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import QueuedAdds from "./QueuedAdds";
import GoalsCard from "./TodayThree";
import { TodayFlag, TodayGroup, useTodayKey } from "./TodayMark";
import { isTodayOn } from "@/lib/todayMarkRules";
import FrameCard from "./FrameCard";
import { SuggestPanel } from "./SuggestView";
import { type RunningPlan } from "./PlansStrip";
import TriagePanel from "./TriagePanel";
import NightBand from "./NightBand";
import WelcomeBack from "./WelcomeBack";
import StallCard from "./StallCard";
import EveningCard, { eveningOn } from "./EveningCard";
import { MapLink } from "./MapWindow";
import { useEvening } from "./useEvening";
import RecallCard from "./RecallCard";
import { PinStrip } from "./PinList";
import { useHomeFold } from "./useHomeFold";
import { gapTotal } from "@/lib/homeFold";
import { useRouter } from "next/navigation";
import QuickAdd, { REFRESH_EVENT } from "./QuickAdd";
import TaskModal from "./TaskModal";
import { usePolling } from "./usePolling";
import { ASSIGNEE_KEY } from "./Sidebar";
import { ClaimChip, RecurChip, WaitingLine } from "./TurnInfo";
import { BlockedChip, DigestLine, DueChip, ParentRef, RowLead, RowPrio, SchedChip, SourceRef, useCompactRow } from "./RowParts";
import {
  applyQueued,
  completeWithUndo,
  dueFollows,
  fetchTasksCached,
  moveStatus,
  patchTask,
  QUEUE_EVENT,
  rescheduleTask,
} from "./taskActions";
import { addDays, fmtShort, todayLocal, weekEnd as weekEndOf } from "./dates";
import type { ApiTask, PinnedItem } from "./types";
import { DayBadges, useDayLabels } from "./DayLabels";
import { countGaps, DATE_GAPS, doDateChoices, GAP_HINTS, GAP_LABELS, GAP_NOTES, gapOf, type DateGap } from "./dateCheck";
import { useSettleGuard } from "./useSettleGuard";
import { sortHorizonGroup, undatedGroup } from "./horizonOrder";
import { MergeBar, PickBox, PickToggle, canPick, usePick } from "./MergeTools";

interface StaleItem {
  kind: string;
  label: string;
  bundle: "ai" | "me" | "idle";
  bundleLabel: string;
  task: ApiTask;
}

type GroupKey = "overdue" | "today" | "span" | "tomorrow" | "progress" | "anytime" | "week" | "nextweek" | "later" | "waiting";

const GROUP_LABELS: Record<GroupKey, string> = {
  overdue: "締切超過",
  today: "今日",
  span: "期間中",
  tomorrow: "明日",
  progress: "進行中",
  anytime: "日付なし",
  week: "今週",
  nextweek: "来週",
  later: "それ以降",
  waiting: "待ち",
};

/** 「日付なし」(日付の無い次の行動と Inbox)は明日の直後に置く。今週・来週より先に目に入れる */
// 「期間中」(#737)は今日の直後。期間の間は持ち越しにせず、ここに1行ずつ出す
// 「進行中」(#1514)は「日付なし」の直前。日付の無い物のうち、作業中・報告待ちの物を、今日やるの候補として先に見せる
const GROUP_ORDER: GroupKey[] = ["overdue", "today", "span", "tomorrow", "progress", "anytime", "week", "nextweek", "later", "waiting"];

/**
 * 最初から畳んでおくグループ(先の話は、開いた瞬間の視界を占めない)。
 * 「待ち」は一番下なので開いておく。畳むと、待ちにしたタスクが消えたように見えた(#237)
 */
const DEFAULT_COLLAPSED: GroupKey[] = ["later"];
const COLLAPSE_KEY = "todo:horizon-collapsed-2";
/** 「待ち」も既定で畳んでいた頃の覚え。読み替える時に「待ち」だけ開く(ほかの欄の開閉は引き継ぐ) */
const OLD_COLLAPSE_KEY = "todo:horizon-collapsed";


/**
 * やる日 = 予定日と締切の早い方。予定日は「自分で決めた実行日」、締切は「外部の締切」。
 * 締切超過グループは締切を過ぎた物だけにし、予定日を過ぎた物は今日に持ち越す
 */
function doDate(t: ApiTask): string | null {
  if (t.scheduledDate && t.dueDate) return t.scheduledDate < t.dueDate ? t.scheduledDate : t.dueDate;
  return t.scheduledDate ?? t.dueDate;
}

/** やる日(予定日・締切の早い方)を軸にしたデフォルトビュー + 停滞レーダー */
export default function HorizonView() {
  const router = useRouter();
  const [tasks, setTasks] = useState<ApiTask[] | null>(null);
  const evening = useEvening();
  const [stale, setStale] = useState<StaleItem[]>([]);
  const [modalTask, setModalTask] = useState<ApiTask | null>(null);
  // オフラインで一度も読み込めていない(空と誤認させない)
  const [offlineEmpty, setOfflineEmpty] = useState(false);
  // グループの開閉は端末ごとに覚える
  const [collapsed, setCollapsed] = useState<Set<GroupKey>>(new Set(DEFAULT_COLLAPSED));
  const [radarOpen, setRadarOpen] = useState(false);
  // 日付の点検で絞っている抜け(#331)。覚えない(開き直すと、いつもの全部の表示に戻る)
  const [gapFilter, setGapFilter] = useState<DateGap | null>(null);
  // スマホでは、日付の点検を要対応の行の数だけにたたむ(#1597 の案A。決まりは lib/homeFold.ts)
  const dateFold = useHomeFold("dates");
  const compact = useCompactRow();
  const [pending, setPending] = useState({ questions: 0, review: 0 });
  const [plans, setPlans] = useState<RunningPlan[]>([]);
  // ピン留め(#705)。担当の絞り込みに関わらず、置いた物を全部出す
  const [pins, setPins] = useState<PinnedItem[]>([]);
  // 共有プールで順番待ちのAI委任(停滞ではない)
  const [aiQueue, setAiQueue] = useState(0);
  // まとめる物を選ぶ(#397)。選んでいる間は、行を押すと開かずに選ぶ
  const pick = usePick();
  useEffect(() => {
    try {
      const saved = localStorage.getItem(COLLAPSE_KEY);
      const old = saved ? null : localStorage.getItem(OLD_COLLAPSE_KEY);
      if (saved) setCollapsed(new Set(JSON.parse(saved) as GroupKey[]));
      else if (old) setCollapsed(new Set((JSON.parse(old) as GroupKey[]).filter((k) => k !== "waiting")));
    } catch {
      // 保存不可なら既定のまま
    }
  }, []);
  const toggleGroup = (key: GroupKey) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...next]));
      } catch {
        // 保存できなくても今回の表示は切り替える
      }
      return next;
    });
  };

  // 取得の連番。後から投げた取得の応答だけを使う(遅れて届いた古い応答が、取り消した行をまた消していた)
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const mySeq = ++loadSeq.current;
    try {
      const params = new URLSearchParams({
        status: "inbox,backlog,todo,doing,waiting,waiting_ext",
      });
      try {
        const assignee = localStorage.getItem(ASSIGNEE_KEY) ?? "all";
        if (assignee !== "all") params.set("assignee_type", assignee);
      } catch {
        // ストレージ不可なら全部
      }
      const [tRes, rRes, cRes, pRes] = await Promise.all([
        fetchTasksCached(`/api/tasks?${params}`),
        fetch("/api/radar").catch(() => null),
        // 使うのは質問と検収の数だけ。滞留はレーダーから取るので、サーバーに数えさせない(#457)
        fetch("/api/counts?stale=0").catch(() => null),
        fetch("/api/plans").catch(() => null),
      ]);
      if (mySeq !== loadSeq.current) return;
      if (tRes.status === 401) {
        router.push("/login");
        return;
      }
      if (tRes.tasks) {
        setTasks(tRes.tasks);
        setOfflineEmpty(false);
      } else if (tRes.offline) {
        setOfflineEmpty(true);
      }
      if (rRes?.ok) {
        const r = await rRes.json();
        setStale(r.stale);
        setAiQueue(r.aiQueue ?? 0);
      }
      if (cRes?.ok) {
        const c = await cRes.json();
        setPending({ questions: c.questions ?? 0, review: c.review ?? 0 });
        setPins(c.pins ?? []);
      }
      if (pRes?.ok) setPlans((await pRes.json()).plans ?? []);
    } catch {
      // ポーリングで回復する
    }
  }, [router]);

  // 送信待ちの更新が増減したら表示に重ね直す
  const [, setQueueVersion] = useState(0);

  useEffect(() => {
    load();
    const onQueue = () => setQueueVersion((v) => v + 1);
    window.addEventListener(REFRESH_EVENT, load);
    window.addEventListener(QUEUE_EVENT, onQueue);
    return () => {
      window.removeEventListener(REFRESH_EVENT, load);
      window.removeEventListener(QUEUE_EVENT, onQueue);
    };
  }, [load]);

  usePolling(load);

  const today = todayLocal();
  const tomorrow = addDays(today, 1);
  // 今日やるの日(朝4時で区切る。#1477)。旗の付いた物は、一番上の「今日やる」に出し、下の欄には出さない
  const todayKey = useTodayKey();
  const dayLabels = useDayLabels(today, tomorrow);
  // 「今週」はローリング7日ではなく今度の日曜まで(週次レビューの「今週中」と同じ)
  const weekEnd = weekEndOf(today);

  // 「来週」は今週の翌日から7日間。週末に「今週」が空になっても直近の7日が1つにまとまる
  const nextWeekEnd = addDays(weekEnd, 7);

  const groups: Record<GroupKey, ApiTask[]> = {
    overdue: [],
    today: [],
    span: [],
    tomorrow: [],
    progress: [],
    anytime: [],
    week: [],
    nextweek: [],
    later: [],
    waiting: [],
  };
  // レーダーは1行の要約。該当タスクはグループにも残し、行に「停滞」の印を付ける
  const staleById = new Map(stale.map((s) => [s.task.id, s.label]));
  const bundles = (["ai", "me", "idle"] as const)
    .map((b) => ({ id: b, items: stale.filter((s) => s.bundle === b) }))
    .filter((b) => b.items.length > 0);
  // Inbox もホームに出す。日付の無い物は「日付なし」の末尾、日付のある物はその日の欄へ。
  // 前は件数だけで、Inbox から Todo に変えると行が別の画面へ消えた(#203)。件数は「要対応」にも出す
  let inboxCount = 0;
  /** どのグループに入るか。ホームに出さない物は null */
  const classify = (t: ApiTask): GroupKey | null => {
    // オフラインで完了・アーカイブにした行はその場で外す
    if (t.status === "done" || t.status === "archived") return null;
    if (isTodayOn(t, todayKey)) return null;
    const d = doDate(t);
    // 日付の無いBacklog(いつか/多分)はホームに出さない。日付付きの浮上待ちは該当日に薄く出す
    if (t.status === "backlog" && !d) return null;
    // 締切を過ぎた物は、待ちでも締切超過に出す(約束の破れを催促より先に見せる)
    if (t.dueDate && t.dueDate < today) return "overdue";
    // それ以外の人を待っている物は、日付に関係なく「待ち」に集める(催促を1か所で済ませる)
    if (t.status === "waiting" || isWaitingOn(t)) return "waiting";
    // 日付の無い物は、作業中(報告待ちを含む)なら「進行中」、ほかは「日付なし」(#1514)
    if (!d) return undatedGroup(t);
    // 期間の印(#737)のある物は、期間の間は「期間中」に置く(毎日の持ち越しにしない)。終わりの日は今日に出る
    if (inSpan(t, today)) return "span";
    if (d <= today) return "today"; // 予定日を過ぎた物も今日に持ち越す
    if (d === tomorrow) return "tomorrow";
    if (d <= weekEnd) return "week";
    if (d <= nextWeekEnd) return "nextweek";
    return "later";
  };
  // 日付の点検の件数は、ホライズンに出る物で数える(絞っても件数は変えない)
  const shown: ApiTask[] = [];
  for (const t of applyQueued(tasks ?? [], { restore: true })) {
    if (t.status === "inbox") inboxCount++;
    const key = classify(t);
    if (!key) continue;
    shown.push(t);
    if (!gapFilter || gapOf(t) === gapFilter) groups[key].push(t);
  }
  const gapCounts = countGaps(shown);
  const anyGap = DATE_GAPS.some((g) => gapCounts[g] > 0);
  // 絞っている間は開いておく(「すべて表示」で戻れるように)
  const datesFolded = dateFold.folded && !gapFilter && tasks !== null && anyGap;
  // 行の並びが替わった直後の押下を捨てる(27回目)。日付の点検でやる日を押すと行が消え、次の行が同じ所へ上がる。
  // 続けて押すと、読んでいない次の行のやる日まで変わった(26回目の Inbox整理・週次と同じ止め方)
  const settled = useSettleGuard(GROUP_ORDER.map((k) => groups[k].map((t) => t.id).join(",")).join("|"));
  /** 予定日を動かす。過ぎた締切も揃え、行き先のグループ名をトーストで伝える(畳んだグループなら一言添える) */
  const resched = (task: ApiTask, date: string) => {
    if (!settled()) return;
    const key = classify({ ...task, scheduledDate: date, ...dueFollows(task, date) });
    const dest = key ? `${GROUP_LABELS[key]}${collapsed.has(key) ? "(畳んでいます)" : ""}` : undefined;
    // 押した行の次の行を、押した所に残す(#1549。続けて「明日」を押せるように)
    void rescheduleTask(task, date, dest, { holdNext: true });
  };
  // 欄の中は、まず優先度の順(#1383。人間は優先度を「その日の優先度」として毎日付け直す)。
  // 同じ優先度の中は、今日・明日は時刻のある物を先に、人間の行を AI の行より先に、など(components/horizonOrder.ts)
  for (const key of GROUP_ORDER) {
    const day = key === "today" ? today : key === "tomorrow" ? tomorrow : undefined;
    groups[key] = sortHorizonGroup(key, groups[key], day);
  }
  // 浮上待ち = Backlogで予定日が未来(締切だけのBacklogは浮上しないので浮上待ちと呼ばない)
  const isSnoozed = (t: ApiTask) => t.status === "backlog" && !!t.scheduledDate && t.scheduledDate > today;

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">ホライズン</h1>
        <div className="header-tools">
          {/* 頭の地図の窓(#1757)。前は目標の欄の中にあり、スマホで欄をたたむと見えなかった */}
          <MapLink className="header-link" title="頭の地図">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="1.5" y="2" width="13" height="3.5" rx="1" />
              <rect x="1.5" y="7" width="8" height="3" rx="1" />
              <rect x="1.5" y="11.5" width="10.5" height="3" rx="1" />
            </svg>
            頭の地図
          </MapLink>
          {/* 資料のリンク(#518)。タスクが終わった後も、ホームから1回で開ける */}
          <Link href="/bookmarks" className="header-link" title="資料のリンク">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 1.5h8v13L8 11.5l-4 3z" />
            </svg>
            ブックマーク
          </Link>
          <AttentionBell />
        </div>
      </div>
      {/* 今夜の順番(#1759)。20時から 23:45 まで、いちばん上に出す。出ている間は、同じ役目の下の札をたたむ */}
      <EveningCard evening={evening} />
      {/* 夜の0時〜朝7時は、AI の報告と質問を朝まで預かる(#1748) */}
      <NightBand />
      {/* 秘書の朝の報告(#1754)。止まっている物から、きょうあなたに聞く事。無い日は何も出さない */}
      <StallCard quiet={eveningOn(evening)} />
      {/* おかえりのまとめ(#1122 の A)。12時間以上あけて開いた時だけ、一番上に1枚出す */}
      <WelcomeBack today={today} />
      {/* きのうの会話(#1215)。毎日思い出すための札。1度見た後は1行にたたむ */}
      <RecallCard today={today} />
      {/* ピン留め(#705)。一時の作業台に置いたタスクを、一番上に付けた順で出す */}
      <PinStrip pins={pins} />
      <QuickAdd />
      {/* 今週と今年の目標(#730・#1171)。今日の3つと夜の締めは #1477 でやめ、目標だけを残した。
          走っている計画(#878)も、テーマの行の下に入れて1枚にした(#1483 の D。人間が「統合できない？」と書き、D を選んだ) */}
      <GoalsCard plans={plans} date={today} />
      {/* 今日やる(#1477)。行の旗で上がった物を、押した順の番号で並べる。今日の3つのカードを置き換えた */}
      <TodayGroup others={tasks} quiet={eveningOn(evening)} />
      {/* テーマの枠(#640)。枠の時間に、そのテーマのタスクを、やる順に出す */}
      <FrameCard />
      {/* AIのおすすめ(#401)。答え待ちがある時だけ、その場で答えられる形で出す(#434)。今日の一覧を押しやらないよう3件から先はたたむ */}
      <SuggestPanel shown={3} phoneFold />
      {/* 朝と夜に出していたリファレンスの型は、素通りされていたので外した(#807。型は AI が質問に添える) */}

      {/* 圏外で追加して送信待ちの物。一覧に出ないと同じ思いつきをもう一度追加しやすい */}
      <QueuedAdds />

      {/* 自分が判断すべきこと(あなたの番・未整理)を先頭の1行にまとめる。0件の項目は出さない。
          AIの質問と報告は1つの数にまとめ、AIの画面で同じ形で選ぶ(#268) */}
      {(pending.questions + pending.review + inboxCount > 0 || datesFolded) && (
        <div className="attention-strip">
          <span className="attention-strip-label">要対応</span>
          {pending.questions + pending.review > 0 && (
            <Link href="/ai" className="attention-strip-item" title={`AIの質問 ${pending.questions}件・報告 ${pending.review}件`}>
              あなたの番 <b>{pending.questions + pending.review}</b>
            </Link>
          )}
          {inboxCount > 0 && (
            <Link href="/process" className="attention-strip-item">
              Inbox <b>{inboxCount}</b>
            </Link>
          )}
          {datesFolded && (
            <button type="button" className="attention-strip-item date-check-open" aria-expanded={false} onClick={dateFold.toggle} title="予定日・締切の抜けを開いて見る">
              日付の点検 <b>{gapTotal(gapCounts)}</b>
            </button>
          )}
        </div>
      )}

      {/* 日付の点検(#331)。予定日・締切の抜けを数え、押すとその抜けだけに絞る */}
      {tasks !== null && (anyGap || gapFilter) && !datesFolded && (
        <div className="date-check">
          <span className="date-check-label">日付の点検</span>
          {DATE_GAPS.filter((g) => gapCounts[g] > 0 || gapFilter === g).map((g) => (
            <button
              key={g}
              type="button"
              className={`date-check-item ${g} ${gapFilter === g ? "on" : ""}`}
              aria-pressed={gapFilter === g}
              title={GAP_HINTS[g]}
              onClick={() => setGapFilter((f) => (f === g ? null : g))}
            >
              {GAP_LABELS[g]} <b>{gapCounts[g]}</b>
            </button>
          ))}
          {gapFilter && (
            <button type="button" className="date-check-clear" onClick={() => setGapFilter(null)}>
              すべて表示
            </button>
          )}
          {dateFold.phone && !gapFilter && (
            <button type="button" className="link-btn date-check-fold" aria-expanded={true} onClick={dateFold.toggle}>
              1行にする
            </button>
          )}
        </div>
      )}
      {gapFilter && <p className="date-check-note">{GAP_NOTES[gapFilter]}</p>}


      {stale.length === 0 && aiQueue > 0 && (
        <div className="radar">
          <div className="radar-summary">
            <span className="radar-label">停滞なし</span>
            <span className="radar-bundles radar-queue">AI待ち {aiQueue}件(誰でも拾える委任の順番待ち)</span>
          </div>
        </div>
      )}
      {stale.length > 0 && (
        <div className={`radar ${radarOpen ? "open" : ""}`}>
          <button className="radar-summary" onClick={() => setRadarOpen((v) => !v)} aria-expanded={radarOpen}>
            <span className="radar-label">停滞 {stale.length}件</span>
            <span className="radar-bundles">
              {bundles.map((b) => `${b.items[0].bundleLabel} ${b.items.length}`).join(" / ")}
              {aiQueue > 0 && <span className="radar-queue" title="誰でも拾えるAI委任の順番待ち(止まっているわけではない)"> ・AI待ち {aiQueue}</span>}
            </span>
            <span className="radar-toggle">{radarOpen ? "閉じる" : "見る"}</span>
          </button>
          {radarOpen &&
            bundles.map((b) => (
              <div key={b.id} className="radar-bundle">
                <div className="radar-bundle-head">{b.items[0].bundleLabel}</div>
                {b.items.map((item) => (
                  <div key={item.task.id} className="radar-item-row">
                    <button className="radar-item" onClick={() => setModalTask(item.task)} title={item.label}>
                      <span className="task-id">#{item.task.seq}</span>
                      <span className="radar-title">{item.task.title}</span>
                      <span className="radar-kind">{item.label}</span>
                    </button>
                    {/* Backlog に置いたAI委任は、1タップで Todo へ出せばAIが拾う */}
                    {item.kind === "ai_backlog" && (
                      <button className="btn radar-act" onClick={() => moveStatus(item.task, "todo")}>
                        Todoへ出す
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ))}
        </div>
      )}

      {tasks !== null && tasks.length > 0 && (
        <div className="merge-head">
          <PickToggle picking={pick.picking} onStart={pick.start} onStop={pick.stop} />
        </div>
      )}
      {pick.picking && tasks !== null && <MergeBar tasks={tasks} picked={pick.picked} onDone={pick.stop} />}
      {tasks === null ? (
        <div className="empty">
          {offlineEmpty ? "オフラインのため未取得です。接続すると更新します" : "読み込み中…"}
        </div>
      ) : (
        GROUP_ORDER.map((key) => {
          const all = groups[key];
          if (all.length === 0) return null;
          // 絞っている間は全部の欄を開く(締切だけの物は、畳んだ「それ以降」に多い)
          const isCollapsed = !gapFilter && collapsed.has(key);
          // 日付なしも畳まずに全部出す(日付の無い物を1か所で見渡したい。#203)
          const list = all;
          return (
            <div key={key} className={`horizon-group ${isCollapsed ? "collapsed" : ""}`}>
              <button
                className={`horizon-head ${key}`}
                onClick={() => toggleGroup(key)}
                aria-expanded={!isCollapsed}
              >
                {GROUP_LABELS[key]}
                <span className="nav-count">{all.length}</span>
                {/* 今日・明日がどういう日か(祝日・注記)を、計画を立てる所で見せる */}
                {(key === "today" || key === "tomorrow") && (
                  <DayBadges labels={dayLabels.get(key === "today" ? today : tomorrow)} max={1} />
                )}
                <span className="horizon-chevron" aria-hidden>
                  {isCollapsed ? "▸" : "▾"}
                </span>
              </button>
              {!isCollapsed && (
              <div className="task-group">
                {/* 日付なしの仕分けの下書き(#1485)。秘書が朝に作り、人間は行き先ごとに「このとおり」を押す */}
                {key === "anytime" && <TriagePanel />}
                {list.map((task) => (
                  // 行の印(#1512)。今日やるの旗を押した後、押した所に次の行を残すのに使う(components/holdRow.ts)
                  <div key={task.id} className="row-wrap" data-hold-row={task.id}>
                    <div
                      className={`row ${task.dueDate && task.dueDate < today ? "overdue-row" : ""} ${
                        isSnoozed(task) ? "snoozed-row" : ""
                      } ${task.assigneeType === "ai" ? "ai-row" : ""}`}
                      onClick={() => {
                        if (!pick.picking) return setModalTask(task);
                        if (canPick(task)) pick.toggle(task.id);
                      }}
                    >
                      {pick.picking && <PickBox task={task} picked={pick.picked.includes(task.id)} onToggle={() => pick.toggle(task.id)} />}
                      <RowLead task={task} compact={compact} onReschedule={(date) => resched(task, date)} />
                      <span className="row-title">
                        {task.title}
                        <ParentRef task={task} />
                        <SourceRef task={task} />
                        <DigestLine task={task} />
                        <WaitingLine task={task} />
                        {/* 締切だけ・どちらも無いで絞った時は、その場でやる日を決められるようにする */}
                        {(gapFilter === "dueOnly" || gapFilter === "none") && (
                          <PickDoDate task={task} today={today} tomorrow={tomorrow} weekEnd={weekEnd} onPick={(date) => resched(task, date)} />
                        )}
                      </span>
                      <span className="row-meta">
                        <RowPrio task={task} compact={compact} />
                        {isSnoozed(task) && (
                          <span className="chip chip-snoozed" title="Backlogで寝かせ中。予定日にTodoへ自動で浮上する">
                            浮上待ち
                          </span>
                        )}
                        {staleById.has(task.id) && (
                          <span className="chip chip-stale" title={staleById.get(task.id)}>
                            停滞
                          </span>
                        )}
                        <ClaimChip task={task} />
                        <RecurChip task={task} />
                        {task.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
                        {task.tags.slice(0, 2).map((tag) => (
                          <span key={tag} className="chip chip-tag">
                            #{tag}
                          </span>
                        ))}
                        <BlockedChip task={task} />
                        {/* その日に時刻があれば、予定日の代わりに時刻を出す(何時の予定か分からなかった) */}
                        {task.timeBlockStart && task.scheduledDate && task.timeBlockStart.startsWith(task.scheduledDate) ? (
                          <span className="meta-date meta-time" title="時間枠">
                            {task.scheduledDate !== today && `${fmtShort(task.scheduledDate)} `}
                            {task.timeBlockStart.slice(11, 16).replace(/^0/, "")}
                            {task.timeBlockEnd && `–${task.timeBlockEnd.slice(11, 16).replace(/^0/, "")}`}
                          </span>
                        ) : (
                          task.scheduledDate && <SchedChip date={task.scheduledDate} today={today} task={task} />
                        )}
                        {task.dueDate && <DueChip date={task.dueDate} today={today} />}
                        {/* 動かすのは予定日(やる日)。締切は過ぎている時だけやる日に揃える(締切超過に残り続けないように) */}
                        <span className="resched" onClick={(e) => e.stopPropagation()}>
                          <button title="予定日を今日に" onClick={() => resched(task, today)}>今日</button>
                          <button title="予定日を明日に" onClick={() => resched(task, tomorrow)}>明日</button>
                          <button title="予定日を今日から1週間後に" onClick={() => resched(task, addDays(today, 7))}>+1w</button>
                        </span>
                      </span>
                      {/* 今日やるの旗(#1477)。押すと一番上の「今日やる」に上がる */}
                      <TodayFlag task={task} />
                    </div>
                  </div>
                ))}
              </div>
              )}
            </div>
          );
        })
      )}
      {tasks !== null && tasks.length === 0 && <div className="empty">タスクはありません</div>}
      {tasks !== null && gapFilter && GROUP_ORDER.every((k) => groups[k].length === 0) && (
        <div className="empty">「{GAP_LABELS[gapFilter]}」のタスクはありません</div>
      )}

      {modalTask && (
        <TaskModal id={modalTask.id} initial={modalTask} onClose={() => setModalTask(null)} />
      )}
    </>
  );
}

/**
 * やる日を決める(#331)。今日・明日・今週末と、日付を選ぶ欄。締切より後の日は選ばせない。
 * 行を押すと詳細が開くので、ここの押下は行へ伝えない
 */
function PickDoDate({
  task,
  today,
  tomorrow,
  weekEnd,
  onPick,
}: {
  task: ApiTask;
  today: string;
  tomorrow: string;
  weekEnd: string;
  onPick: (date: string) => void;
}) {
  return (
    <span className="pick-do" onClick={(e) => e.stopPropagation()}>
      <span className="pick-do-label">やる日</span>
      {doDateChoices(today, tomorrow, weekEnd, task.dueDate).map((c) => (
        <button
          key={c.label}
          type="button"
          disabled={!c.ok}
          title={c.ok ? `予定日を ${fmtShort(c.date)} にする` : `締切(${fmtShort(task.dueDate!)})より後です`}
          onClick={() => onPick(c.date)}
        >
          {c.label}
        </button>
      ))}
      <span className="pick-do-date">
        日付…
        <input
          type="date"
          aria-label="やる日を選ぶ"
          min={today}
          max={task.dueDate ?? undefined}
          onClick={(e) => {
            // PC のブラウザは、欄を押しても暦が開かないので開く(スマホは押せば開く)
            try {
              e.currentTarget.showPicker();
            } catch {
              // 開けないブラウザは、欄に打ち込める
            }
          }}
          onChange={(e) => e.target.value && onPick(e.target.value)}
        />
      </span>
    </span>
  );
}
