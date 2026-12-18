"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { REFRESH_EVENT } from "./QuickAdd";
import { openTask, showToast } from "./taskActions";
import { FRAME_COLORS } from "./FrameCard";
import { fmtShort } from "./dates";
import type { ThemePlan, ThemeSummary, SingleTask } from "@/lib/themes";
import { NOTE_FIELDS, NOTE_LABELS, noteMax, planDisplayName, type NoteField } from "@/lib/planNoteFields";
import { dayOf, goalWeekOf } from "@/lib/todayThree";

/**
 * テーマのページ(#736)。テーマごとに、走っている計画(段の並び・進み具合・次の段・メモ)と、
 * 計画に入っていないタスクをまとめて見る。人間は「どういう計画でタスクを切るか・切っているかを、
 * テーマ単体の切り口で整理・閲覧できる場所がない」と書いた。各タスクには番号とリンクを付ける(人間の注文)。
 * theme が無い時は一覧、ある時はそのテーマの1枚
 */

interface Data {
  themes: ThemeSummary[];
  categories: { id: string; name: string }[];
  /** 人間が手で直した物(#752)。印を付けるのに使う */
  fixed?: { tasks: string[]; labels: string[]; plans: string[] };
}

/**
 * 紐づけを手で直す(#752)。テーマのページの計画・段・計画に入っていないタスクから使う。
 * 直した物は、AIの自動の決まりより先に効き、AIは上書きしない(サーバーが守る)
 */
interface FixCtx {
  data: Data;
  /** 今開いているテーマ(「テーマなし」は null) */
  theme: ThemeSummary;
  run: (body: Record<string, string>, done: string) => Promise<void>;
}
const Fix = createContext<FixCtx | null>(null);

/** 計画に入れられる計画: 同じテーマの、【名前】と親子の計画(前提のつながりは、前提の欄でつなぐ) */
const joinable = (t: ThemeSummary) => t.plans.filter((p) => p.kind !== "deps");

