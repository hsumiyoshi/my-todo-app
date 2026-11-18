"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { REFRESH_EVENT } from "./QuickAdd";
import { openTask } from "./taskActions";
import { FRAME_COLORS } from "./FrameCard";
import { fmtShort } from "./dates";
import type { ThemePlan, ThemeSummary, SingleTask } from "@/lib/themes";
import { NOTE_FIELDS, NOTE_LABELS, NOTE_MAX, type NoteField } from "@/lib/planNoteFields";

/**
 * テーマのページ(#736)。テーマごとに、走っている計画(段の並び・進み具合・次の段・メモ)と、
 * 計画に入っていないタスクをまとめて見る。人間は「どういう計画でタスクを切るか・切っているかを、
 * テーマ単体の切り口で整理・閲覧できる場所がない」と書いた。各タスクには番号とリンクを付ける(人間の注文)。
 * theme が無い時は一覧、ある時はそのテーマの1枚
 */

interface Data {
  themes: ThemeSummary[];
  categories: { id: string; name: string }[];
}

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

const planName = (p: ThemePlan) => (p.kind === "label" ? `【${p.title}】` : p.title);
const isDone = (status: string) => status === "done" || status === "archived";

/** テーマの一覧 */
function ThemeList({ data }: { data: Data }) {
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
            maxLength={NOTE_MAX}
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
          <span className={value ? "theme-note-value" : "theme-note-empty"}>{value || "まだ書いていません"}</span>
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
  return (
    <section className={`theme-plan ${open ? "open" : ""}`} aria-label={`計画 ${planName(plan)}`}>
      <button type="button" className="theme-plan-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="theme-plan-name">{planName(plan)}</span>
        <span className="theme-plan-purpose">{plan.note?.purpose ? `目的: ${plan.note.purpose}` : "目的が書かれていません"}</span>
        <span className="theme-plan-mini" aria-hidden>
          {plan.steps.map((s) => (
            <span key={s.id} className={isDone(s.status) ? "done" : plan.next?.id === s.id ? "next" : ""} />
          ))}
        </span>
        <span className="theme-plan-count">
          済み {plan.done} / {plan.total}
        </span>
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
  return (
    <li className="theme-single">
      <SeqLink id={t.id} seq={t.seq} />
      <span className="theme-step-title">{t.title}</span>
      {t.assigneeType === "ai" && <span className="chip">AI</span>}
      {t.dueDate && <span className="chip">締切 {fmtShort(t.dueDate)}</span>}
      {!t.dueDate && t.scheduledDate && <span className="chip">予定 {fmtShort(t.scheduledDate)}</span>}
    </li>
  );
}

/** 計画に入っていないタスクは、はじめは10件まで(多いテーマで、計画が見えなくならないように) */
const SINGLE_SHOW = 10;

function ThemePage({ data, theme, reload }: { data: Data; theme: ThemeSummary; reload: () => void }) {
  const [allSingles, setAllSingles] = useState(false);
  const singles = allSingles ? theme.singles : theme.singles.slice(0, SINGLE_SHOW);
  return (
    <div className={`theme-page ${colorOf(data, theme.id)}`}>
      <div className="theme-page-head">
        <Link href="/themes" className="link-btn">
          ‹ テーマの一覧
        </Link>
        <h2 className="theme-page-name">{theme.name}</h2>
        {theme.total > 0 && <Meter done={theme.done} total={theme.total} />}
      </div>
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
        テーマの名前と、どのタスクをどのテーマに入れるかは、<Link href="/frames">テーマの枠</Link>で変えます。
      </p>
    </div>
  );
}

export default function ThemesView({ theme }: { theme?: string }) {
  const { data, failed, reload } = useThemes();
  const current = data && theme ? data.themes.find((t) => slug(t) === theme) : undefined;
  return (
    <div className="themes-view">
      <div className="view-header">
        <h1 className="view-title">テーマ</h1>
      </div>
      {!data && <p className="theme-empty">{failed ? "読み込めませんでした。接続を確かめてください" : "読み込み中…"}</p>}
      {data && !theme && <ThemeList data={data} />}
      {data && theme && !current && <p className="theme-empty">そのテーマはありません</p>}
      {data && current && <ThemePage data={data} theme={current} reload={reload} />}
    </div>
  );
}
