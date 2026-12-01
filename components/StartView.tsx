"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { dumpLines, startOverdue, startPicks, pickReason } from "@/lib/dailyStart";
import type { Nudges } from "@/lib/nudges";
import AttentionBell from "./AttentionBell";
import { CardQueue, dueNote, keepDoing, overdueActions, type CardAction, type CardOrigin } from "./CardQueue";
import { QUICKADD_OPEN_EVENT } from "./QuickAddDialog";
import { type ApiTask } from "./types";
import { dueFollows, fetchWithTimeout, OFFLINE_LOADING } from "./taskActions";
import { addDays, todayLocal } from "./dates";
import { useFixedBarHeight, useKeyboardInset } from "./useKeyboardInset";
import { markStartDone } from "./startState";
import StartDump from "./StartDump";
import StartOverview from "./StartOverview";
import StartSort from "./StartSort";

/**
 * 今日の始め(#359): アプリを開いた時に、締切を過ぎた物・今日やると良い物・Inbox を、その場で1件ずつ片付ける。
 * 通知で知らせるのではなく、画面の中で思い出させてやらせる。ホームの「今日の始め」のカードから開く。
 * 片付ける前に、頭の中を書き出し、登録済みの全体を見渡す(#380)。届いた物に応えるだけにしない。
 * 書き出した物は、すぐタスクにせず、登録済みと見比べて仕分けてから起票する(#390)
 */

/** 書き出した文を端末に残す鍵(仕分け終えるまで、画面を離れても書いた分を消さない) */
const DRAFT_KEY = "start:dump-draft";

interface Step {
  id: "dump" | "sort" | "overview" | "overdue" | "picks" | "inbox" | "done";
  title: string;
  description: string;
}

const STEPS: Step[] = [
  { id: "dump", title: "頭の中を書き出す", description: "頭にある気がかりを、1行に1つ書き出す" },
  { id: "sort", title: "仕分ける", description: "書き出した1件ずつを、登録済みと見比べてから、同じ・新しく起こす・書いて済んだに分ける" },
  { id: "overview", title: "全体を見渡す", description: "登録済みの未完了を、計画やプロジェクトごとに見る" },
  { id: "overdue", title: "締切超過・持ち越しを決め直す", description: "過ぎた物のやる日を、今日か先の日に決め直す" },
  { id: "picks", title: "今日やる物を選ぶ", description: "締切が近い物・作業中・優先度の高い物から、今日やる物を選ぶ" },
  { id: "inbox", title: "Inboxを空にする", description: "未整理を1件ずつ次の行動に振り分ける" },
  { id: "done", title: "時間に置く", description: "選んだ物を、今日の空いた時間に置く" },
];

const START: CardOrigin = { name: "今日の始め", toastId: "start" };
const OVERDUE_ACTIONS = overdueActions(START);
// 締切より後の日に決めたら、締切も揃えて記録する(#1021。締切超過の決め直しと同じ)
const pickOn = (t: ApiTask, date: string) => ({ ...keepDoing(t), scheduledDate: date, ...dueFollows(t, date) });
const PICK_ACTIONS: CardAction[] = [
  { key: "1", label: "今日やる", tone: "primary", patch: (t) => pickOn(t, todayLocal()), comment: (t) => dueNote(START, t, todayLocal()) },
  { key: "2", label: "明日やる", patch: (t) => pickOn(t, addDays(todayLocal(), 1)), comment: (t) => dueNote(START, t, addDays(todayLocal(), 1)) },
  { key: "3", label: "日付を決める", needsDate: true, patch: (t, date) => pickOn(t, date), comment: (t, date) => dueNote(START, t, date) },
  // 決めないで次へ。記録も残さない(毎朝出るので、記録が積もるだけになる)
  { key: "4", label: "今日はやらない", patch: () => null },
];

type Counts = Record<"sort" | "overdue" | "picks" | "inbox", number>;

/**
 * from 番目から、片付ける物のある手順を探す(空の手順で「次へ」を押させない)。無ければ最後の手順。
 * 書き出す・見渡す手順は、片付ける物の数によらず毎回通る(考える時間なので飛ばさない)。仕分けるのは、書き出した物がある時だけ
 */
const firstWithWork = (from: number, counts: Counts) => {
  const i = STEPS.findIndex((s, k) => k >= from && (s.id === "dump" || s.id === "overview" || s.id === "done" || counts[s.id] > 0));
  return i < 0 ? STEPS.length - 1 : i;
};

