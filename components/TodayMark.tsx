"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { openTask } from "./taskActions";
import { actorInfo, type ApiTask, type TodayPrep } from "./types";
import { useSecretaryName } from "./secretaryName";
import { aiOptionLabel, useAiSessions } from "./useAiSessions";
import { useWeekView } from "./WeekMiles";
import CandBox from "./CandBox";
import { markToday, pressTodayNo, sendToday as send, setDaily, useToday, useTodayKey } from "./todayData";
import { holdRowUnderFinger } from "./holdRow";

export { markToday, pressTodayNo, useToday, useTodayKey, type TodayTheme } from "./todayData";
import {
  blockStartOn,
  busyBlocks,
  estimateTotal,
  fmtMinutes,
  freeMinutes,
  isTodayOn,
  orderMismatch,
  PREP_STATE_LABEL,
  TODAY_FREE_UNTIL_HOUR,
  TODAY_NOTE_MAX,
  TODAY_STATUS_MAX,
  todayNoteOf,
  todayNoOf,
  todayStatusOf,
} from "@/lib/todayMarkRules";
import { isAutoMark, type DailySeries } from "@/lib/dailyMarkRules";
import { weekLine } from "@/lib/milestoneRules";
import { settled } from "@/lib/talk";

/**
 * 今日やる(#1477)の画面の部品。決まりは lib/todayMarkRules.ts。
 * - 旗(⚑): ホームとタスク一覧の各行・タスクの窓の上の段。押すと、ホームの一番上の「今日やる」に上がる
 * - 番号の丸: 今日やるの行。押した順に 1, 2, 3…。番号の付いた丸を押すと外れ、後ろが詰まる
 * - 候補(#1781): アプリが気づいた物。人間が付けた物のすぐ下に、点線の枠で3件まで出す(components/CandBox.tsx)
 * - 毎日の物(#1783): アプリが自動で旗を立てた物。人間が付けた物の下に分けて出し、件数・見積・上の1行には数えない
 * - ほかの画面の上の1行: 「今日やる 2/5 済み ・ 次: …」(今日の3つの1行を置き換えた)
 */

/**
 * 今日やるの番号の丸(#1477)。今日の旗と番号がある予定にだけ出す。右の列と日のタイムラインの予定に添え、
 * 番号の順と時間枠の順が食い違うと、見て気づける。人間は「タイムラインにも順番印が出るようにして」と書いた
 */
export function TodayNoBadge({ task, day }: { task: ApiTask; day: string }) {
  const no = todayNoOf(task, day);
  if (no === null) return null;
  return (
    <span className="rail-today-no" aria-label={`今日やるの${no}番`}>
      {no}
    </span>
  );
}


/** 今日やるで済んだ物を隠すか。端末ごとに覚える */
const HIDE_DONE_KEY = "todo:today:hide-done";
function useHideDone(): [boolean, (v: boolean) => void] {
  const [hide, setHide] = useState(false);
  useEffect(() => {
    try {
      setHide(localStorage.getItem(HIDE_DONE_KEY) === "1");
    } catch {
      // 覚えられない時は出したまま
    }
  }, []);
  const set = (v: boolean) => {
    setHide(v);
    try {
      localStorage.setItem(HIDE_DONE_KEY, v ? "1" : "0");
    } catch {
      // 覚えられなくても、この画面の中では切り替える
    }
  };
  return [hide, set];
}


/**
 * 旗のボタン。行を押すとタスクが開くので、押下は行へ伝えない。
 * 押してすぐ色を変え、失敗したら戻す
 */
