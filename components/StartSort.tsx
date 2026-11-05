"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { dropDumpLine, dumpLines } from "@/lib/dailyStart";
import { destinationOf, overviewGroups, titleFor, type Destination } from "@/lib/overview";
import { searchTasks, similarTasks } from "@/lib/similarTasks";
import { submitQuickAdd } from "./QuickAdd";
import { STATUS_LABELS, type ApiTask } from "./types";
import { openTask } from "./taskActions";
import { addDays, fmtShort, todayLocal } from "./dates";

/**
 * 今日の始めの2つ目の手順(#390)。書き出した1行ずつを、登録済みと見比べながら仕分ける。
 * 先に登録済みを見る(似た題名・題名で探す・計画やプロジェクトごとの一覧)。同じ物があれば起票しない。
 * 無ければ、入れる計画・プロジェクトを選んで起票する。書いて済んだ物は消す。
 * 仕分けていない行は書きかけ(端末)に残り、次に書き出す時に続けられる
 */

/** 1つのまとまりで、開かずに見せる件数 */
const SHOWN = 5;

interface Counts {
  made: number;
  today: number;
  backlog: number;
  same: number;
  dropped: number;
}

/** 仕分けた数を、見渡す手順の頭に出す1文にする */
function summary(c: Counts, left: number): string {
  const parts = [
    c.made && `タスク ${c.made}件${c.today ? `(今日 ${c.today}件)` : ""}`,
    c.backlog && `いつか ${c.backlog}件`,
    c.same && `登録済みと同じ ${c.same}件`,
    c.dropped && `書いて済んだ ${c.dropped}件`,
  ].filter(Boolean);
  const head = parts.length ? `仕分けました: ${parts.join("・")}。` : "";
  return head + (left ? `残りの ${left}件は書きかけに残しました。次に書き出す時に続けられます。` : "");
}

