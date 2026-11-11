"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { REFRESH_EVENT } from "./QuickAdd";
import { usePolling } from "./usePolling";
import { openTask } from "./taskActions";
import { spanLabel, type FrameSettings } from "@/lib/frameRules";
import { blocksIn, clockLabel, clockOf, dayAheadLabel, frameQueue, frameState, type QueueTask } from "@/lib/frameNow";
import { turnReasons } from "@/lib/turnRank";

/** 手で始めたカテゴリを、その日のうちだけ覚える鍵(タブを閉じると忘れる) */
const MANUAL_KEY = "todo:frame-manual";
/** 列の、初めに出す行の数 */
export const FRAME_ROWS = 5;
/** カテゴリの色の数(並び順に割り当てる) */
export const FRAME_COLORS = 6;

interface FrameData {
  settings: FrameSettings;
  tasks: QueueTask[];
}

/**
 * ホームの「いまの枠」(#640)。カテゴリの枠の時間に、そのカテゴリのタスクを、やる順に出す。
 * タスクを1件ずつカレンダーに置かなくても、枠の時間に上から片付けられるようにする。
 * - 枠の中: カテゴリ名・残り時間・重なる予定(時刻の決まった物を先に)・列
 * - 枠の外: 次の枠。「いま始める」で、好きなカテゴリの列をすぐ開ける(時刻がずれた日は、枠を直さずに始める)
 * 行を押すと詳細が開き、「次へ」で列の次のタスクへ移る(#632 と同じ動き)
 */
