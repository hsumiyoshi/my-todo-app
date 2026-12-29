"use client";

import { isWaitingOn } from "@/lib/place";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AttentionBell from "./AttentionBell";
import { OPEN_QUESTION_EVENT } from "./TurnInfo";
import { type ApiTask } from "./types";
import { dueFollows, fetchWithTimeout, OFFLINE_LOADING } from "./taskActions";
import { addDays, todayLocal, weekEnd } from "./dates";
import { useFixedBarHeight, useKeyboardInset } from "./useKeyboardInset";
import WeeklyThink from "./WeeklyThink";
import { CardQueue, dueNote, overdueActions, type CardAction, type CardOrigin } from "./CardQueue";
import { startOverdue } from "@/lib/dailyStart";

interface Step {
  id: string;
  title: string;
  description: string;
}

const STEPS: Step[] = [
  // 片付けの前に、自分の言葉で考える(#380)。タスクやAIの報告を見ると、届いた物に応えるだけになる
  { id: "think", title: "立ち止まって考える", description: "タスクやAIの報告を見る前に、自分の言葉で書く" },
  { id: "inbox", title: "Inboxを空にする", description: "未整理を1件ずつ次の行動に振り分ける" },
  { id: "overdue", title: "締切超過・持ち越しを決め直す", description: "やる日を決め直す。過ぎた締切は新しいやる日に揃える" },
  { id: "waiting", title: "他者待ちを催促する", description: "待っている相手に連絡したか、届いたかを確かめる" },
  { id: "backlog", title: "Backlogを棚卸しする", description: "触っていない順に、今週やるか寝かすか捨てるかを決める" },
  { id: "retro", title: "今週を振り返る", description: "完了・報告・質問の状況を見て来週に備える" },
];

const WEEKLY: CardOrigin = { name: "週次レビュー", toastId: "weekly" };
const WEEKLY_OVERDUE_ACTIONS = overdueActions(WEEKLY);

const WAITING_ACTIONS: CardAction[] = [
  // 「このまま」も判断の記録を残す。残さないと停滞レーダーが翌週も同じ物を蒸し返す
  { key: "1", label: "このまま待つ", patch: () => ({}), comment: () => "📝 週次レビューで「このまま待つ」と判断" },
  { key: "2", label: "催促した", tone: "primary", patch: () => ({}), comment: () => "📣 週次レビューで催促した" },
  { key: "3", label: "届いた→Todo", patch: () => ({ status: "todo", waitingFor: "" }) },
  { key: "4", label: "Archiveへ", tone: "danger", patch: () => ({ status: "archived" }) },
];

const BACKLOG_ACTIONS: CardAction[] = [
  { key: "1", label: "このまま", patch: () => ({}), comment: () => "📝 週次レビューで「このまま」と判断" },
  // 締切より後の日(週末)にしたら、締切も揃えて記録する(#1021)
  {
    key: "2",
    label: "今週やる",
    tone: "primary",
    patch: (t) => ({ status: "todo", scheduledDate: weekEnd(), ...dueFollows(t, weekEnd()) }),
    comment: (t) => dueNote(WEEKLY, t, weekEnd()),
  },
  {
    key: "3",
    label: "2週間寝かす",
    // 締切が2週間以内なら、締切の2日前(早くても明日)に浮上させる。締切を過ぎてから浮上しないように
    patch: (t) => {
      const twoWeeks = addDays(todayLocal(), 14);
      if (!t.dueDate || t.dueDate > twoWeeks) return { status: "backlog", scheduledDate: twoWeeks };
      const beforeDue = addDays(t.dueDate, -2);
      const tomorrow = addDays(todayLocal(), 1);
      return { status: "backlog", scheduledDate: beforeDue > tomorrow ? beforeDue : tomorrow };
    },
  },
  { key: "4", label: "Archiveへ", tone: "danger", patch: () => ({ status: "archived" }) },
];

interface Retro {
  completedThisWeek: number;
  completedPrevWeek: number;
  aiShare30d: number | null;
  unreviewedCount: number;
  openQuestions: number;
  reviewRejected30d: number;
}

/**
 * 週次レビュー: 考える段(#380)の後に、GTDの手順(Inbox → 締切超過・持ち越し → 他者待ち → Backlog → 振り返り)を順に進める。
 * 各段階は対象が無ければ飛ばせる。月曜の朝プッシュから開く想定
 */