/** 登録済みの1件。開いて中身を見られ、「これと同じ」で起票せずに済ませる */
function TaskRow({ t, busy, onSame }: { t: ApiTask; busy: boolean; onSame: (t: ApiTask) => void }) {
  return (
    <li>
      <button className="link-btn start-sort-task" onClick={() => openTask(t.id, t)}>
        {t.seq !== null && <span className="overview-seq">#{t.seq}</span>}
        {t.title}
      </button>
      <span className={`overview-status status-${t.status}`}>{STATUS_LABELS[t.status] ?? t.status}</span>
      {t.assigneeType === "ai" && <span className="overview-meta">AI担当</span>}
      {t.dueDate && <span className="overview-meta">締切 {fmtShort(t.dueDate)}</span>}
      <button className="btn start-sort-same" disabled={busy} onClick={() => onSame(t)}>
        これと同じ
      </button>
    </li>
  );
}

export default function StartSort({
  draft,
  onChange,
  tasks,
  onMade,
  onDone,
}: {
  draft: string;
  onChange: (text: string) => void;
  /** 見比べる登録済みの未完了 */
  tasks: ApiTask[];
  /** タスクを作った(登録済みを読み直す。後の行が、作った物とも見比べられる) */
  onMade: () => void;
  onDone: (note: string) => void;
}) {
  const lines = dumpLines(draft);
  const line = lines[0] ?? null;
  const [title, setTitle] = useState(line ?? "");
  const [query, setQuery] = useState("");
  const [dest, setDest] = useState<Destination | null>(null);
  // 1行ごとに、題名・探す言葉・入れ先を戻す(前の行の選び方を引きずらない)
  useEffect(() => {
    setTitle(line ?? "");
    setQuery("");
    setDest(null);
  }, [line]);
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const counts = useRef<Counts>({ made: 0, today: 0, backlog: 0, same: 0, dropped: 0 });
  const similar = useMemo(() => (line ? similarTasks(line, tasks, 5) : []), [line, tasks]);
  const found = useMemo(() => searchTasks(query, tasks), [query, tasks]);
  const { groups } = useMemo(() => overviewGroups(tasks), [tasks]);

  /** 1行を仕分け終えた。最後の1行なら次の手順へ */
  const settle = (text: string) => {
    if (!line) return;
    setError("");
    setNotice(text);
    const rest = dropDumpLine(draft, line);
    onChange(rest);
    if (dumpLines(rest).length === 0) onDone(summary(counts.current, 0));
  };

  const same = (t: ApiTask) => {
    counts.current.same++;
    settle(`「${line}」は、登録済みの #${t.seq} と同じにしました`);
  };

  const make = async (status: "todo" | "backlog", when: "today" | "tomorrow" | null) => {
    const t = titleFor(title, dest);
    if (!title.trim()) return setError("題名が空です。次にすることを書いてください");
    setBusy(true);
    const scheduledDate = when === "today" ? todayLocal() : when === "tomorrow" ? addDays(todayLocal(), 1) : undefined;
    const extra = {
      ...(scheduledDate ? { scheduledDate } : {}),
      ...(dest?.parentId ? { parentId: dest.parentId } : {}),
      ...(dest?.project ? { project: dest.project } : {}),
    };
    const r = await submitQuickAdd(t, status, undefined, Object.keys(extra).length ? extra : undefined);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    if (status === "backlog") counts.current.backlog++;
    else counts.current.made++;
    if (when === "today") counts.current.today++;
    if (r.added) onMade();
    const place = status === "backlog" ? "いつか(Backlog)" : when === "today" ? "今日" : when === "tomorrow" ? "明日" : "日付なし";
    settle(r.added ? `「${t}」をタスクにしました(${dest ? `${dest.title}・` : ""}${place})` : "送れなかったため送信待ちにしました。つながったら追加します");
  };

  if (!line) {
    return (
      <div className="weekly-card start-sort">
        <p>仕分ける物はありません。</p>
        <div className="weekly-actions">
          <button className="btn primary" onClick={() => onDone(summary(counts.current, 0))}>
            次へ
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="weekly-card start-sort">
      {notice && (
        <p className="start-sort-notice" role="status">
          {notice}
        </p>
      )}
      {/* 後回しは、画面下の判断ボタンから離して頭に置く(下にあると、親指で押し間違えた。#506) */}
      <p className="start-sort-left">
        あと <b>{lines.length}件</b>
        <button className="link-btn start-sort-later" disabled={busy} onClick={() => onDone(summary(counts.current, lines.length))}>
          残りは後で仕分ける
        </button>
      </p>
      <p className="start-sort-line">{line}</p>

      <section className="start-sort-existing" aria-label="登録済みと見比べる">
        <h3 className="start-sort-h">1. 登録済みに同じ事はありますか</h3>
        <input
          className="start-sort-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="登録済みを題名で探す"
          aria-label="登録済みを題名で探す"
        />
        {query.trim() ? (
          found.length > 0 ? (
            <ul className="start-sort-list">
              {found.map((t) => (
                <TaskRow key={t.id} t={t} busy={busy} onSame={same} />
              ))}
            </ul>
          ) : (
            <p className="start-sort-empty">「{query.trim()}」を含む登録済みはありません</p>
          )
        ) : similar.length > 0 ? (
          <>
            <p className="start-sort-sub">題名の似た登録済み</p>
            <ul className="start-sort-list">
              {similar.map((t) => (
                <TaskRow key={t.id} t={t} busy={busy} onSame={same} />
              ))}
            </ul>
          </>
        ) : (
          <p className="start-sort-empty">題名の似た登録済みはありません。題名で探すか、下の一覧で見られます</p>
        )}
        <button className="link-btn start-sort-all" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
          {showAll ? "計画・プロジェクトごとの一覧をたたむ" : "計画・プロジェクトごとに全部見る"}
        </button>
        {showAll &&
          groups.map((g) => {
            const all = open.has(g.key);
            const shown = all ? g.tasks : g.tasks.slice(0, SHOWN);
            const d = destinationOf(g);
            return (
              <section key={g.key} className={`overview-group overview-${g.kind}`}>
                <h4 className="overview-title">
                  {g.title}
                  <span className="nav-count">{g.tasks.length}</span>
                  {d && (
                    <button className="link-btn start-sort-into" disabled={busy} onClick={() => setDest(d)}>
                      ここに入れる
                    </button>
                  )}
                </h4>
                <ul className="start-sort-list">
                  {shown.map((t) => (
                    <TaskRow key={t.id} t={t} busy={busy} onSame={same} />
                  ))}
                </ul>
                {g.tasks.length > SHOWN && (
                  <button
                    className="link-btn overview-more"
                    onClick={() =>
                      setOpen((s) => {
                        const n = new Set(s);
                        if (all) n.delete(g.key);
                        else n.add(g.key);
                        return n;
                      })
                    }
                  >
                    {all ? "たたむ" : `ほか${g.tasks.length - SHOWN}件を見る`}
                  </button>
                )}
              </section>
            );
          })}
      </section>

      <section className="start-sort-new" aria-label="新しく起こす">
        <h3 className="start-sort-h">2. 無ければ、新しく起こす</h3>
        <label className="start-sort-label" htmlFor="start-sort-title">
          次にすることに直してから起こします(例: 確定申告 → 確定申告の書類を探す)
        </label>
        <input id="start-sort-title" className="start-sort-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} />
        <p className="start-sort-dest">
          入れ先: <b>{dest ? dest.title : "なし"}</b>
          {dest ? (
            <button className="link-btn" onClick={() => setDest(null)}>
              外す
            </button>
          ) : (
            <span className="start-sort-hint">(上の一覧の「ここに入れる」で、計画やプロジェクトに入れられます)</span>
          )}
        </p>
      </section>
      {error && (
        <p className="start-sort-error" role="alert">
          {error}
        </p>
      )}
      <div className="weekly-actions" role="group" aria-label="仕分け">
        <button className="btn primary" disabled={busy} onClick={() => void make("todo", "today")}>
          今日やる
        </button>
        <button className="btn" disabled={busy} onClick={() => void make("todo", "tomorrow")}>
          明日やる
        </button>
        <button className="btn" disabled={busy} onClick={() => void make("todo", null)}>
          日付なしでやる
        </button>
        <button className="btn" disabled={busy} onClick={() => void make("backlog", null)}>
          いつか(Backlog)
        </button>
        <button
          className="btn"
          disabled={busy}
          onClick={() => {
            counts.current.dropped++;
            settle(`「${line}」は、書いて済んだので消しました`);
          }}
        >
          書いて済んだ
        </button>
      </div>
    </div>
  );
}