export function TodayFlag({ task, label = false, onChange }: { task: ApiTask; label?: boolean; onChange?: (t: ApiTask) => void }) {
  const day = useTodayKey();
  const [on, setOn] = useState(isTodayOn(task, day));
  useEffect(() => setOn(isTodayOn(task, day)), [task.todayOn, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const closed = task.status === "done" || task.status === "archived";
  // 自動で立てた旗(#1783)は、輪郭だけにして、人間が付けた旗と見分ける
  const auto = on && isTodayOn(task, day) && isAutoMark(task);
  if (closed && !on) return null;
  return (
    <button
      type="button"
      className={`today-flag ${on ? "on" : ""} ${auto ? "auto" : ""} ${label ? "labeled" : ""}`}
      aria-pressed={on}
      aria-label={on ? "今日やるから外す" : "今日やるに入れる"}
      title={auto ? "毎日の物なので、自動で入りました。押すと、今日は外れます" : on ? "今日やるから外します(番号も外れます)" : "ホームの一番上の「今日やる」に上げます。朝4時に外れます"}
      onClick={async (e) => {
        e.stopPropagation();
        // ホームの一覧では、押した所に次の行を残す(#1512。上の「今日やる」が伸びても、指の下がずれない)
        const hold = holdRowUnderFinger(e.currentTarget);
        const next = !on;
        setOn(next);
        const t = await markToday(task.id, next);
        hold?.settle();
        if (!t) setOn(!next);
        else onChange?.(t);
      }}
    >
      <span aria-hidden="true">⚑</span>
      {label && <span>{auto ? "今日やる(自動)" : on ? "今日やる ✓" : "今日やる"}</span>}
    </button>
  );
}

const timeOf = (t: ApiTask, day: string) => {
  const s = blockStartOn(t, day);
  return s === null ? null : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * ホームの一番上の「今日やる」。旗を付けた物を、番号の順(番号の無い物はその下に旗を付けた順)で出す。
 * others: ホームの一覧(ほかの予定の時間枠を、空きから引くのに使う)
 */
export function TodayGroup({ others, quiet = false }: { others: ApiTask[] | null; /** 今夜の順番を出している間は、1行にたたむ(#1759) */ quiet?: boolean }) {
  const { day, tasks: all, themes, daily: series, cands } = useToday();
  const themeName = (id: string | null | undefined) => (id ? themes.find((x) => x.id === id)?.name ?? null : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [hideDone, setHideDone] = useHideDone();
  const [peek, setPeek] = useState(false);
  const [choosing, setChoosing] = useState(false);
  if (all === null) return null;
  // 毎日の物(#1783)は、下に分けて出す。件数・見積・空きは、人間が付けた物だけで数える
  const tasks = all.filter((t) => !isAutoMark(t));
  const daily = all.filter(isAutoMark);
  const leftOf = (list: ApiTask[]) => list.filter((t) => !settled(t)).length;
  if (quiet && !peek) {
    if (!all.length) return null;
    const left = leftOf(tasks);
    return (
      <section className="today-group quiet" aria-label="今日やる">
        <span className="today-group-title">今日やる</span>
        <span className="today-group-count">
          {tasks.length > 0 && `残り${left}件${tasks.length > left ? `・${tasks.length - left}件済み` : ""}(今夜の順番に入れてあります)`}
          {daily.length > 0 && `${tasks.length ? "・" : ""}毎日の物 残り${leftOf(daily)}件`}
        </span>
        <button type="button" className="link-btn today-group-open" onClick={() => setPeek(true)}>
          開く
        </button>
      </section>
    );
  }
  const choose = series.length > 0 && (
    <button type="button" className="link-btn today-daily-open" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>
      {choosing ? "閉じる" : "毎日の物を選ぶ"}
    </button>
  );
  // 候補(#1781)。夜に1行へたたんだ物を開いた時は出さない(夜は「今夜の順番」が選ぶ)
  const box = !quiet && cands && (cands.items.length > 0 || cands.answered.some((it) => it.canUndo)) ? <CandBox cands={cands} decided={leftOf(tasks)} /> : null;
  if (all.length === 0 && !box) {
    return (
      <section className="today-group empty" aria-label="今日やる">
        <span className="today-group-title">今日やる</span>
        <span className="today-group-hint">行の ⚑ を押すと、ここに上がります。朝4時に外れます</span>
        <StartLink />
        {choose}
        {choosing && <DailyChoose series={series} />}
      </section>
    );
  }
  const ids = new Set(tasks.map((t) => t.id));
  // 完了した後のやり取りの途中(#1816)は、済んだ物に数える。行は、済んでいない見た目で残す
  const open = tasks.filter((t) => !settled(t));
  const done = tasks.length - open.length;
  const est = estimateTotal(tasks);
  const now = new Date();
  const free = freeMinutes(now.getHours() * 60 + now.getMinutes(), busyBlocks(others ?? [], day, ids));
  const over = est.total > free;
  const bad = orderMismatch(tasks, day);
  const numbered = tasks.some((t) => todayNoOf(t, day) !== null);
  // 済んだ物を隠す(#1477 の後の要望)。番号・見積・食い違いの数え方は変えず、行だけを隠す
  const shownOf = (list: ApiTask[]) => (hideDone ? list.filter((t) => t.status !== "done") : list);
  const anyDone = all.some((t) => t.status === "done");
  const press = async (t: ApiTask) => {
    if (busy) return;
    setBusy(t.id);
    await pressTodayNo(t.id);
    setBusy(null);
  };
  const row = (t: ApiTask) => {
    const no = todayNoOf(t, day);
    const isDone = t.status === "done";
    const time = timeOf(t, day);
    const auto = isAutoMark(t);
    return (
      <li key={t.id} className={`today-row ${isDone ? "done" : ""} ${auto ? "daily" : ""}`}>
        <button
          type="button"
          className={`today-no ${no ? "set" : ""}`}
          aria-label={no ? `${no}番。押すと番号を外す` : "番号を付ける(押した順に 1, 2, 3…)"}
          disabled={isDone || busy === t.id}
          onClick={() => void press(t)}
        >
          {isDone ? "✓" : no ?? "番号"}
        </button>
        <div className="today-row-body">
        <button type="button" className="today-row-main" onClick={() => openTask(t.id, t)}>
          <span className="today-row-title">
            {/* タスクの番号(ID)。今日やるの番号(丸)とは別の物 */}
            {t.seq !== null && t.seq !== undefined && <span className="task-id today-row-id">#{t.seq}</span>}
            {t.title}
          </span>
          <span className="today-row-meta">
            {/* 分野の札(#1483)。目標の欄の分野と同じ名前。どの目標につながるかを見せる */}
            {themeName(t.todayTheme) && <span className="chip today-theme">{themeName(t.todayTheme)}</span>}
            {time ? <span className="chip today-time">{time}〜</span> : !auto && <span className="chip">時間 未定</span>}
            {(!auto || !!t.estimateMin) && <span>{t.estimateMin ? fmtMinutes(t.estimateMin) : "見積なし"}</span>}
            {t.assigneeType === "ai" && <span className="chip chip-ai">AI</span>}
            {bad.has(t.id) && (
              <span className="chip today-mismatch" title="上の番号の物より、早い時刻の時間枠です">
                時間の順と違う
              </span>
            )}
          </span>
        </button>
        {/* 今日やりたい事と、AI の準備の様子(#1478) */}
        {(!auto || !!t.todayNote || !!t.todayPrep || !!todayStatusOf(t, day)) && <TodayWish task={t} day={day} />}
        </div>
        <TodayFlag task={t} />
      </li>
    );
  };
  return (
    <section className="today-group" aria-label="今日やる">
      <div className="today-group-head">
        <span className="today-group-title">今日やる</span>
        <span className="today-group-count">
          {tasks.length ? `${tasks.length}件${done > 0 ? `・${done}件済み` : ""}` : cands?.items.length ? "まだ決めていません。下の候補から選べます" : "行の ⚑ を押すと、ここに上がります"}
        </span>
        <span className="today-group-tools">
          {anyDone && (
            <button type="button" className="link-btn today-group-hide" aria-pressed={hideDone} onClick={() => setHideDone(!hideDone)}>
              {hideDone ? "済みを出す" : "済みを隠す"}
            </button>
          )}
          {numbered && (
            <button
              type="button"
              className="link-btn today-group-clear"
              onClick={() => void send("/api/today", { method: "POST", body: JSON.stringify({ clearNumbers: true }) })}
            >
              番号を消す
            </button>
          )}
        </span>
      </div>
      {est.open > 0 && (
        <p className={`today-group-sum ${over ? "over" : ""}`}>
          見積 {fmtMinutes(est.total)} / 今から{TODAY_FREE_UNTIL_HOUR}時までの空き {fmtMinutes(free)}
          {over && <span className="today-group-note">空きより{fmtMinutes(est.total - free)}多い</span>}
          {est.noEstimate > 0 && <span className="today-group-note">見積の無い{est.noEstimate}件は、1時間で数えた</span>}
        </p>
      )}
      {hideDone && done > 0 && open.length === 0 && <p className="today-group-hint">済んだ{done}件を隠しています。全部済みました</p>}
      {tasks.length > 0 && <ol className="today-group-rows">{shownOf(tasks).map(row)}</ol>}
      {box}
      {(daily.length > 0 || series.length > 0) && (
        <div className="today-daily">
          <p className="today-daily-head">
            {daily.length > 0 && (
              <>
                <span className="today-daily-title">毎日の物</span>
                <span className="today-group-count">
                  {daily.length}件{leftOf(daily) < daily.length && `・${daily.length - leftOf(daily)}件済み`}(自動で入りました)
                </span>
              </>
            )}
            {choose}
          </p>
          {choosing && <DailyChoose series={series} />}
          {daily.length > 0 && <ol className="today-group-rows">{shownOf(daily).map(row)}</ol>}
        </div>
      )}
      <StartLink />
    </section>
  );
}

/**
 * 毎日の物(#1783)を選ぶ欄。名前ごとに、自動で今日やるに入れるかを決める。
 * 外した名前もここに残るので、いつでも戻せる
 */
function DailyChoose({ series }: { series: DailySeries[] }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="today-daily-choose" role="group" aria-label="毎日の物を選ぶ">
      <p className="today-group-hint">印のある物を、毎日、自動で「今日やる」に入れます</p>
      {series.map((d) => (
        <label key={d.name}>
          <input
            type="checkbox"
            checked={d.on}
            disabled={busy}
            onChange={async (e) => {
              setBusy(true);
              await setDaily(d.name, e.target.checked);
              setBusy(false);
            }}
          />
          <span>{d.name}</span>
          <span className="today-group-count">{d.kind === "recur" ? "毎日の繰り返し" : "AI が毎日作る物"}</span>
        </label>
      ))}
    </div>
  );
}

/** 今日の準備の様子の1行。頼んだ・準備中は頼んだ AI の名前を添え、子タスクを開ける */
function PrepLine({ prep }: { prep: TodayPrep }) {
  const who = prep.ai && (prep.state === "asked" || prep.state === "working") ? `(${aiOptionLabel(prep.ai)})` : "";
  return (
    <p className={`today-prep ${prep.state}`}>
      準備: {PREP_STATE_LABEL[prep.state]}
      {who}{" "}
      <button type="button" className="link-btn" onClick={() => openTask(prep.id)}>
        #{prep.seq} {prep.state === "ready" ? "報告を見る" : "開く"}
      </button>
    </p>
  );
}

/**
 * 今日やりたい事(#1478)。行の「✎ 今日やりたい事」で1行の欄を開き、「AI に準備を頼む」か「メモだけ」を選ぶ(質問649 の A)。
 * 一言の下に、準備の様子(頼んだ → AIが準備中 → 準備できた → 受け取った)を出す。日中それで進み具合が分かる。
 * 持ち場の無いタスクは、頼む AI をその場で選ぶ。AI の担当のタスクには、メモだけ書ける
 */
function TodayWish({ task, day }: { task: ApiTask; day: string }) {
  const note = todayNoteOf(task, day);
  const prep = task.todayPrep ?? null;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note ?? "");
  const [ai, setAi] = useState("");
  const [busy, setBusy] = useState(false);
  const isDone = task.status === "done";
  // AI の担当のタスクには準備を頼まない(メモだけ)。準備が開いている時に頼み直すと、一言をその子タスクへのコメントで渡す
  const canAsk = task.assigneeType !== "ai";
  const { sessions } = useAiSessions();
  const submit = async (kind: "prep" | "note") => {
    if (busy) return;
    setBusy(true);
    const body = kind === "prep" ? { prep: { id: task.id, text, ...(task.project ? {} : { assigneeId: ai }) } } : { note: { id: task.id, text } };
    const ok = await send("/api/today", { method: "POST", body: JSON.stringify(body) });
    setBusy(false);
    if (ok !== null || kind === "prep") setEditing(false);
  };
  if (editing) {
    return (
      <div className="today-wish-edit">
        <input
          type="text"
          value={text}
          maxLength={TODAY_NOTE_MAX}
          autoFocus
          placeholder="今日やりたい事(例: 差の大きい所を見たい)"
          aria-label="今日やりたい事"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && text.trim()) void submit(canAsk ? "prep" : "note");
            if (e.key === "Escape") setEditing(false);
          }}
        />
        {canAsk && !task.project && (
          <select value={ai} onChange={(e) => setAi(e.target.value)} aria-label="準備を頼む AI">
            <option value="">AI(どれでも)</option>
            {sessions.map((id) => (
              <option key={id} value={id}>
                {aiOptionLabel(id)}
              </option>
            ))}
          </select>
        )}
        <div className="today-wish-actions">
          {canAsk && (
            <button type="button" className="btn small primary" disabled={busy || !text.trim()} onClick={() => void submit("prep")}>
              AI に準備を頼む
            </button>
          )}
          <button type="button" className="btn small" disabled={busy} onClick={() => void submit("note")}>
            メモだけ
          </button>
          <button type="button" className="link-btn" onClick={() => setEditing(false)}>
            やめる
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      {note && (
        <p className="today-wish">
          今日やりたい事:{" "}
          {isDone ? (
            note
          ) : (
            <button
              type="button"
              className="link-btn today-wish-text"
              title="書き直す"
              onClick={() => {
                setText(note);
                setEditing(true);
              }}
            >
              {note}
            </button>
          )}
        </p>
      )}
      {/* まだ書いていない時は、足すボタンを横に並べる。縦に積むと行が高くなり、下の候補が画面の外へ出る(#1781) */}
      <div className="today-adds">
        {!note && !isDone && (
          <button
            type="button"
            className="link-btn today-wish-add"
            onClick={() => {
              setText("");
              setEditing(true);
            }}
          >
            ✎ 今日やりたい事
          </button>
        )}
        {/* 今日の現況(#1531)。今どこまで進んだかの1行。人間・AI・秘書の誰でも書き、上書きする。今日やりたい事の下に出す */}
        <TodayStatusLine task={task} day={day} />
      </div>
      {prep && <PrepLine prep={prep} />}
    </>
  );
}

/** 時刻を「14:20」の形で出す(端末の時刻) */
const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/**
 * 今日の現況(#1531)の1行。「現況」の札・書いた人の札(自分・AI の呼び名・秘書)・時刻・文。
 * 文を押すと1行の欄が開き、打って Enter で上書きする(空で Enter なら消す)。まだ無い時は「＋ 現況」。
 * AI は報告・コメントと一緒に書き直す(MCP の today_status)。秘書は受付の窓の現況の札から書く。
 * 済んだタスクでは、書いてあれば出すだけ(直さない)。ホームの今日やるの行と、タスクの窓で使う
 */
export function TodayStatusLine({ task, day, onSaved }: { task: ApiTask; day: string; onSaved?: (t: ApiTask) => void }) {
  const status = todayStatusOf(task, day);
  const secretary = useSecretaryName();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const isDone = task.status === "done";
  if (!isTodayOn(task, day)) return null;
  const open = () => {
    setText(status?.text ?? "");
    setEditing(true);
  };
  const save = async () => {
    if (busy) return;
    // 何も無い所で空を送っても、変わる物が無い
    if (!text.trim() && !status) return setEditing(false);
    setBusy(true);
    const t = await send("/api/today", { method: "POST", body: JSON.stringify({ status: { id: task.id, text } }) });
    setBusy(false);
    if (t) {
      onSaved?.(t);
      setEditing(false);
    }
  };
  if (editing) {
    return (
      <div className="today-status-edit">
        <input
          type="text"
          value={text}
          maxLength={TODAY_STATUS_MAX}
          autoFocus
          enterKeyHint="done"
          placeholder="今どこまで進んだか(例: 2社から届いた。残りはC社だけ)"
          aria-label="今日の現況"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void save();
            if (e.key === "Escape") setEditing(false);
          }}
        />
        <div className="today-wish-actions">
          <button type="button" className="btn small primary" disabled={busy} onClick={() => void save()}>
            {text.trim() || !status ? "残す" : "消す"}
          </button>
          <button type="button" className="link-btn" onClick={() => setEditing(false)}>
            やめる
          </button>
          <span className="today-status-count">
            {text.length}/{TODAY_STATUS_MAX}
          </span>
        </div>
      </div>
    );
  }
  if (!status) {
    if (isDone) return null;
    return (
      <button type="button" className="link-btn today-status-add" onClick={open}>
        ＋ 現況
      </button>
    );
  }
  const who = actorInfo(status.by, secretary);
  return (
    <p className="today-status">
      <span className="today-status-label">現況</span>
      <span className={`actor-badge ${who.kind}`} title={status.by}>
        {who.label}
      </span>
      <span className="today-status-time">{hhmm(status.at)}</span>
      {isDone ? (
        <span className="today-status-text">{status.text}</span>
      ) : (
        <button type="button" className="link-btn today-status-text" title="書き直す" onClick={open}>
          {status.text}
        </button>
      )}
    </p>
  );
}

