"use client";

import { useMemo, useState } from "react";
import { overviewGroups } from "@/lib/overview";
import { STATUS_LABELS, type ApiTask } from "./types";
import { openTask } from "./taskActions";
import { fmtShort } from "./dates";
import { MergeBar, PickBox, PickToggle, usePick } from "./MergeTools";
import { SuggestPanel } from "./SuggestView";

/**
 * 今日の始めの2つ目の手順(#380)。登録済みの未完了を、計画・プロジェクトごとに短く並べて見渡す。
 * 決めるのは次の手順でする。ここでは全体を見て、抜けや重なりに気づくことだけをする
 */

/** 1つのまとまりで、開かずに見せる件数 */
const SHOWN = 5;

export default function StartOverview({
  tasks,
  note,
  left = 0,
  onResume,
  onNext,
  onChanged,
}: {
  tasks: ApiTask[];
  note?: string;
  /** 書き出して、まだ仕分けていない行の数(#506) */
  left?: number;
  /** 仕分けに戻る。「残りは後で仕分ける」を押し間違えた時に、すぐ戻れるようにする(#506) */
  onResume?: () => void;
  onNext: () => void;
  /** まとめた後に、登録済みを読み直す(#397) */
  onChanged?: () => void;
}) {
  const { groups, aiCount } = useMemo(() => overviewGroups(tasks), [tasks]);
  // 見渡して、同じ物・関連する物に気づいたら、その場でまとめる(#397)
  const pick = usePick();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const total = groups.reduce((n, g) => n + g.tasks.length, 0);

  return (
    <div className="weekly-card start-overview">
      {note && <p className="start-overview-note">{note}</p>}
      {left > 0 && onResume && (
        <button className="btn start-overview-resume" onClick={onResume}>
          仕分けに戻る(残り {left}件)
        </button>
      )}
      <p className="start-overview-total">
        自分の未完了は <b>{total}件</b> です。抜けている物や、もうやらない物が無いかを見ます。
      </p>
      {/* AIのおすすめ(#434)。AIが選んだ、気にかけたい物と、まだ無いことの提案。答えたら登録済みを読み直す */}
      <SuggestPanel onAnswered={onChanged} />
      <div className="merge-head">
        <PickToggle picking={pick.picking} onStart={pick.start} onStop={pick.stop} />
      </div>
      {groups.map((g) => {
        const all = open.has(g.key);
        const shown = all ? g.tasks : g.tasks.slice(0, SHOWN);
        return (
          <section key={g.key} className={`overview-group overview-${g.kind}`}>
            <h3 className="overview-title">
              {g.title}
              <span className="nav-count">{g.tasks.length}</span>
            </h3>
            <ul className="overview-list">
              {shown.map((t) => (
                <li key={t.id}>
                  {pick.picking && <PickBox task={t} picked={pick.picked.includes(t.id)} onToggle={() => pick.toggle(t.id)} />}
                  <button className="link-btn overview-task" onClick={() => openTask(t.id, t)}>
                    {t.seq !== null && <span className="overview-seq">#{t.seq}</span>}
                    {t.title}
                  </button>
                  <span className={`overview-status status-${t.status}`}>{STATUS_LABELS[t.status] ?? t.status}</span>
                  {t.waitingFor && <span className="overview-meta">待ち: {t.waitingFor}</span>}
                  {t.dueDate && <span className="overview-meta">締切 {fmtShort(t.dueDate)}</span>}
                </li>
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
      {aiCount > 0 && <p className="overview-ai">AIに任せている物は {aiCount}件です。中身はAIの画面で見ます。</p>}
      {pick.picking ? (
        <MergeBar
          className="weekly-actions merge-bar-inline"
          tasks={tasks}
          picked={pick.picked}
          onDone={() => {
            pick.stop();
            onChanged?.();
          }}
        />
      ) : (
        <div className="weekly-actions">
          <button className="btn primary" onClick={onNext}>
            見渡したので次へ
          </button>
        </div>
      )}
    </div>
  );
}
