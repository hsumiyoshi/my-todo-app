"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { REFRESH_EVENT } from "./QuickAdd";
import { openTask, patchTask, showToast } from "./taskActions";
import { usePolling } from "./usePolling";
import { PHONE_MQ } from "./phone";
import { MOOD_FACES, MOOD_LABELS } from "@/lib/lifelog/model";
import { BOTTLENECK_REASON, dayOf, linksGoal, PICKS, weekLabel, type Goal, type Move, type ThreePick } from "@/lib/todayThree";
import type { GoalCandidate, ThreeOverview } from "@/lib/three/overview";
import { THREE_ADD_EVENT, whoOf, type ThreeAddDetail } from "./planNext";

/**
 * 今日の3つ(#730)。ホームとAI画面の一番上に出すカード。
 * 朝はアプリが出す案を押して選び「これでいく」。日中は終えた物に印。夜(22時〜翌4時)は「今日をしめる」。
 * 週の始め(日曜。夜も出す)から「決めた」を押すまで、先週の結果と今週の目標の候補を上に出す。週は日曜〜土曜(#1164)。
 * 人間は「今日のはじめ・週次レビューが機能していない」と書き、押して試せる見本を見て「全部をまとめて作る」を選んだ
 */

const WEEK_DONE_KEY = (week: string) => `todo:three:week:${week}`;
const LATER_KEY = (date: string) => `todo:three:later:${date}`;
const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    // 覚えられない時は、この画面の中だけ
  }
};

/** 画面の時計で、今日の日付と夜かどうかを決める。1分ごとに見直す(22時・4時を跨いだら読み直す) */
function useDay() {
  const [day, setDay] = useState<{ date: string; evening: boolean } | null>(null);
  useEffect(() => {
    const tick = () =>
      setDay((cur) => {
        const next = dayOf(new Date());
        return cur && cur.date === next.date && cur.evening === next.evening ? cur : next;
      });
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, []);
  return day;
}

export function useThree(active = true) {
  const day = useDay();
  const [data, setData] = useState<ThreeOverview | null>(null);
  const load = useCallback(async () => {
    if (!day || !active) return;
    try {
      const r = await fetch(`/api/three?date=${day.date}&evening=${day.evening ? 1 : 0}`);
      if (r.ok) setData((await r.json()) as ThreeOverview);
    } catch {
      // つながらない時は、前に読んだ物のまま
    }
  }, [day, active]);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);
  usePolling(load, 60_000);
  const fresh = data && day && data.date === day.date && data.evening === day.evening ? data : null;
  return { data: fresh, reload: load };
}

const themeName = (d: ThreeOverview, id: string | null) => d.themes.find((t) => t.id === id)?.name ?? null;

/**
 * 3つの1つの下に出す、今週の目標。元にしたタスクか同じ計画の段ならその目標、無ければ同じテーマの目標。
 * 今日の1つが、どの目標のためかを毎日見えるようにする(見本の決まり)
 */
function GoalLine({ d, pick }: { d: ThreeOverview; pick: ThreePick }) {
  const g = pick.taskId ? linksGoal({ id: pick.taskId, title: pick.title }, d.weekGoals) : null;
  const goal = g ?? (pick.category ? d.weekGoals.find((x) => x.category === pick.category) : null);
  if (!goal) return null;
  return (
    <span className="three-goal">
      → 今週の目標{themeName(d, goal.category) ? `(${themeName(d, goal.category)})` : ""}: {goal.text}
    </span>
  );
}

function PickTitle({ pick }: { pick: ThreePick }) {
  return pick.taskId ? (
    <button type="button" className="three-title" onClick={() => openTask(pick.taskId!)}>
      {pick.title}
    </button>
  ) : (
    <span className="three-title">{pick.title}</span>
  );
}

/**
 * 3つの1つの下に出す、済んだら次にやる段(#878)。走っている計画の段だけ。
 * 今日の1つが、計画のどこを進めるのか・次は誰の番かを、依存図へ行かずに見せる
 */