/** 今日の始めの画面(書き出す・仕分ける。#380・#390)への入り口。前は今日の3つのカードの下にあった */
function StartLink() {
  return (
    <Link href="/start" className="today-group-start link-btn">
      書き出す・仕分ける(今日の始め)
    </Link>
  );
}

/**
 * ホーム以外の画面の上の1行(今日の3つの1行を置き換えた)。済んだ数と次の1つ、今週の目標(今週に当たる計画の節目。#1776)。
 * 全部済んだ日は出さない(今週の目標がある時は、目標を見せるために出す。#1171)。「後で」は3時間隠す
 */
const NO_BANNER = /^\/(start|weekly|process|capture|security|suggest|tasks\/.*)?$/;
const BANNER_LATER_KEY = "todo:today:banner-later";

export function TodayBanner() {
  const pathname = usePathname();
  const off = NO_BANNER.test(pathname);
  const { tasks: all } = useToday(!off);
  const { data: week } = useWeekView(!off);
  const [later, setLater] = useState(true);
  useEffect(() => {
    try {
      setLater(Number(localStorage.getItem(BANNER_LATER_KEY) ?? 0) > Date.now());
    } catch {
      setLater(false);
    }
  }, [pathname]);
  if (off || later || all === null) return null;
  // 毎日の物(#1783)は数えない。人間が付けた物を全部済ませたら、この行は消える
  const tasks = all.filter((t) => !isAutoMark(t));
  const done = tasks.filter(settled).length;
  const next = tasks.find((t) => !settled(t));
  const weekText = week ? weekLine([...week.top, ...week.moving]) : "";
  if (tasks.length > 0 && !next && !weekText) return null;
  const hide = () => {
    try {
      localStorage.setItem(BANNER_LATER_KEY, String(Date.now() + 3 * 3600_000));
    } catch {
      // 覚えられない時は、この画面の中だけ隠す
    }
    setLater(true);
  };
  return (
    <section className="three-banner today-banner" aria-label="今日やる">
      <span className="three-banner-title">今日やる</span>
      <span className="three-banner-text">
        {tasks.length === 0 ? "まだありません" : `${done} / ${tasks.length} 済み`}
        {next && (
          <>
            {" ・ 次: "}
            <button type="button" className="link-btn three-banner-next" onClick={() => openTask(next.id, next)}>
              {next.title}
            </button>
          </>
        )}
      </span>
      {weekText && (
        <span className="three-banner-goals" title={`今週の目標: ${weekText}`}>
          今週: {weekText}
        </span>
      )}
      {tasks.length === 0 && (
        <Link href="/" className="btn small primary">
          選ぶ
        </Link>
      )}
      <button type="button" className="link-btn three-banner-later" onClick={hide}>
        後で
      </button>
    </section>
  );
}