export default function WeeklyReview() {
  const router = useRouter();
  useKeyboardInset();
  useFixedBarHeight(".weekly-card .weekly-actions");
  const [stepIdx, setStepIdxState] = useState(0);
  // 手順はURL(?step=)に持つ。Inbox整理へ行って戻っても途中から続けられる
  useEffect(() => {
    const n = Number(new URLSearchParams(window.location.search).get("step"));
    if (n > 0 && n < STEPS.length) setStepIdxState(n);
  }, []);
  const setStepIdx = (next: number | ((v: number) => number)) => {
    setStepIdxState((v) => {
      const n = typeof next === "function" ? next(v) : next;
      window.history.replaceState(null, "", `/weekly?step=${n}`);
      return n;
    });
  };
  const [data, setData] = useState<{
    inbox: number;
    overdue: ApiTask[];
    waiting: ApiTask[];
    backlog: ApiTask[];
    /** 未定義は読み込み中、null は読み込めなかった */
    retro?: Retro | null;
  } | null>(null);
  const [summary, setSummary] = useState<Record<string, number>>({});

  // 電波が無いと fetch が失敗する。「読み込み中…」のまま止めず、取れなかったことを出す
  const [offline, setOffline] = useState(false);
  const load = useCallback(async () => {
    let res: Response;
    try {
      // 電波の弱い所で応答が返らないまま「読み込み中…」で止まらないよう、打ち切る
      res = await fetchWithTimeout("/api/tasks?status=inbox,backlog,todo,doing");
    } catch {
      setOffline(true);
      return;
    }
    setOffline(false);
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    if (!res.ok) return;
    const all = (await res.json()).tasks as ApiTask[];
    const today = todayLocal();
    // 長く動いていない物から(#1831)
    const byMoved = (a: ApiTask, b: ApiTask) => (a.movedAt ?? a.updatedAt).localeCompare(b.movedAt ?? b.updatedAt);
    // 他者待ちは手順3(催促)で扱い、AI委任は停滞レーダーとAIの画面で扱う。今日の始めと同じ選び方(lib/dailyStart.ts)
    const overdue = startOverdue(all, today);
    const overdueIds = new Set(overdue.map((t) => t.id));
    // 他者待ちは「Todo + 待ち相手」で持つ(lib/place.ts)
    const waiting = all.filter((t) => isWaitingOn(t) && !overdueIds.has(t.id)).sort(byMoved);
    // 浮上待ち(予定日が未来)は既に判断済みなので毎週蒸し返さない
    const backlog = all
      .filter((t) => t.status === "backlog" && !overdueIds.has(t.id) && !(t.scheduledDate && t.scheduledDate > today))
      .sort(byMoved);
    setData({ inbox: all.filter((t) => t.status === "inbox").length, overdue, waiting, backlog });
    // 振り返りの数字はおまけなので、待たずに手順を出し、届いたら足す(統計の応答待ちで手順が出なかった)
    void fetchWithTimeout("/api/stats")
      .then(async (s) => (s.ok ? ((await s.json()).kpis as Retro) : null))
      .catch(() => null)
      .then((retro) => setData((d) => (d ? { ...d, retro } : d)));
  }, [router]);

  // 読み込めていない間だけ、つながった時・画面に戻った時に読み直す(オフライン表示のまま止まっていた)。
  // 読み込めた後は読み直さない(手順の途中でカードの並びが変わる)
  const loadedRef = useRef(false);
  loadedRef.current = data !== null;
  useEffect(() => {
    load();
    const reload = () => {
      if (!loadedRef.current) void load();
    };
    const onVisible = () => {
      if (!document.hidden) reload();
    };
    window.addEventListener("online", reload);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", reload);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const step = STEPS[stepIdx];
  const next = (moved?: number) => {
    if (moved !== undefined) setSummary((s) => ({ ...s, [step.id]: moved }));
    setStepIdx((v) => Math.min(v + 1, STEPS.length - 1));
  };

  const countOf = (id: string): number | null => {
    if (!data) return null;
    if (id === "inbox") return data.inbox;
    if (id === "overdue") return data.overdue.length;
    if (id === "waiting") return data.waiting.length;
    if (id === "backlog") return data.backlog.length;
    return null;
  };

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">週次レビュー</h1>
        {/* 考える段では、要対応の数も出さない(届いた物に気を取られない) */}
        {step.id !== "think" && (
          <div className="header-tools">
            <AttentionBell />
          </div>
        )}
      </div>
      <ol className="weekly-steps">
        {STEPS.map((s, i) => {
          const n = countOf(s.id);
          return (
            <li key={s.id} className={i === stepIdx ? "current" : i < stepIdx ? "done" : ""}>
              <button onClick={() => setStepIdx(i)}>
                <span className="weekly-step-no">{i < stepIdx ? "✓" : i + 1}</span>
                <span className="weekly-step-title">{s.title}</span>
                {n !== null && n > 0 && i >= stepIdx && <span className="nav-count">{n}</span>}
              </button>
            </li>
          );
        })}
      </ol>
      <p className="weekly-step-desc">{step.description}</p>
      {/* 片付けの最初に、週と長い計画の型を出す(場面9の【週】【長期】【共通】) */}
      {step.id === "think" ? (
        <WeeklyThink onNext={() => next()} />
      ) : data === null ? (
        <div className="empty">{offline ? OFFLINE_LOADING : "読み込み中…"}</div>
      ) : step.id === "inbox" ? (
        <div className="weekly-card">
          {data.inbox > 0 ? (
            <>
              <p>
                Inbox に未整理が <b>{data.inbox}件</b> あります。
              </p>
              <div className="weekly-actions">
                <Link href={`/process?return=${encodeURIComponent(`/weekly?step=${stepIdx + 1}`)}`} className="btn primary">
                  Inbox整理を開く
                </Link>
                <button className="btn" onClick={() => next()}>
                  後回しにして次へ
                </button>
              </div>
            </>
          ) : (
            <>
              <p>Inboxは空です 🎉</p>
              <button className="btn primary" onClick={() => next()}>
                次へ
              </button>
            </>
          )}
        </div>
      ) : step.id === "retro" ? (
        <div className="weekly-card">
          {data.retro ? (
            <ul className="weekly-retro">
              <li>
                今週の完了 <b>{data.retro.completedThisWeek}件</b>(先週 {data.retro.completedPrevWeek}件)
              </li>
              {data.retro.aiShare30d !== null && (
                <li>直近30日のAI処理比率 {Math.round(data.retro.aiShare30d * 100)}%</li>
              )}
              <li>
                完了にするか選ぶ報告 {data.retro.unreviewedCount}件
                {data.retro.unreviewedCount > 0 && (
                  <>
                    {" "}
                    → <Link href="/ai" className="link-btn">AIの画面で選ぶ</Link>
                  </>
                )}
              </li>
              <li>
                未回答の質問 {data.retro.openQuestions}件
                {data.retro.openQuestions > 0 && (
                  <>
                    {" "}
                    →{" "}
                    <button
                      className="link-btn"
                      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_QUESTION_EVENT, { detail: {} }))}
                    >
                      回答する
                    </button>
                  </>
                )}
              </li>
              <li>直近30日の「続けて依頼する」 {data.retro.reviewRejected30d}件</li>
            </ul>
          ) : (
            <p>{data.retro === undefined ? "統計を読み込み中…" : "統計を読み込めませんでした"}</p>
          )}
          <p className="weekly-summary">
            このレビューで動かした件数: 締切超過・持ち越し {summary.overdue ?? 0} / 他者待ち {summary.waiting ?? 0} / Backlog{" "}
            {summary.backlog ?? 0}
          </p>
          <button className="btn primary" onClick={() => router.push("/")}>
            レビュー完了 → ホライズンへ
          </button>
        </div>
      ) : (
        (() => {
          const list = step.id === "overdue" ? data.overdue : step.id === "waiting" ? data.waiting : data.backlog;
          const actionsFor =
            step.id === "overdue"
              ? () => WEEKLY_OVERDUE_ACTIONS
              : step.id === "waiting"
                ? () => WAITING_ACTIONS
                : () => BACKLOG_ACTIONS;
          if (list.length === 0) {
            return (
              <div className="weekly-card">
                <p>対象はありません 🎉</p>
                <button className="btn primary" onClick={() => next(0)}>
                  次へ
                </button>
              </div>
            );
          }
          return <CardQueue key={step.id} tasks={list} actionsFor={actionsFor} onFinish={(moved) => next(moved)} origin={WEEKLY} />;
        })()
      )}
    </>
  );
}