function NextLine({ d, pick }: { d: ThreeOverview; pick: ThreePick }) {
  const n = pick.taskId ? d.unlocks?.[pick.taskId] : undefined;
  if (!n) return null;
  const who = whoOf(n);
  return (
    <span className="three-next">
      済むと → 次:{" "}
      <button type="button" className="three-next-title" onClick={() => openTask(n.id)}>
        {n.title}
      </button>
      ・<span className={who.ai ? "plan-who-ai" : undefined}>{who.label}</span>
      {n.blocked && <span className="three-next-wait">(ほかの前提も待つ)</span>}
    </span>
  );
}

/** ほかの欄から入れる1つが、3つ埋まっていた時の問い(#878)。行の「これと替える」で替える */
function SwapBar({ incoming, onCancel }: { incoming: ThreePick; onCancel: () => void }) {
  return (
    <div className="three-incoming" role="status">
      <span>「{incoming.title}」を、どれと替えますか</span>
      <button type="button" className="link-btn" onClick={onCancel}>
        やめる
      </button>
    </div>
  );
}

const sameTask = (a: ThreePick, b: ThreePick) => !!a.taskId && a.taskId === b.taskId;

/** 朝: 案を押して選ぶ。いちばん上が「いちばん大事な1つ」 */
function Decide({ d, reload, incoming, clearIncoming }: { d: ThreeOverview; reload: () => void; incoming: ThreePick | null; clearIncoming: () => void }) {
  const s = d.suggestion ?? { picks: [], more: [], rest: [] };
  // 決め直しの時は、前に選んだ3つから始める
  const [draft, setDraft] = useState<ThreePick[]>(() => (d.plan?.picks.length ? d.plan.picks : s.picks));
  // ほかの欄から入れる1つ(#878)。空きがあれば案の最後に足し、埋まっていれば、どれと替えるかを聞く
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    if (!incoming) return;
    const cur = draftRef.current;
    if (cur.some((x) => sameTask(x, incoming))) {
      showToast({ text: "もう今日の3つの案に入っています" });
      clearIncoming();
    } else if (cur.length < PICKS) {
      setDraft([...cur, incoming]);
      showToast({ text: "今日の3つの案に入れました。「これでいく」で決まります" });
      clearIncoming();
    }
  }, [incoming, clearIncoming]);
  const swapIn = incoming && draft.length >= PICKS && !draft.some((x) => sameTask(x, incoming)) ? incoming : null;
  const [swap, setSwap] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = new Set(draft.map((p) => p.taskId ?? `dump:${p.title}`));
  const others = [...s.picks, ...s.more].filter((p) => !chosen.has(p.taskId ?? `dump:${p.title}`));
  // ほかのタスク(#946)。理由の付かない、済んでいないタスクと、9件から溢れた物。どれも状況の札が付く
  const rest = (s.rest ?? []).filter((p) => !chosen.has(p.taskId ?? `dump:${p.title}`));
  const put = (i: number, p: ThreePick) => {
    setDraft((cur) => (i < cur.length ? cur.map((x, j) => (j === i ? p : x)) : [...cur, p]));
    setSwap(null);
  };
  const up = (i: number) => setDraft((cur) => (i === 0 ? cur : [...cur.slice(0, i - 1), cur[i], cur[i - 1], ...cur.slice(i + 1)]));
  const remove = (i: number) => setDraft((cur) => cur.filter((_, j) => j !== i));
  const decide = async () => {
    setBusy(true);
    const r = await fetch("/api/three", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: d.date, picks: draft }) });
    setBusy(false);
    if (!r.ok) {
      showToast({ text: ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "残せませんでした", tone: "error" });
      return;
    }
    window.dispatchEvent(new Event(REFRESH_EVENT));
    reload();
  };
  return (
    <>
      {draft.length === 0 && <p className="three-empty">今日の案はありません。下の候補から選ぶか、今日の始めで書き出してください</p>}
      {swapIn && <SwapBar incoming={swapIn} onCancel={clearIncoming} />}
      <ol className="three-list">
        {draft.map((p, i) => (
          <li key={p.taskId ?? `dump:${p.title}`} className={`three-row ${i === 0 ? "first" : ""}`}>
            <span className="three-no" aria-hidden>
              {i + 1}
            </span>
            <span className="three-body">
              <PickTitle pick={p} />
              <span className="three-meta">
                {i === 0 && <span className="chip three-top">いちばん大事</span>}
                {p.reason && <span className={`chip${p.reason.startsWith(BOTTLENECK_REASON) ? " chip-neck" : ""}`}>{p.reason}</span>}
                {themeName(d, p.category) && <span className="chip">{themeName(d, p.category)}</span>}
              </span>
              <GoalLine d={d} pick={p} />
              <NextLine d={d} pick={p} />
            </span>
            <span className="three-actions">
              {swapIn && (
                <button
                  type="button"
                  className="link-btn three-swap-in"
                  onClick={() => {
                    put(i, swapIn);
                    clearIncoming();
                  }}
                >
                  これと替える
                </button>
              )}
              {i > 0 && (
                <button type="button" className="link-btn" onClick={() => up(i)} aria-label={`${i + 1}番目を上へ`}>
                  上へ
                </button>
              )}
              <button type="button" className="link-btn" onClick={() => setSwap(swap === i ? null : i)} aria-expanded={swap === i}>
                替える
              </button>
              <button type="button" className="link-btn" onClick={() => remove(i)} aria-label={`${i + 1}番目を外す`}>
                外す
              </button>
            </span>
            {swap === i && (
              <Choices list={others} rest={rest} onPick={(x) => put(i, x)} />
            )}
          </li>
        ))}
      </ol>
      {draft.length < PICKS && (others.length > 0 || rest.length > 0) && (
        <details className="three-add">
          <summary>候補から足す({PICKS - draft.length}つまで)</summary>
          <Choices list={others} rest={rest} onPick={(x) => put(draft.length, x)} />
        </details>
      )}
      <div className="three-foot">
        <button type="button" className="btn primary" disabled={busy || draft.length === 0} onClick={() => void decide()}>
          これでいく
        </button>
        <Link href="/start" className="link-btn">
          書き出す・仕分ける(今日の始め)
        </Link>
      </div>
    </>
  );
}