/** テーマを選ぶ欄。選ぶとすぐ直す(今のテーマは出さない) */
function ThemePick({ label, onPick }: { label: string; onPick: (categoryId: string) => void }) {
  const ctx = useContext(Fix)!;
  return (
    <select className="theme-fix-pick" value="" aria-label={label} onChange={(e) => e.target.value && onPick(e.target.value)}>
      <option value="">テーマを変える…</option>
      {ctx.data.categories
        .filter((c) => c.id !== ctx.theme.id)
        .map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
    </select>
  );
}

const FixedChip = () => <span className="chip theme-fixed">手で直した</span>;

/** URL に使うテーマの ID。どのテーマにも入らない物は "none" */
const slug = (t: ThemeSummary) => t.id ?? "none";

function useThemes() {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/themes");
      if (!res.ok) throw new Error(String(res.status));
      setData((await res.json()) as Data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);
  return { data, failed, reload: load };
}

/** テーマごとの今年と今週の目標(#730)。テーマのページにも出す(#751 の B)。目標は人間の画面だけが読む */
interface Goals {
  year: Map<string, string>;
  week: Map<string, string>;
}
function useGoals(): Goals | null {
  const [goals, setGoals] = useState<Goals | null>(null);
  useEffect(() => {
    // 今日の3つと同じく、朝4時で日を区切る
    const { date } = dayOf(new Date());
    const read = async (kind: "year" | "week", period: string) => {
      const res = await fetch(`/api/three/goals?kind=${kind}&period=${period}`);
      if (!res.ok) throw new Error(String(res.status));
      const j = (await res.json()) as { goals: { category: string; text: string }[] };
      return new Map(j.goals.map((g) => [g.category, g.text]));
    };
    void (async () => {
      try {
        const [year, week] = await Promise.all([read("year", date.slice(0, 4)), read("week", goalWeekOf(date))]);
        setGoals({ year, week });
      } catch {
        // 読めない時は、目標の行を出さない(計画とタスクは、そのまま見られる)
      }
    })();
  }, []);
  return goals;
}

function colorOf(data: Data, id: string | null): string {
  const i = data.categories.findIndex((c) => c.id === id);
  return i < 0 ? "" : `frame-c${i % FRAME_COLORS}`;
}

/** 番号のリンク。押すとタスクが開く */
function SeqLink({ id, seq }: { id: string; seq: number | null }) {
  return (
    <button type="button" className="theme-seq" onClick={() => openTask(id)} aria-label={seq !== null ? `#${seq} を開く` : "タスクを開く"}>
      {seq !== null ? `#${seq}` : "開く"}
    </button>
  );
}

function Meter({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="theme-meter">
      <div className="theme-meter-track" aria-hidden>
        <div className="theme-meter-fill" style={{ width: `${pct}%` }} />
      </div>
      <span>
        済み {done} / {total}
      </span>
    </div>
  );
}

/** 計画の名前。名前の欄(#1501)があればそれ、無ければタスクから見つけた名前 */
const planName = (p: ThemePlan) => planDisplayName(p, p.note);
/** 名前の欄がある時の、段の題名での呼び方(【目利き】など)。名前と段を結び付けるために、薄く添える */
const origName = (p: ThemePlan) => (p.note?.name ? (p.kind === "label" ? `【${p.title}】` : p.title) : null);
const isDone = (status: string) => status === "done" || status === "archived";

/** テーマの一覧 */
function ThemeList({ data, goals }: { data: Data; goals: Goals | null }) {
  return (
    <div className="theme-list">
      {data.themes.map((t) => {
        const next = t.plans.find((p) => p.next);
        return (
          <Link key={slug(t)} href={`/themes/${slug(t)}`} className={`theme-card ${colorOf(data, t.id)}`}>
            <span className="theme-card-name">{t.name}</span>
            <span className="theme-card-counts">
              走っている計画 {t.plans.length} ・ 計画に入っていないタスク {t.singles.length}
            </span>
            {goals && t.id && (
              <span className="theme-card-goals">
                <span>今年: {goals.year.get(t.id) ?? "まだ書いていません"}</span>
                <span>今週: {goals.week.get(t.id) ?? "まだ選んでいません"}</span>
              </span>
            )}
            {t.total > 0 && <Meter done={t.done} total={t.total} />}
            {next?.next && (
              <span className="theme-card-next">
                次 {planName(next)} {next.next.seq !== null ? `#${next.next.seq} ` : ""}
                {next.next.title}
              </span>
            )}
          </Link>
        );
      })}
    </div>
  );
}

/** 計画のメモの1欄。押すと1行の入力になる */
function NoteLine({ plan, field, onSaved }: { plan: ThemePlan; field: NoteField; onSaved: () => void }) {
  const value = plan.note?.[field] ?? "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");
  const save = async () => {
    const res = await fetch("/api/plans/note", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: plan.key, [field]: draft }),
    });
    if (!res.ok) {
      setError(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "残せませんでした");
      return;
    }
    setEditing(false);
    setError("");
    onSaved();
  };
  return (
    <div className="theme-note-line">
      <span className="theme-note-label">{NOTE_LABELS[field]}</span>
      {editing ? (
        <span className="theme-note-edit">
          <input
            type="text"
            value={draft}
            maxLength={noteMax(field)}
            aria-label={`${NOTE_LABELS[field]}を書く`}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void save();
              if (e.key === "Escape") setEditing(false);
            }}
          />
          <button type="button" className="btn small primary" onClick={() => void save()}>
            残す
          </button>
          <button type="button" className="btn small" onClick={() => setEditing(false)}>
            やめる
          </button>
          {error && <span className="theme-note-error">{error}</span>}
        </span>
      ) : (
        <>
          <span className={value ? "theme-note-value" : "theme-note-empty"}>
            {value || (field === "name" ? "まだ付けていません(タスクから見つけた名前を出しています)" : "まだ書いていません")}
          </span>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setDraft(value);
              setEditing(true);
            }}
            aria-label={`${NOTE_LABELS[field]}を${value ? "書き直す" : "書く"}`}
          >
            {value ? "書き直す" : "書く"}
          </button>
        </>
      )}
    </div>
  );
}

