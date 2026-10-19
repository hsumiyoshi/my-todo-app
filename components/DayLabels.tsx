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
  /** 期間の注記(旅行など)の何日目か */
  span?: { start: string; end: string; index: number; total: number };
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
/** 期間の注記は、続く日どうしが帯のようにつながって見えるよう、端だけ丸める */
const spanClass = (l: DayLabel) =>
  l.span
    ? ` span${l.span.index === 1 ? " span-start" : ""}${l.span.index === l.span.total ? " span-end" : ""}${
        // 続きの日(週の頭=日曜を除く。#285)。月のマスでは文字を隠して帯だけにする(細いマスで名前が何度も切れて並んだ)
        l.span.index > 1 && new Date(`${l.date}T00:00:00`).getDay() !== 0 ? " span-cont" : ""
      }`
    : "";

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
        <span
          key={`${l.kind}-${l.id ?? i}`}
          className={`day-badge ${l.kind}${spanClass(l)}`}
          title={l.span ? `${l.label}(${md(l.span.start)}〜${md(l.span.end)})` : l.yearly ? `${l.label}(毎年)` : l.label}
        >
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
  // 期間(旅行・出張など)。終わりの日を入れると、その日までの各日に出る
  const [endDate, setEndDate] = useState("");
  const [numbered, setNumbered] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changed = () => window.dispatchEvent(new CustomEvent(DAYS_EVENT));
  const add = async () => {
    const label = text.trim();
    if (!label) return;
    setError(null);
    const res = await fetch("/api/days", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date, label, yearly: yearly && !endDate, endDate: endDate || undefined, numbered: !!endDate && numbered }),
    }).catch(() => null);
    if (!res?.ok) {
      setError(((await res?.json().catch(() => null))?.error as string | undefined) ?? "保存できませんでした");
      return;
    }
    setText("");
    setYearly(false);
    setEndDate("");
    setNumbered(false);
    setAdding(false);
    changed();
  };
  const remove = async (l: DayLabel) => {
    const what = l.span
      ? `「${l.label.replace(/ \d+日目$/, "")}」(${md(l.span.start)}〜${md(l.span.end)} の${l.span.total}日分)`
      : `「${l.label}」${l.yearly ? "(毎年)" : ""}`;
    if (!l.id || !confirm(`${what}を消しますか?`)) return;
    await fetch(`/api/days/${l.id}`, { method: "DELETE" }).catch(() => null);
    changed();
  };

  return (
    <div className="day-notes">
      {labels?.map((l, i) => (
        <span key={`${l.kind}-${l.id ?? i}`} className={`day-badge ${l.kind}`}>
          {l.kind === "holiday" ? "🎌" : "🏷"} {l.label}
          {l.yearly && <span className="day-badge-yearly">毎年</span>}
          {l.span && (
            <span className="day-badge-yearly">
              {md(l.span.start)}〜{md(l.span.end)}
            </span>
          )}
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
            placeholder="どういう日?(例: 幼稚園の振替休日・香港旅行)"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void add();
              }
              if (e.key === "Escape") setAdding(false);
            }}
          />
          <label className="day-notes-end">
            〜
            <input
              type="date"
              value={endDate}
              min={date}
              aria-label="終わりの日(旅行・出張など何日も続く時)"
              onChange={(e) => setEndDate(e.target.value > date ? e.target.value : "")}
            />
          </label>
          {endDate ? (
            <label className="day-notes-yearly">
              <input type="checkbox" checked={numbered} onChange={(e) => setNumbered(e.target.checked)} />
              n日目を付ける
            </label>
          ) : (
            <label className="day-notes-yearly">
              <input type="checkbox" checked={yearly} onChange={(e) => setYearly(e.target.checked)} />
              毎年
            </label>
          )}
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
