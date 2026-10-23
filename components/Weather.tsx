"use client";

import { useEffect, useState } from "react";

/** その日の天気。サーバーの DayWeather と同じ形(#330) */
export interface DayWeather {
  date: string;
  code: string;
  label: string;
  icon: string;
  pop: number | null;
  max: number | null;
  min: number | null;
}

/** 開いている画面のすべてで1つの控えを使う。1時間たったら読み直す(サーバーも3時間に1回しか取りに行かない) */
const KEEP_MS = 3600_000;
let cache: { at: number; map: Map<string, DayWeather> } | null = null;
let loading: Promise<Map<string, DayWeather>> | null = null;

function loadWeather(): Promise<Map<string, DayWeather>> {
  if (cache && Date.now() - cache.at < KEEP_MS) return Promise.resolve(cache.map);
  loading ??= fetch("/api/weather")
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { days?: DayWeather[] } | null) => {
      const map = new Map((d?.days ?? []).map((w) => [w.date, w]));
      cache = { at: Date.now(), map };
      return map;
    })
    // 読めなくても予定は見える(天気の絵が出ないだけ)
    .catch(() => cache?.map ?? new Map<string, DayWeather>())
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** 日付ごとの天気(今日から7日先まで。予報の無い日は入らない) */
export function useWeather(): Map<string, DayWeather> {
  const [map, setMap] = useState<Map<string, DayWeather>>(() => cache?.map ?? new Map());
  useEffect(() => {
    let alive = true;
    loadWeather().then((m) => alive && setMap(m));
    return () => {
      alive = false;
    };
  }, []);
  return map;
}

/** 名前・降水確率・気温を1行の文にする(絵の title と、1日の画面の行で使う) */
export function weatherText(w: DayWeather): string {
  const temps = [w.max !== null ? `最高${w.max}℃` : null, w.min !== null ? `最低${w.min}℃` : null].filter(Boolean).join(" ");
  return [w.label, w.pop !== null ? `降水${w.pop}%` : null, temps || null].filter(Boolean).join(" ・ ");
}

/** カレンダーの日付の横に出す絵。週の表示では降水確率も添える */
export function WeatherMark({ w, withPop = false }: { w: DayWeather | undefined; withPop?: boolean }) {
  if (!w) return null;
  return (
    <span className="wx-mark" title={`${weatherText(w)}(気象庁・東京地方)`} aria-label={weatherText(w)}>
      <span className="wx-icon">{w.icon}</span>
      {withPop && w.pop !== null && <span className="wx-pop">{w.pop}%</span>}
    </span>
  );
}

/** 1日の画面に出す天気の行 */
export function WeatherLine({ w }: { w: DayWeather | undefined }) {
  if (!w) return null;
  return (
    <p className="wx-line">
      <span className="wx-icon">{w.icon}</span> {weatherText(w)}
      <span className="wx-source">気象庁・東京地方</span>
    </p>
  );
}