export default function StartView() {
  const router = useRouter();
  useKeyboardInset();
  useFixedBarHeight(".weekly-card .weekly-actions");
  const [stepIdx, setStepIdxState] = useState(0);
  // 手順は URL(?step=)に持つ。Inbox 整理へ行って戻っても途中から続けられる
  // 手順を指さずに開いた時は、読み込んだ後に、片付ける物のある最初の手順へ進める
  const pickFirst = useRef(true);
  useEffect(() => {
    const n = Number(new URLSearchParams(window.location.search).get("step"));
    if (n > 0 && n < STEPS.length) {
      setStepIdxState(n);
      pickFirst.current = false;
    }
  }, []);
  const setStepIdx = (n: number) => {
    setStepIdxState(n);
    window.history.replaceState(window.history.state, "", `/start?step=${n}`);
  };
  // todayCount は最後の手順で数え直す。数えている間は null(手順の前の数を出すと、選んだ物が0件に見えた)
  const [data, setData] = useState<{
    /** 未完了の全部(見渡す手順で使う) */
    all: ApiTask[];
    inbox: number;
    overdue: ApiTask[];
    picks: ApiTask[];
    todayCount: number | null | "unknown";
  } | null>(null);
  /** 書き出した物を仕分けた結果(見渡す手順の頭に出す) */
  const [dumpNote, setDumpNote] = useState("");
  // 書き出した文。端末にも残す(残せない端末でも、この画面の間は持つ)
  const [draft, setDraftState] = useState("");
  useEffect(() => {
    try {
      setDraftState(localStorage.getItem(DRAFT_KEY) ?? "");
    } catch {}
  }, []);
  const setDraft = (text: string) => {
    setDraftState(text);
    try {
      if (text) localStorage.setItem(DRAFT_KEY, text);
      else localStorage.removeItem(DRAFT_KEY);
    } catch {}
  };
  const sortCount = dumpLines(draft).length;
  const [nudges, setNudges] = useState<Nudges | null>(null);
  const [offline, setOffline] = useState(false);

  const load = useCallback(async () => {
    let res: Response;
    try {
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
    const loaded = { all, inbox: all.filter((t) => t.status === "inbox").length, overdue: startOverdue(all, today), picks: startPicks(all, today) };
    setData({ ...loaded, todayCount: null });
    if (pickFirst.current) {
      pickFirst.current = false;
      const first = firstWithWork(0, { sort: 0, overdue: loaded.overdue.length, picks: loaded.picks.length, inbox: loaded.inbox });
      if (first > 0) setStepIdx(first);
    }
    // 運用の点検はおまけなので、待たずに手順を出す
    void fetchWithTimeout("/api/nudges")
      .then(async (r) => (r.ok ? ((await r.json()) as Nudges) : null))
      .catch(() => null)
      .then(setNudges);
  }, [router]);

  // 読み込めた後は読み直さない(手順の途中でカードの並びが変わる)。最後の手順でだけ、今日やる数を読み直す
  const loadedRef = useRef(false);
  loadedRef.current = data !== null;
  useEffect(() => {
    void load();
    const reload = () => {
      if (!loadedRef.current) void load();
    };
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, [load]);

  // 仕分けてタスクを作った後は、見渡す物と Inbox の数を読み直す(締切超過と候補の顔ぶれは、仕分けでは変わらない)
  const reloadAll = async () => {
    const res = await fetchWithTimeout("/api/tasks?status=inbox,backlog,todo,doing").catch(() => null);
    if (!res?.ok) return;
    const all = (await res.json()).tasks as ApiTask[];
    setData((d) => (d ? { ...d, all, inbox: all.filter((t) => t.status === "inbox").length } : d));
  };
  const sorted = (note: string) => {
    setDumpNote(note);
    next();
  };

  const step = STEPS[stepIdx];
  const countOf = (id: Step["id"]): number | null =>
    id === "sort" ? sortCount : !data ? null : id === "overdue" ? data.overdue.length : id === "picks" ? data.picks.length : id === "inbox" ? data.inbox : null;
  const next = () =>
    setStepIdx(
      data
        ? firstWithWork(stepIdx + 1, { sort: sortCount, overdue: data.overdue.length, picks: data.picks.length, inbox: data.inbox })
        : Math.min(stepIdx + 1, STEPS.length - 1)
    );

  // 最後の手順に来たら、今日は済ませたことにする(ホームのカードを出さない)。今日やる数も読み直す
  // (?step= で最後の手順を開いた時は、手順を読み込んでから数える。先に数えると、読み込みが数えた値を消した)
  const loaded = data !== null;
  useEffect(() => {
    if (step.id !== "done" || !loaded) return;
    markStartDone();
    setData((d) => (d ? { ...d, todayCount: null } : d));
    void fetchWithTimeout("/api/tasks?status=todo,doing")
      .then(async (r) => (r.ok ? ((await r.json()).tasks as ApiTask[]) : null))
      .catch(() => null)
      .then((list) => {
        // 数えられなければ、数えている印のまま止めない
        if (!list) return setData((d) => (d ? { ...d, todayCount: "unknown" } : d));
        const today = todayLocal();
        const n = list.filter((t) => t.scheduledDate === today).length;
        setData((d) => (d ? { ...d, todayCount: n } : d));
      });
  }, [step.id, loaded]);

  const today = todayLocal();
  return (
    <>
      <div className="page-header">
        <h1 className="view-title">今日の始め</h1>
        {/* 書き出す・仕分ける・見渡す間は、要対応の数を出さない(届いた物に気を取られない。#380) */}
        {step.id !== "dump" && step.id !== "sort" && step.id !== "overview" && (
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
      {data === null ? (
        <div className="empty">{offline ? OFFLINE_LOADING : "読み込み中…"}</div>
      ) : step.id === "dump" ? (
        <StartDump draft={draft} onChange={setDraft} onDone={next} />
      ) : step.id === "sort" ? (
        <StartSort draft={draft} onChange={setDraft} tasks={data.all} onMade={() => void reloadAll()} onDone={sorted} />
      ) : step.id === "overview" ? (
        <StartOverview
          tasks={data.all}
          note={dumpNote}
          left={sortCount}
          onResume={() => setStepIdx(STEPS.findIndex((s) => s.id === "sort"))}
          onNext={next}
          onChanged={() => void reloadAll()}
        />
      ) : step.id === "inbox" ? (
        <div className="weekly-card">
          {data.inbox > 0 ? (
            <>
              <p>
                Inbox に未整理が <b>{data.inbox}件</b> あります。
                {nudges && nudges.inboxOld > 0 && <>7日より古い物が {nudges.inboxOld}件あります。</>}
              </p>
              <div className="weekly-actions">
                <Link href={`/process?return=${encodeURIComponent(`/start?step=${stepIdx}`)}`} className="btn primary">
                  Inbox整理を開く
                </Link>
                <button className="btn" onClick={next}>
                  後回しにして次へ
                </button>
              </div>
            </>
          ) : (
            <>
              <p>Inboxは空です 🎉</p>
              <button className="btn primary" onClick={next}>
                次へ
              </button>
            </>
          )}
        </div>
      ) : step.id === "done" ? (
        <div className="weekly-card start-done">
          <p>
            {data.todayCount === null ? (
              "今日やる物を数えています…"
            ) : data.todayCount === "unknown" ? (
              "今日やる物を数えられませんでした。タイムラインで確かめてください。"
            ) : (
              <>
                今日やる物は <b>{data.todayCount}件</b> です。
              </>
            )}
          </p>
          <div className="weekly-actions">
            {data.todayCount !== 0 && data.todayCount !== null && (
              <Link href="/timeline?mode=day" className="btn primary">
                空いた時間に置く
              </Link>
            )}
            <button className="btn" onClick={() => router.push("/")}>
              ホームへ
            </button>
          </div>
          {nudges && (nudges.weeklyGap || nudges.captureDrop) && (
            <ul className="start-nudges">
              {nudges.weeklyGap && (
                <li>
                  {nudges.weeklyGap.days === null ? "週次レビューを、まだ一度もしていません。" : `週次レビューを ${nudges.weeklyGap.days}日 していません。`}
                  <Link href="/weekly" className="link-btn">
                    週次レビューを始める
                  </Link>
                </li>
              )}
              {nudges.captureDrop && (
                <li>
                  この7日の書き出しは {nudges.captureDrop.week}件です(いつもは週 {nudges.captureDrop.usual}件)。
                  <button className="link-btn" onClick={() => window.dispatchEvent(new CustomEvent(QUICKADD_OPEN_EVENT))}>
                    気になっていることを書き出す
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      ) : (
        (() => {
          const list = step.id === "overdue" ? data.overdue : data.picks;
          if (list.length === 0) {
            return (
              <div className="weekly-card">
                <p>対象はありません 🎉</p>
                <button className="btn primary" onClick={next}>
                  次へ
                </button>
              </div>
            );
          }
          return (
            <>
              {step.id === "picks" && (
                <p className="start-reasons">
                  {list.map((t) => (
                    <span key={t.id} className="chip">
                      #{t.seq} {pickReason(t, today)}
                    </span>
                  ))}
                </p>
              )}
              <CardQueue
                key={step.id}
                tasks={list}
                actionsFor={() => (step.id === "overdue" ? OVERDUE_ACTIONS : PICK_ACTIONS)}
                onFinish={next}
                origin={START}
              />
            </>
          );
        })()
      )}
    </>
  );
}
