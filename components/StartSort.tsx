"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { dropDumpLine, dumpLines } from "@/lib/dailyStart";
import { similarTasks } from "@/lib/similarTasks";
import { submitQuickAdd } from "./QuickAdd";
import { STATUS_LABELS, type ApiTask } from "./types";
import { openTask } from "./taskActions";
import { addDays, todayLocal } from "./dates";

/**
 * 今日の始めの2つ目の手順(#390)。書き出した1行ずつを、タスクにする前に仕分ける。
 * 登録済みと同じ物は起票せず、やる物は次にすることへ直してから起票する。書いて済んだ物は消す。
 * 仕分けていない行は書きかけ(端末)に残り、次に書き出す時に続けられる
 */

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
  useEffect(() => setTitle(line ?? ""), [line]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const counts = useRef<Counts>({ made: 0, today: 0, backlog: 0, same: 0, dropped: 0 });
  const similar = useMemo(() => (line ? similarTasks(line, tasks) : []), [line, tasks]);

  /** 1行を仕分け終えた。最後の1行なら次の手順へ */
  const settle = (text: string) => {
    if (!line) return;
    setError("");
    setNotice(text);
    const rest = dropDumpLine(draft, line);
    onChange(rest);
    if (dumpLines(rest).length === 0) onDone(summary(counts.current, 0));
  };

  const make = async (status: "todo" | "backlog", when: "today" | "tomorrow" | null) => {
    const t = title.trim();
    if (!t) return setError("題名が空です。次にすることを書いてください");
    setBusy(true);
    const scheduledDate = when === "today" ? todayLocal() : when === "tomorrow" ? addDays(todayLocal(), 1) : undefined;
    const r = await submitQuickAdd(t, status, undefined, scheduledDate ? { scheduledDate } : undefined);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    if (status === "backlog") counts.current.backlog++;
    else counts.current.made++;
    if (when === "today") counts.current.today++;
    if (r.added) onMade();
    const place = status === "backlog" ? "いつか(Backlog)" : when === "today" ? "今日" : when === "tomorrow" ? "明日" : "日付なし";
    settle(r.added ? `「${t}」をタスクにしました(${place})` : "送れなかったため送信待ちにしました。つながったら追加します");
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
      <p className="start-sort-left">
        あと <b>{lines.length}件</b>
      </p>
      <label className="start-sort-label" htmlFor="start-sort-title">
        書き出した事。やるなら、次にすることに直してからタスクにします(例: 確定申告 → 確定申告の書類を探す)
      </label>
      <input id="start-sort-title" className="start-sort-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} />
      {similar.length > 0 && (
        <div className="start-sort-similar">
          <p>似ている登録済みのタスク</p>
          <ul>
            {similar.map((t) => (
              <li key={t.id}>
                <button className="link-btn start-sort-task" onClick={() => openTask(t.id, t)}>
                  #{t.seq} {t.title}
                </button>
                <span className="chip">{STATUS_LABELS[t.status] ?? t.status}</span>
                <button
                  className="btn start-sort-same"
                  disabled={busy}
                  onClick={() => {
                    counts.current.same++;
                    settle(`「${line}」は、登録済みの #${t.seq} と同じにしました`);
                  }}
                >
                  これと同じ
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p className="start-sort-error" role="alert">
          {error}
        </p>
      )}
      <button className="link-btn start-sort-later" disabled={busy} onClick={() => onDone(summary(counts.current, lines.length))}>
        残りは後で仕分ける
      </button>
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