function ChoiceList({ list, onPick }: { list: ThreePick[]; onPick: (p: ThreePick) => void }) {
  return (
    <ul className="three-choices">
      {list.map((p) => (
        <li key={p.taskId ?? `dump:${p.title}`}>
          <button type="button" className="three-choice" onClick={() => onPick(p)}>
            <span className="three-choice-title">{p.title}</span>
            {p.reason && <span className={`chip${p.reason.startsWith(BOTTLENECK_REASON) ? " chip-neck" : ""}`}>{p.reason}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * 「替える」「候補から足す」の候補。理由の付いた物を上に、ほかのタスク(#946)を、その下に畳んで出す。
 * 理由の付いた物が無い時は、ほかのタスクを開いて出す
 */
function Choices({ list, rest = [], onPick }: { list: ThreePick[]; rest?: ThreePick[]; onPick: (p: ThreePick) => void }) {
  if (!list.length && !rest.length) return <p className="three-empty">ほかの候補はありません</p>;
  return (
    <>
      {list.length > 0 && <ChoiceList list={list} onPick={onPick} />}
      {rest.length > 0 && (
        <details className="three-rest" open={!list.length}>
          <summary>ほかのタスクから選ぶ({rest.length}件)</summary>
          <ChoiceList list={rest} onPick={onPick} />
        </details>
      )}
    </>
  );
}

const isDone = (d: ThreeOverview, p: ThreePick) => !!p.taskId && d.status[p.taskId] === "done";

/** 日中: 決めた3つ。終えた物に印を押す(タスクも完了になる) */
function Day({ d, reload, incoming, clearIncoming }: { d: ThreeOverview; reload: () => void; incoming: ThreePick | null; clearIncoming: () => void }) {
  const picks = d.plan?.picks ?? [];
  /** 決めた3つを入れ替えて残す(#878。ほかの欄から入れた1つ) */
  const save = useCallback(
    async (next: ThreePick[], text: string) => {
      const r = await fetch("/api/three", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: d.date, picks: next }) });
      if (!r.ok) {
        showToast({ text: ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "残せませんでした", tone: "error" });
        return;
      }
      showToast({ text });
      reload();
    },
    [d.date, reload]
  );
  const picksRef = useRef(picks);
  picksRef.current = picks;
  useEffect(() => {
    if (!incoming) return;
    const cur = picksRef.current;
    if (cur.some((x) => sameTask(x, incoming))) {
      showToast({ text: "もう今日の3つに入っています" });
      clearIncoming();
    } else if (cur.length < PICKS) {
      clearIncoming();
      void save([...cur, incoming], "今日の3つに入れました");
    }
  }, [incoming, clearIncoming, save]);
  const swapIn = incoming && picks.length >= PICKS && !picks.some((x) => sameTask(x, incoming)) ? incoming : null;
  const done = picks.filter((p) => isDone(d, p)).length;
  const toggle = async (p: ThreePick) => {
    if (!p.taskId) return;
    const was = d.status[p.taskId];
    const r = await patchTask(p.taskId, { status: was === "done" ? "todo" : "done" }, { label: was === "done" ? "まだにしました" : "完了にしました" });
    if (r.ok) reload();
  };
  const redo = async () => {
    await fetch("/api/three", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ date: d.date }) });
    reload();
  };
  return (
    <>
      {swapIn && <SwapBar incoming={swapIn} onCancel={clearIncoming} />}
      <ol className="three-list decided">
        {picks.map((p, i) => {
          const ok = isDone(d, p);
          return (
            <li key={p.taskId ?? i} className={`three-row ${ok ? "done" : ""} ${i === 0 ? "first" : ""}`}>
              <button
                type="button"
                className="three-check"
                role="checkbox"
                aria-checked={ok}
                aria-label={`${p.title}を${ok ? "まだにする" : "完了にする"}`}
                onClick={() => void toggle(p)}
              >
                {ok ? "✓" : i + 1}
              </button>
              <span className="three-body">
                <PickTitle pick={p} />
                <GoalLine d={d} pick={p} />
                <NextLine d={d} pick={p} />
              </span>
              {swapIn && (
                <span className="three-actions">
                  <button
                    type="button"
                    className="link-btn three-swap-in"
                    onClick={() => {
                      clearIncoming();
                      void save(
                        picks.map((x, j) => (j === i ? swapIn : x)),
                        `「${p.title}」と替えました`
                      );
                    }}
                  >
                    これと替える
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {done === picks.length && picks.length > 0 && (
        <p className="three-all" role="status">
          今日の3つが終わりました
        </p>
      )}
      <div className="three-foot">
        <Link href={`/timeline?fill=${picks.filter((p) => p.taskId && !isDone(d, p)).map((p) => p.taskId).join(",")}`} className="btn small">
          時間に置く
        </Link>
        <button type="button" className="link-btn" onClick={() => void redo()}>
          決め直す
        </button>
      </div>
    </>
  );
}

const MOVE_LABELS = (date: string): Record<Move, string> => ({ tomorrow: "明日へ", week: weekLabel(date), drop: "やめる" });

/** 夜(22時〜翌4時): 今日をしめる。残った物の行き先・1行ずつの書き出し・気分。やらなくても困らない */
function Close({ d, reload }: { d: ThreeOverview; reload: () => void }) {
  const picks = d.plan?.decidedAt ? d.plan.picks : [];
  const left = picks.filter((p) => p.taskId && !isDone(d, p) && d.status[p.taskId!] !== "archived");
  const [moves, setMoves] = useState<Record<string, Move>>({});
  const [dumps, setDumps] = useState<string[]>(d.plan?.dumps ?? []);
  const [line, setLine] = useState("");
  const [mood, setMood] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const labels = MOVE_LABELS(d.date);
  const addLine = () => {
    const t = line.trim();
    if (!t) return;
    setDumps((cur) => [...cur, t]);
    setLine("");
  };
  const pickMood = async (n: number) => {
    setMood(n);
    const r = await fetch("/api/lifelog/mood", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ day: d.date, score: n }) });
    if (!r.ok) showToast({ text: "気分を残せませんでした", tone: "error" });
  };
  const close = async () => {
    setBusy(true);
    const r = await fetch("/api/three/close", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date: d.date, moves: Object.entries(moves).map(([taskId, to]) => ({ taskId, to })), dumps: line.trim() ? [...dumps, line.trim()] : dumps }),
    });
    setBusy(false);
    if (!r.ok) {
      showToast({ text: ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "しめられませんでした", tone: "error" });
      return;
    }
    setLine("");
    window.dispatchEvent(new Event(REFRESH_EVENT));
    reload();
  };
  return (
    <>
      {picks.length > 0 && (
        <p className="three-sum">
          今日の3つ: {picks.filter((p) => isDone(d, p)).length} / {picks.length} 済み
        </p>
      )}
      {left.length > 0 && (
        <ul className="three-moves" aria-label="残った物の行き先">
          {left.map((p) => (
            <li key={p.taskId} className="three-move">
              <PickTitle pick={p} />
              <span className="three-move-btns" role="group" aria-label={`${p.title}の行き先`}>
                {(Object.keys(labels) as Move[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`chip-btn ${moves[p.taskId!] === m ? "on" : ""}`}
                    aria-pressed={moves[p.taskId!] === m}
                    onClick={() => setMoves((cur) => ({ ...cur, [p.taskId!]: m }))}
                  >
                    {labels[m]}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="three-dump">
        <label className="three-dump-label" htmlFor="three-dump-input">
          気になる事を書き出す(1行書いて Enter。選ぶまで、朝の案に残る)
        </label>
        <div className="three-dump-chips">
          {dumps.map((t, i) => (
            <span key={`${t}-${i}`} className="three-dump-chip">
              {t}
              <button type="button" aria-label={`「${t}」を消す`} onClick={() => setDumps((cur) => cur.filter((_, j) => j !== i))}>
                ×
              </button>
            </span>
          ))}
        </div>
        <input
          id="three-dump-input"
          type="text"
          value={line}
          maxLength={100}
          placeholder="例: 歯医者を予約する"
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              addLine();
            }
          }}
        />
      </div>
      <div className="three-mood" role="group" aria-label="今日の気分">
        <span className="three-dump-label">今日の気分</span>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" className={`three-mood-btn ${mood === n ? "on" : ""}`} aria-pressed={mood === n} title={MOOD_LABELS[n]} aria-label={`気分 ${MOOD_LABELS[n]}`} onClick={() => void pickMood(n)}>
            {MOOD_FACES[n]}
          </button>
        ))}
      </div>
      <div className="three-foot">
        <button type="button" className="btn primary" disabled={busy} onClick={() => void close()}>
          {d.plan?.closedAt ? "しめ直す" : "今日をしめる"}
        </button>
        {d.plan?.closedAt && <span className="three-closed">しめました</span>}
        <span className="three-note">やらなくても大丈夫です。次の朝の案は出ます</span>
      </div>
    </>
  );
}

/**
 * 候補や決めた目標の元のタスクを、タスクの窓で開く(#1169)。人間は「タスク名からだと思い出せない場合があるので、
 * タスクモーダルを開けるようにしてほしい」と書いた。候補の札を押すと目標に決まるので、開く印は札の横に分けて置く
 */
function Peek({ id, text }: { id: string; text: string }) {
  return (
    <button type="button" className="link-btn three-week-peek" aria-label={`${text}の中身を見る`} onClick={() => openTask(id)}>
      中身
    </button>
  );
}

/** 週の始め(日曜。夜も)から「決めた」まで: 先週の結果と、テーマごとに今週の目標を1つ押す */
function WeekGoals({ d, reload, onHide }: { d: ThreeOverview; reload: () => void; onHide: (scope: "week" | "today") => void }) {
  const wp = d.weekPrompt!;
  const [writing, setWriting] = useState<Record<string, string>>({});
  const save = async (category: string, c: { text: string; taskId?: string | null; plan?: string | null }) => {
    const r = await fetch("/api/three/goals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "week", period: d.weekStart, category, text: c.text, taskId: c.taskId ?? null, plan: c.plan ?? null }),
    });
    if (!r.ok) {
      showToast({ text: ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "残せませんでした", tone: "error" });
      return;
    }
    setWriting((cur) => ({ ...cur, [category]: "" }));
    reload();
  };
  const lw = wp.lastWeek;
  return (
    <section className="three-week" aria-label="今週の目標を選ぶ">
      <div className="three-week-head">
        <strong>今週の目標を選ぶ</strong>
        <span className="three-week-last">週は日曜〜土曜。日曜は夜も選べます</span>
        <span className="three-week-last">
          先週: 決めた日 {lw.days}日・3つのうち終えた {lw.done} / {lw.picked}・目標につながる物を入れた日 {lw.goalDays}日
        </span>
      </div>
      {d.themes.map((t) => {
        const current = d.weekGoals.find((g) => g.category === t.id);
        const cands: GoalCandidate[] = wp.candidates[t.id] ?? [];
        const yg = d.yearGoals.find((g) => g.category === t.id);
        return (
          <div key={t.id} className="three-week-theme">
            <span className="three-week-name">{t.name}</span>
            {yg && <span className="three-week-year">今年: {yg.text}</span>}
            {current && (
              <span className="three-week-set">
                今週: {current.text}
                {current.taskId && <Peek id={current.taskId} text={current.text} />}
                <button type="button" className="link-btn" onClick={() => void save(t.id, { text: "" })}>
                  外す
                </button>
              </span>
            )}
            {!current && (
              <span className="three-week-cands">
                {cands.map((c) => (
                  <span key={`${c.from}-${c.text}`} className="three-week-cand">
                    <button type="button" className="chip-btn" onClick={() => void save(t.id, c)}>
                      {c.text}
                    </button>
                    {c.taskId && <Peek id={c.taskId} text={c.text} />}
                  </span>
                ))}
                <input
                  type="text"
                  className="three-week-input"
                  placeholder="書いて Enter"
                  aria-label={`${t.name}の今週の目標を書く`}
                  maxLength={100}
                  value={writing[t.id] ?? ""}
                  onChange={(e) => setWriting((cur) => ({ ...cur, [t.id]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && (writing[t.id] ?? "").trim()) void save(t.id, { text: writing[t.id] });
                  }}
                />
              </span>
            )}
          </div>
        );
      })}
      <div className="three-foot">
        <button type="button" className="btn small primary" onClick={() => onHide("week")}>
          決めた
        </button>
        <button type="button" className="link-btn" onClick={() => onHide("today")}>
          あとで
        </button>
      </div>
    </section>
  );
}

/**
 * 今年と今週の目標を、テーマごとに並べる(#1171)。「決めた」の後も、ホームとAI画面の今日の3つの下に残す。
 * 人間は「今年の目標・今週の目標は、決めた後もホライズンとか普段使うページで見えるようにしておいてほしい」と書き、
 * 「今日の3つの下に今年と今週を並べ、ほかの画面の上の1行にも今週を出す」を選んだ(質問575)
 */
function GoalsLine({ d }: { d: ThreeOverview }) {
  const rows = d.themes
    .map((t) => ({ theme: t, year: d.yearGoals.find((g) => g.category === t.id), week: d.weekGoals.find((g: Goal) => g.category === t.id) }))
    .filter((r) => r.year || r.week);
  if (!rows.length) return null;
  return (
    <dl className="three-goals" aria-label="今年と今週の目標">
      {rows.map(({ theme, year, week }) => (
        <div key={theme.id} className="three-goals-row">
          <dt className="three-goals-theme">{theme.name}</dt>
          <dd className="three-goals-texts">
            {year && <span className="three-goals-year">今年: {year.text}</span>}
            <span className="three-goals-week">今週: {week ? week.text : "まだ選んでいません"}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** AI画面のカードを開いているかを、端末に覚える鍵(fold の時だけ使う) */
const FOLD_KEY = "todo:three:ai-open";

/**
 * fold: AI画面で使う。スマホでは1行にたたんでおき、押すと開く(頼む欄を画面の下へ押し出さないように。
 * e2e ph427 が見つけた)。広い画面では開いておく。開け閉めは端末に覚える
 */
export default function TodayThree({ fold = false }: { fold?: boolean }) {
  const { data: d, reload } = useThree();
  const [open, setOpen] = useState(true);
  // AI画面(fold)では、今週の目標の欄を1行にしておき、押すとその場で開く。開いたままだと約250pxあり、
  // 高さ680pxほどの画面では、下のAIの列が画面の外へ押し出された(#750)。ホームでは、はじめから開く
  const [weekOpen, setWeekOpen] = useState(!fold);
  useEffect(() => {
    if (!fold) return;
    const saved = read(FOLD_KEY);
    setOpen(saved !== null ? saved === "1" : !window.matchMedia(PHONE_MQ).matches);
  }, [fold]);
  // ほかの欄(走っている計画)から入れる1つ(#878)。たたんでいれば開き、決める前は案に、決めた後は3つに入れる
  const [incoming, setIncoming] = useState<ThreePick | null>(null);
  const clearIncoming = useCallback(() => setIncoming(null), []);
  const ref = useRef<HTMLElement>(null);
  const dRef = useRef(d);
  dRef.current = d;
  useEffect(() => {
    const on = (e: Event) => {
      const det = (e as CustomEvent<ThreeAddDetail>).detail;
      const cur = dRef.current;
      if (!det || !cur) return;
      det.handled = true;
      if (cur.evening) {
        det.evening = true;
        return;
      }
      setOpen(true);
      setIncoming(det.pick);
      ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    window.addEventListener(THREE_ADD_EVENT, on);
    return () => window.removeEventListener(THREE_ADD_EVENT, on);
  }, []);
  // 端末に覚えた「決めた・あとで」を読むまでは、今週の目標の欄を出さない(一瞬出て消えるのを避ける)
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    if (d) setHidden(read(WEEK_DONE_KEY(d.weekStart)) === "done" || read(LATER_KEY(d.date)) === "1");
  }, [d?.weekStart, d?.date]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return null;
  const decided = !!d.plan?.decidedAt;
  // 夜に出すかはサーバーが決める(日曜の夜だけ候補を返す。#1164)
  const showWeek = !!d.weekPrompt && !hidden && open;
  const md = `${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8, 10))}`;
  const picks = decided ? d.plan!.picks : [];
  const summary = d.evening ? "1分・やりたい日だけ" : decided ? `${picks.filter((p) => isDone(d, p)).length} / ${picks.length} 済み` : "まだ決めていません";
  const toggle = () =>
    setOpen((v) => {
      write(FOLD_KEY, v ? "0" : "1");
      return !v;
    });
  return (
    <section ref={ref} className={`today-three ${d.evening ? "evening" : ""} ${open ? "" : "folded"}`} aria-label={d.evening ? "今日をしめる" : "今日の3つ"}>
      {showWeek &&
        (weekOpen ? (
          <WeekGoals
            d={d}
            reload={reload}
            onHide={(scope) => {
              write(scope === "week" ? WEEK_DONE_KEY(d.weekStart) : LATER_KEY(d.date), scope === "week" ? "done" : "1");
              setHidden(true);
            }}
          />
        ) : (
          <button type="button" className="three-week-line" aria-expanded={false} onClick={() => setWeekOpen(true)}>
            <strong>今週の目標を選ぶ</strong>
            <span className="three-week-last">テーマごとに1つ押す</span>
            <span className="three-week-open">開く</span>
          </button>
        ))}
      <div className="three-head">
        <h2 className="three-heading">{d.evening ? "今日をしめる" : "今日の3つ"}</h2>
        <span className="three-date">{md}</span>
        {!open && <span className="three-yesterday">{summary}</span>}
        {open && !d.evening && d.yesterday && (
          <span className="three-yesterday">
            昨日: 3つのうち {d.yesterday.done} / {d.yesterday.picked} 済み{d.yesterday.closed ? "・しめた" : ""}
          </span>
        )}
        {fold && (
          <button type="button" className="link-btn three-fold" aria-expanded={open} onClick={toggle}>
            {open ? "たたむ" : "開く"}
          </button>
        )}
      </div>
      {open && !showWeek && <GoalsLine d={d} />}
      {open &&
        (d.evening ? (
          <Close d={d} reload={reload} />
        ) : decided ? (
          <Day d={d} reload={reload} incoming={incoming} clearIncoming={clearIncoming} />
        ) : (
          <Decide key={d.date} d={d} reload={reload} incoming={incoming} clearIncoming={clearIncoming} />
        ))}
    </section>
  );
}

/**
 * ホームとAI画面以外の上に出す、今日の3つの1行(#730。前の「今日の始め」の1行を置き換えた)。
 * アプリは前に開いていた画面で開く事が多い(#359)。決める前は「決める」、決めた後は済んだ数と次の1つ、夜は「しめる」。
 * 3つが全部済んだら出さない。「後で」は3時間だけ隠す
 */
const NO_THREE_BANNER = /^\/(ai|start|weekly|process|capture|security|suggest|tasks\/.*)?$/;
const BANNER_LATER_KEY = "todo:three:banner-later";

export function ThreeBanner() {
  const pathname = usePathname();
  const off = NO_THREE_BANNER.test(pathname);
  // ホームとAI画面ではカードが読むので、ここでは読まない
  const { data: d } = useThree(!off);
  const [later, setLater] = useState(true);
  useEffect(() => setLater(Number(read(BANNER_LATER_KEY) ?? 0) > Date.now()), [pathname]);
  if (off || later || !d) return null;
  const picks = d.plan?.decidedAt ? d.plan.picks : [];
  const done = picks.filter((p) => isDone(d, p)).length;
  // 3つを終えた日は、出さない。今週の目標がある時だけは、目標を見せるために出す(#1171)
  if (!d.evening && picks.length > 0 && done === picks.length && !d.weekGoals.length) return null;
  const next = picks.find((p) => !isDone(d, p));
  // 今週の目標(#1171)。ほかの画面でも目標が見えるよう、短く1つにつなげて出す
  const weekText = d.weekGoals.map((g) => g.text).join(" ・ ");
  const hide = () => {
    write(BANNER_LATER_KEY, String(Date.now() + 3 * 3600_000));
    setLater(true);
  };
  return (
    <section className="three-banner" aria-label={d.evening ? "今日をしめる" : "今日の3つ"}>
      <span className="three-banner-title">{d.evening ? "今日をしめる" : "今日の3つ"}</span>
      <span className="three-banner-text">
        {d.evening
          ? "1分・やりたい日だけ"
          : picks.length === 0
            ? "まだ決めていません"
            : `${done} / ${picks.length} 済み`}
        {!d.evening && next && (
          <>
            {" ・ 次: "}
            {next.taskId ? (
              <button type="button" className="link-btn three-banner-next" onClick={() => openTask(next.taskId!)}>
                {next.title}
              </button>
            ) : (
              next.title
            )}
          </>
        )}
      </span>
      {weekText && (
        <span className="three-banner-goals" title={`今週の目標: ${weekText}`}>
          今週: {weekText}
        </span>
      )}
      {(d.evening || picks.length === 0) && (
        <Link href="/" className="btn small primary">
          {d.evening ? "しめる" : "決める"}
        </Link>
      )}
      <button type="button" className="link-btn three-banner-later" onClick={hide}>
        後で
      </button>
    </section>
  );
}
