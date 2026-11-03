"use client";

import { DOW_RECUR, NTH_RECUR, nthOfDate, recurLabel, WEEKDAY_NAMES } from "@/lib/recur";

/**
 * 繰り返しの選び方(#473)。決まった物は選ぶだけ。曜日指定・第N◯曜日・間隔は、選ぶと下に細かい指定が出る。
 * 書き方は lib/recur.ts。選んだ時の初めの値は、予定日(無ければ締切・今日)の曜日と第何週に合わせる
 */

const FIXED: [string, string][] = [
  ["", "なし"],
  ["day", "毎日"],
  ["weekday", "平日"],
  ["week", "毎週"],
  ["2w", "2週ごと"],
  ["month", "毎月"],
  ["monthend", "毎月末日"],
  ["lastbizday", "毎月の最終営業日"],
  ["12m", "毎年"],
];

type Mode = "fixed" | "dow" | "nth" | "every";

const modeOf = (v: string): Mode =>
  DOW_RECUR.test(v) ? "dow" : NTH_RECUR.test(v) ? "nth" : FIXED.some(([k]) => k === v) ? "fixed" : /^[1-9]\d?[dwm]$/.test(v) ? "every" : "fixed";

const UNITS: [string, string][] = [
  ["d", "日ごと"],
  ["w", "週ごと"],
  ["m", "か月ごと"],
];

export default function RecurPicker({ value, onChange, baseDate }: { value: string; onChange: (v: string) => void; baseDate: string }) {
  const mode = modeOf(value);
  const weekday = new Date(`${baseDate}T00:00:00`).getDay();
  const dow = value.match(DOW_RECUR)?.[1] ?? "";
  const nth = value.match(NTH_RECUR);
  const every = value.match(/^(\d+)([dwm])$/);
  const pick = (v: string) => {
    if (v === "__dow") onChange(`dow:${weekday}`);
    else if (v === "__nth") onChange(`nth:${nthOfDate(baseDate)}${weekday}`);
    else if (v === "__every") onChange("3d");
    else onChange(v);
  };
  const toggleDay = (d: number) => {
    const next = dow.includes(String(d)) ? dow.replace(String(d), "") : dow + d;
    // 曜日を全部外すことはできない(繰り返しが無くなる。やめる時は「なし」を選ぶ)
    if (next) onChange(`dow:${[...next].sort().join("")}`);
  };
  return (
    <div className="recur-picker">
      <select
        value={mode === "fixed" ? value : `__${mode}`}
        onChange={(e) => pick(e.target.value)}
        aria-label="繰り返し"
        title="完了すると次回分がBacklog+予定日で作られ、日が来るとTodoに浮上する"
      >
        {FIXED.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
        <option value="__dow">曜日を選ぶ…</option>
        <option value="__nth">毎月 第N◯曜日…</option>
        <option value="__every">間隔を決める…</option>
        {mode === "fixed" && value && !FIXED.some(([k]) => k === value) && <option value={value}>{recurLabel(value)}</option>}
      </select>
      {mode === "dow" && (
        <div className="recur-days" role="group" aria-label="繰り返す曜日">
          {WEEKDAY_NAMES.map((name, d) => (
            <button key={d} type="button" className={`recur-day ${dow.includes(String(d)) ? "on" : ""}`} aria-pressed={dow.includes(String(d))} onClick={() => toggleDay(d)}>
              {name}
            </button>
          ))}
        </div>
      )}
      {mode === "nth" && nth && (
        <div className="recur-detail">
          <select value={nth[1]} onChange={(e) => onChange(`nth:${e.target.value}${nth[2]}`)} aria-label="何番目">
            {["1", "2", "3", "4"].map((n) => (
              <option key={n} value={n}>
                第{n}
              </option>
            ))}
            <option value="L">最終</option>
          </select>
          <select value={nth[2]} onChange={(e) => onChange(`nth:${nth[1]}${e.target.value}`)} aria-label="曜日">
            {WEEKDAY_NAMES.map((name, d) => (
              <option key={d} value={String(d)}>
                {name}曜
              </option>
            ))}
          </select>
        </div>
      )}
      {mode === "every" && every && (
        <div className="recur-detail">
          <input
            type="number"
            min={1}
            max={99}
            value={every[1]}
            aria-label="間隔"
            onChange={(e) => {
              const n = Math.max(1, Math.min(99, Math.round(Number(e.target.value) || 1)));
              onChange(`${n}${every[2]}`);
            }}
          />
          <select value={every[2]} onChange={(e) => onChange(`${every[1]}${e.target.value}`)} aria-label="単位">
            {UNITS.map(([u, label]) => (
              <option key={u} value={u}>
                {label}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