export default function FrameCard() {
  const [data, setData] = useState<FrameData | null>(null);
  const [now, setNow] = useState(() => clockOf(new Date()));
  const [manual, setManual] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/frames");
      if (res.ok) setData((await res.json()) as FrameData);
    } catch {
      // 読めなければ出さない(ホームのほかの物は、そのまま使える)
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    // 枠の始まりと終わりを、開いたままでも追う
    const timer = setInterval(() => setNow(clockOf(new Date())), 30_000);
    try {
      const kept = JSON.parse(sessionStorage.getItem(MANUAL_KEY) ?? "null") as { id?: string; date?: string } | null;
      if (kept?.id && kept.date === clockOf(new Date()).date) setManual(kept.id);
    } catch {
      // 覚えを読めない時は、手で始めていない物として扱う
    }
    return () => {
      window.removeEventListener(REFRESH_EVENT, load);
      clearInterval(timer);
    };
  }, [load]);
  usePolling(load, 60_000);

  const start = (id: string | null) => {
    setManual(id);
    setAll(false);
    try {
      if (id) sessionStorage.setItem(MANUAL_KEY, JSON.stringify({ id, date: now.date }));
      else sessionStorage.removeItem(MANUAL_KEY);
    } catch {
      // 覚えられなくても、この画面の間は効く
    }
  };

  const state = useMemo(() => (data ? frameState(data.settings, now, manual) : null), [data, now, manual]);
  const counts = useMemo(
    () => new Map((data?.settings.categories ?? []).map((c) => [c.id, frameQueue(data!.tasks, c.id, now).length])),
    [data, now]
  );
  if (!data || !state) return null;
  const { settings, tasks } = data;
  const cats = settings.categories;
  const nameOf = (id: string) => cats.find((c) => c.id === id)?.name ?? "";
  const colorOf = (id: string) => `frame-c${Math.max(0, cats.findIndex((c) => c.id === id)) % FRAME_COLORS}`;

  /** カテゴリを選んで始める。枠の外の「いま始める」と、枠の中の「ほかのカテゴリ」で使う */
  const picker = (label: string, skip?: string) => (
    <label className="meta-chip frame-pick">
      <select
        value=""
        onChange={(e) => e.target.value && start(e.target.value)}
        aria-label={label}
      >
        <option value="">{label}</option>
        {cats
          .filter((c) => c.id !== skip)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}({counts.get(c.id) ?? 0}件)
            </option>
          ))}
      </select>
    </label>
  );
  const settingsLink = (
    <Link href="/frames" className="link-btn frame-settings">
      枠の設定
    </Link>
  );

  if (state.kind === "none" || state.kind === "next") {
    const next = state.kind === "next" ? state.next : null;
    return (
      <section className={`frame-card idle ${next ? colorOf(next.slot.categoryId) : ""}`} aria-label="いまの枠">
        <div className="frame-head">
          {next ? (
            <span className="frame-title">
              次の枠: <b className="frame-name">{nameOf(next.slot.categoryId)}</b> ・ {dayAheadLabel(next.daysAhead, now.day)} {clockLabel(next.startMin)}
            </span>
          ) : (
            <span className="frame-title">カテゴリの枠</span>
          )}
          {settingsLink}
        </div>
        <div className="frame-sub">
          {next ? (
            <>
              あと {spanLabel(next.inMin)} ・ 列に {counts.get(next.slot.categoryId) ?? 0}件
            </>
          ) : (
            <>枠の時間が、まだ決まっていません。「枠の設定」で決めると、その時間にやる物がここに出ます。</>
          )}
        </div>
        <div className="frame-actions">{picker("いま始める…")}</div>
      </section>
    );
  }

  const categoryId = state.categoryId;
  const queue = frameQueue(tasks, categoryId, now);
  const ids = queue.map((x) => x.node.id);
  const shown = all ? queue : queue.slice(0, FRAME_ROWS);
  const rest = queue.length - shown.length;
  // 予定を先に扱う: 枠の時間(手で始めた時は、今から今日の終わりまで)に重なる、時刻の決まった予定
  const fixed = state.kind === "now" ? blocksIn(tasks, now, state.startMin, state.endMin) : blocksIn(tasks, now, now.minutes, 1440);
  return (
    <section className={`frame-card ${colorOf(categoryId)}`} aria-label="いまの枠">
      <div className="frame-head">
        <span className="frame-title">
          {state.kind === "now" ? (
            <>
              いまは <b className="frame-name">{nameOf(categoryId)}</b> の枠
            </>
          ) : (
            <>
              <b className="frame-name">{nameOf(categoryId)}</b> を始めています
            </>
          )}
        </span>
        {settingsLink}
      </div>
      <div className="frame-sub">
        {state.kind === "now" ? (
          <>
            {clockLabel(state.startMin)}〜{clockLabel(state.endMin)} ・ 残り {spanLabel(state.leftMin)} ・ 列に {queue.length}件
          </>
        ) : (
          <>枠の外で、手で始めた ・ 列に {queue.length}件</>
        )}
      </div>
      {fixed.length > 0 && (
        <ul className="frame-fixed" aria-label="時刻の決まった予定">
          {fixed.map((b) => (
            <li key={b.id}>
              <button type="button" className="frame-fixed-item" onClick={() => openTask(b.id)} title={b.title}>
                <span className="frame-fixed-time">{clockLabel(b.startMin)}</span>
                <span className="frame-fixed-title">予定: {b.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {queue.length === 0 ? (
        <p className="frame-empty">このカテゴリに、あなたの番のタスクはありません。</p>
      ) : (
        <ol className="frame-rows">
          {shown.map((x, i) => (
            <li key={x.node.id} className={`deps-turn-row ${x.tier}`}>
              <button type="button" className="deps-turn" onClick={() => openTask(x.node.id, undefined, ids)} title={x.node.title}>
                <span className="deps-turn-no">{i + 1}</span>
                <span className="deps-turn-main">
                  <span className="deps-turn-title">
                    {x.node.seq !== null && <span className="task-id">#{x.node.seq}</span>} {x.node.title}
                  </span>
                  <span className="deps-turn-why">
                    {turnReasons(x.node, now.date).map((r) => (
                      <span key={r.text} className={`deps-why ${r.tone}`}>
                        {r.text}
                      </span>
                    ))}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="frame-actions">
        {queue.length > 0 && (
          <button type="button" className="btn primary frame-go" onClick={() => openTask(ids[0], undefined, ids)}>
            1件目から始める
          </button>
        )}
        {rest > 0 && (
          <button type="button" className="btn frame-more" onClick={() => setAll(true)}>
            残り {rest}件を出す
          </button>
        )}
        {all && queue.length > FRAME_ROWS && (
          <button type="button" className="btn frame-more" onClick={() => setAll(false)}>
            先頭の {FRAME_ROWS}件だけにする
          </button>
        )}
        {picker("ほかのカテゴリ…", categoryId)}
        {state.kind === "manual" && (
          <button type="button" className="link-btn frame-stop" onClick={() => start(null)}>
            やめる
          </button>
        )}
      </div>
    </section>
  );
}