function PlanCard({ plan, onSaved }: { plan: ThemePlan; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const ctx = useContext(Fix);
  const fixed = ctx?.data.fixed;
  const planFixed =
    !!fixed &&
    (plan.kind === "label"
      ? fixed.labels.includes(plan.title)
      : plan.kind === "parent"
        ? !!plan.parentId && fixed.tasks.includes(plan.parentId)
        : plan.steps.length > 0 && plan.steps.every((s) => fixed.tasks.includes(s.id)));
  // 前提のつながりの計画は、段の出入りをここでは扱わない(前提の欄で直す)
  const canLeave = plan.kind !== "deps";
  return (
    <section className={`theme-plan ${open ? "open" : ""}`} aria-label={`計画 ${planName(plan)}`}>
      <button type="button" className="theme-plan-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="theme-plan-name">
          {planName(plan)}
          {origName(plan) && <span className="theme-plan-orig">{origName(plan)}</span>}
        </span>
        <span className="theme-plan-purpose">{plan.note?.purpose ? `目的: ${plan.note.purpose}` : "目的が書かれていません"}</span>
        <span className="theme-plan-mini" aria-hidden>
          {plan.steps.map((s) => (
            <span key={s.id} className={isDone(s.status) ? "done" : plan.next?.id === s.id ? "next" : ""} />
          ))}
        </span>
        <span className="theme-plan-count">
          済み {plan.done} / {plan.total}
        </span>
        {planFixed && <FixedChip />}
        <span className="theme-plan-chevron" aria-hidden>
          {open ? "▾" : "▸"}
        </span>
      </button>
      {!open && plan.next && (
        <div className="theme-plan-next">
          次 <SeqLink id={plan.next.id} seq={plan.next.seq} /> {plan.next.title}
        </div>
      )}
      {open && (
        <div className="theme-plan-body">
          {ctx && (
            <div className="theme-fix-row">
              <ThemePick
                label={`${planName(plan)} のテーマを変える`}
                onPick={(c) => void ctx.run({ action: "planTheme", plan: plan.key, categoryId: c }, "計画のテーマを変えました")}
              />
            </div>
          )}
          {plan.parentId && (
            <div className="theme-plan-parent">
              親のタスク <SeqLink id={plan.parentId} seq={plan.parentSeq} />
            </div>
          )}
          <div className="theme-notes">
            {NOTE_FIELDS.map((f) => (
              <NoteLine key={f} plan={plan} field={f} onSaved={onSaved} />
            ))}
          </div>
          <ol className="theme-steps" aria-label="段(作った順)">
            {plan.steps.map((s) => {
              const done = isDone(s.status);
              const next = plan.next?.id === s.id;
              return (
                <li key={s.id} className={`theme-step ${done ? "done" : next ? "next" : ""}`}>
                  <span className="theme-step-mark" aria-label={done ? "済み" : next ? "次" : "残り"}>
                    {done ? "✓" : next ? "▶" : s.step}
                  </span>
                  <SeqLink id={s.id} seq={s.seq} />
                  <span className="theme-step-title">{s.title}</span>
                  {s.blocked && !done && <span className="chip">前提待ち</span>}
                  <span className="chip">{s.assigneeType === "ai" ? "AI" : "あなた"}</span>
                  {s.dueDate && !done && <span className="chip">締切 {fmtShort(s.dueDate)}</span>}
                  {ctx?.data.fixed?.plans.includes(s.id) && <FixedChip />}
                  {ctx && canLeave && (
                    <button
                      type="button"
                      className="link-btn theme-fix-leave"
                      aria-label={`${s.seq !== null ? `#${s.seq}` : s.title} を計画から外す`}
                      onClick={() => void ctx.run({ action: "leave", taskId: s.id, plan: plan.key }, "計画から外しました")}
                    >
                      計画から外す
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

function SingleRow({ t }: { t: SingleTask }) {
  const ctx = useContext(Fix);
  const plans = ctx ? joinable(ctx.theme) : [];
  const name = t.seq !== null ? `#${t.seq}` : t.title;
  return (
    <li className="theme-single">
      <SeqLink id={t.id} seq={t.seq} />
      <span className="theme-step-title">{t.title}</span>
      {t.assigneeType === "ai" && <span className="chip">AI</span>}
      {t.dueDate && <span className="chip">締切 {fmtShort(t.dueDate)}</span>}
      {!t.dueDate && t.scheduledDate && <span className="chip">予定 {fmtShort(t.scheduledDate)}</span>}
      {ctx && (ctx.data.fixed?.tasks.includes(t.id) || ctx.data.fixed?.plans.includes(t.id)) && <FixedChip />}
      {ctx && (
        <span className="theme-fix-row">
          <ThemePick label={`${name} のテーマを変える`} onPick={(c) => void ctx.run({ action: "theme", taskId: t.id, categoryId: c }, "テーマを変えました")} />
          {plans.length > 0 && (
            <select
              className="theme-fix-pick theme-fix-join"
              value=""
              aria-label={`${name} を計画に入れる`}
              onChange={(e) => e.target.value && void ctx.run({ action: "join", taskId: t.id, plan: e.target.value }, "計画に入れました")}
            >
              <option value="">計画に入れる…</option>
              {plans.map((p) => (
                <option key={p.key} value={p.key}>
                  {planName(p)}
                </option>
              ))}
            </select>
          )}
        </span>
      )}
    </li>
  );
}

/** 計画に入っていないタスクは、はじめは10件まで(多いテーマで、計画が見えなくならないように) */
const SINGLE_SHOW = 10;

/** テーマの目標の2行。無い時は、どこで決めるかを書く */
function GoalsBlock({ goals, id }: { goals: Goals; id: string }) {
  const year = goals.year.get(id);
  const week = goals.week.get(id);
  return (
    <dl className="theme-goals" aria-label="このテーマの目標">
      <div>
        <dt>今年の目標</dt>
        <dd>
          {year ?? (
            <>
              まだ書いていません。<Link href="/lifeplan">ライフプランの画面</Link>で書きます
            </>
          )}
        </dd>
      </div>
      <div>
        <dt>今週の目標</dt>
        <dd>{week ?? "まだ選んでいません。週は日曜〜土曜で、日曜の夜(かその週の朝)にホームの上で選びます"}</dd>
      </div>
    </dl>
  );
}

function ThemePage({ data, theme, goals, reload }: { data: Data; theme: ThemeSummary; goals: Goals | null; reload: () => void }) {
  const [allSingles, setAllSingles] = useState(false);
  const singles = allSingles ? theme.singles : theme.singles.slice(0, SINGLE_SHOW);
  const run = async (body: Record<string, string>, done: string) => {
    try {
      const res = await fetch("/api/themes/fix", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) {
        showToast({ text: ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "直せませんでした", tone: "error" });
        return;
      }
      showToast({ text: `${done}(テーマの設定の「手で直した物」から戻せます)` });
    } catch {
      showToast({ text: "直せませんでした。接続を確かめてください", tone: "error" });
    }
    reload();
  };
  return (
    <Fix.Provider value={{ data, theme, run }}>
    <div className={`theme-page ${colorOf(data, theme.id)}`}>
      <div className="theme-page-head">
        <Link href="/themes" className="link-btn">
          ‹ テーマの一覧
        </Link>
        <h2 className="theme-page-name">{theme.name}</h2>
        {theme.total > 0 && <Meter done={theme.done} total={theme.total} />}
      </div>
      {goals && theme.id && <GoalsBlock goals={goals} id={theme.id} />}
      <h3 className="theme-sec">走っている計画({theme.plans.length})</h3>
      {theme.plans.length === 0 && <p className="theme-empty">走っている計画はありません</p>}
      {theme.plans.map((p) => (
        <PlanCard key={p.key} plan={p} onSaved={reload} />
      ))}
      <h3 className="theme-sec">計画に入っていないタスク({theme.singles.length})</h3>
      {theme.singles.length === 0 && <p className="theme-empty">ありません</p>}
      <ul className="theme-singles">
        {singles.map((t) => (
          <SingleRow key={t.id} t={t} />
        ))}
      </ul>
      {theme.singles.length > SINGLE_SHOW && (
        <button type="button" className="link-btn" onClick={() => setAllSingles((v) => !v)}>
          {allSingles ? "少なく出す" : `ほか ${theme.singles.length - SINGLE_SHOW}件を出す`}
        </button>
      )}
      <p className="theme-foot">
        テーマの名前と、どのタスクをどのテーマに入れるかは、<Link href="/frames">テーマの設定</Link>で変えます。1件ずつ直す時は、計画やタスクの「テーマを変える」を使います。
      </p>
    </div>
    </Fix.Provider>
  );
}

export default function ThemesView({ theme }: { theme?: string }) {
  const { data, failed, reload } = useThemes();
  const goals = useGoals();
  const current = data && theme ? data.themes.find((t) => slug(t) === theme) : undefined;
  return (
    <div className="themes-view">
      <div className="page-header">
        <h1 className="view-title">テーマ</h1>
        <div className="header-tools">
          {/* テーマの名前・ルール・週の枠を決める画面(#751 の A で「テーマの枠」から呼び直した) */}
          <Link href="/frames" className="header-link theme-settings-link">
            テーマの設定
          </Link>
        </div>
      </div>
      {!data && <p className="theme-empty">{failed ? "読み込めませんでした。接続を確かめてください" : "読み込み中…"}</p>}
      {data && !theme && <ThemeList data={data} goals={goals} />}
      {data && theme && !current && <p className="theme-empty">そのテーマはありません</p>}
      {data && current && <ThemePage data={data} theme={current} goals={goals} reload={reload} />}
    </div>
  );
}
