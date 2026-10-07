"use client";

import { useCallback, useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";

/** その日がどういう日か(祝日と注記)。サーバーの DayLabel と同じ形 */
export interface DayLabel {
  date: string;
  label: string;
  kind: "holiday" | "note";
  id?: number;
  yearly?: boolean;
}

/** 注記を足した・消した時の合図(開いている画面のすべてで読み直す) */
const DAYS_EVENT = "todo:days-changed";

/** from〜to の祝日と注記を、日付ごとに読む */
export function useDayLabels(from: string | null, to: string | null): Map<string, DayLabel[]> {
  const [map, setMap] = useState<Map<string, DayLabel[]>>(new Map());
  const load = useCallback(() => {
    if (!from || !to) return;
    fetch(`/api/days?from=${from}&to=${to}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { days?: DayLabel[] } | null) => {
        if (!d?.days) return;
        const m = new Map<string, DayLabel[]>();
        for (const x of d.days) m.set(x.date, [...(m.get(x.date) ?? []), x]);
        setMap(m);
      })
      .catch(() => {
        // 読めなくても予定は見える(どういう日かが出ないだけ)
      });
  }, [from, to]);
  useEffect(() => {
    load();
    window.addEventListener(DAYS_EVENT, load);
    window.addEventListener(REFRESH_EVENT, load);
    return () => {
      window.removeEventListener(DAYS_EVENT, load);
      window.removeEventListener(REFRESH_EVENT, load);
    };
  }, [load]);
  return map;
}

/** 祝日か(日付の数字を赤くする) */
export const isHoliday = (labels: DayLabel[] | undefined) => !!labels?.some((l) => l.kind === "holiday");

/** 日付の横に出す小さな札。祝日は🎌、注記は🏷 */
export function DayBadges({ labels, max }: { labels: DayLabel[] | undefined; max?: number }) {
  if (!labels?.length) return null;
  const shown = max ? labels.slice(0, max) : labels;
  return (
    <span className="day-badges">
      {shown.map((l, i) => (
        <span key={`${l.kind}-${l.id ?? i}`} className={`day-badge ${l.kind}`} title={l.yearly ? `${l.label}(毎年)` : l.label}>
          {l.kind === "holiday" ? "🎌" : "🏷"} {l.label}
        </span>
      ))}
      {max && labels.length > max && <span className="day-badge more">+{labels.length - max}</span>}
    </span>
  );
}

/**
 * 日表示の見出しの下: その日の祝日と注記を並べ、注記を足す・消す。
 * 例:「幼稚園の振替休日」「遠足」「娘の誕生日(毎年)」
 */
export function DayNotesEditor({ date, labels }: { date: string; labels: DayLabel[] | undefined }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [yearly, setYearly] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changed = () => window.dispatchEvent(new CustomEvent(DAYS_EVENT));
  const add = async () => {
    const label = text.trim();
    if (!label) return;
    setError(null);
    const res = await fetch("/api/days", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date, label, yearly }),
    }).catch(() => null);
    if (!res?.ok) {
      setError(((await res?.json().catch(() => null))?.error as string | undefined) ?? "保存できませんでした");
      return;
    }
    setText("");
    setYearly(false);
    setAdding(false);
    changed();
  };
  const remove = async (l: DayLabel) => {
    if (!l.id || !confirm(`「${l.label}」${l.yearly ? "(毎年)" : ""}を消しますか?`)) return;
    await fetch(`/api/days/${l.id}`, { method: "DELETE" }).catch(() => null);
    changed();
  };

  return (
    <div className="day-notes">
      {labels?.map((l, i) => (
        <span key={`${l.kind}-${l.id ?? i}`} className={`day-badge ${l.kind}`}>
          {l.kind === "holiday" ? "🎌" : "🏷"} {l.label}
          {l.yearly && <span className="day-badge-yearly">毎年</span>}
          {l.kind === "note" && (
            <button type="button" className="day-badge-x" aria-label={`「${l.label}」を消す`} onClick={() => void remove(l)}>
              ×
            </button>
          )}
        </span>
      ))}
      {adding ? (
        <span className="day-notes-form">
          <input
            autoFocus
            value={text}
            maxLength={40}
            onChange={(e) => setText(e.target.value)}
            placeholder="どういう日?(例: 幼稚園の振替休日)"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void add();
              }
              if (e.key === "Escape") setAdding(false);
            }}
          />
          <label className="day-notes-yearly">
            <input type="checkbox" checked={yearly} onChange={(e) => setYearly(e.target.checked)} />
            毎年
          </label>
          <button type="button" className="btn small" onClick={() => void add()} disabled={!text.trim()}>
            付ける
          </button>
          <button type="button" className="btn small ghost" onClick={() => setAdding(false)}>
            やめる
          </button>
        </span>
      ) : (
        <button type="button" className="day-notes-add" onClick={() => setAdding(true)}>
          ＋ どういう日かを書く
        </button>
      )}
      {error && <span className="day-notes-error">{error}</span>}
    </div>
  );
}
