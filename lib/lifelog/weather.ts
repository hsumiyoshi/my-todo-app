import { sql } from "drizzle-orm";
import { getLifelogDb } from "./db";
import { addDays, weatherLabel, type LocationData, type WeatherDay } from "./model";

/**
 * 記録庫の天気(#497)。その日いた場所を約10km(緯度経度の小数1桁)に丸めて、Open-Meteo に日ごとの天気を聞き、lifelog_weather に残す。
 * 細かい位置は外へ出さない。聞けなかった日は天気なしで集計を出す(集計を止めない)
 */

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const ARCHIVE = "https://archive-api.open-meteo.com/v1/archive";
/** 予報の口は約92日前まで答える。それより古い日は過去の口に聞く */
export const FORECAST_PAST_DAYS = 90;
/** 2日より前の天気は確定とみなし、聞き直さない。それより新しい日は、3時間おいて聞き直す */
export const FINAL_AFTER_DAYS = 2;
export const REFRESH_MIN = 180;
const TIMEOUT_MS = 8000;

/** 約10kmに丸めた位置 */
export const cellOf = (p: { lat: number; lon: number }) => ({ lat: Math.round(p.lat * 10) / 10, lon: Math.round(p.lon * 10) / 10 });

/** その日の点から、一番多くいた丸めた位置。同じ数なら先に出た方 */
export function mainCell(points: { lat: number; lon: number }[]): { lat: number; lon: number } | null {
  const counts = new Map<string, { cell: { lat: number; lon: number }; n: number }>();
  for (const p of points) {
    const c = cellOf(p);
    const k = `${c.lat},${c.lon}`;
    const cur = counts.get(k);
    if (cur) cur.n++;
    else counts.set(k, { cell: c, n: 1 });
  }
  let best: { cell: { lat: number; lon: number }; n: number } | null = null;
  for (const v of counts.values()) if (!best || v.n > best.n) best = v;
  return best?.cell ?? null;
}

const dayStart = (day: string) => Date.parse(`${day}T00:00:00+09:00`);

/** その日の丸めた位置。その日に点が無ければ、その日より前の最後の点 */
function cellOfDay(day: string): { lat: number; lon: number } | null {
  const db = getLifelogDb();
  const pts = db.all<{ data: string }>(sql`SELECT data FROM lifelog_events WHERE kind = 'location' AND day = ${day}`).map((r) => JSON.parse(r.data) as LocationData);
  if (pts.length) return mainCell(pts);
  const last = db.get<{ data: string }>(
    sql`SELECT data FROM lifelog_events WHERE kind = 'location' AND at < ${new Date(dayStart(day)).toISOString()} ORDER BY at DESC, id DESC LIMIT 1`,
  );
  return last ? cellOf(JSON.parse(last.data) as LocationData) : null;
}

type Row = { day: string; code: number; tmax: number | null; tmin: number | null; precip: number | null; final: number; fetched_at: string };
const toWeather = (r: Row): WeatherDay => ({ code: r.code, label: weatherLabel(r.code), tmax: r.tmax, tmin: r.tmin, precipMm: r.precip });

/** 残っている天気。位置は返さない */
export function readWeather(days: string[]): Record<string, WeatherDay> {
  if (days.length === 0) return {};
  const rows = getLifelogDb().all<Row>(
    sql`SELECT day, code, tmax, tmin, precip, final, fetched_at FROM lifelog_weather WHERE day >= ${days.reduce((a, b) => (a < b ? a : b))} AND day <= ${days.reduce((a, b) => (a > b ? a : b))}`,
  );
  return Object.fromEntries(rows.filter((r) => days.includes(r.day)).map((r) => [r.day, toWeather(r)]));
}

/** 聞く口の URL。位置は小数1桁だけを渡す */
export function weatherUrl(cell: { lat: number; lon: number }, start: string, end: string, today: string): string {
  const base = start >= addDays(today, -FORECAST_PAST_DAYS) ? FORECAST : ARCHIVE;
  const q = new URLSearchParams({
    latitude: cell.lat.toFixed(1),
    longitude: cell.lon.toFixed(1),
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum",
    timezone: "Asia/Tokyo",
    start_date: start,
    end_date: end,
  });
  return `${base}?${q}`;
}

const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * 足りない天気を聞いて残す。今日より先の日は聞かない。確定した日と、3時間以内に聞いた日は聞き直さない。
 * 同じ丸めた位置の日はまとめて1回で聞く。失敗しても投げず、聞けた日数と失敗の数を返す
 */
export async function refreshWeather(days: string[], now = new Date(), fetchFn: typeof fetch = fetch): Promise<{ saved: number; failed: number }> {
  const today = new Date(now).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const db = getLifelogDb();
  const have = new Map(
    db.all<Row>(sql`SELECT day, code, tmax, tmin, precip, final, fetched_at FROM lifelog_weather`).filter((r) => days.includes(r.day)).map((r) => [r.day, r]),
  );
  const stale = (d: string) => {
    const r = have.get(d);
    return !r || (r.final === 0 && Date.parse(r.fetched_at) < now.getTime() - REFRESH_MIN * 60_000);
  };
  const groups = new Map<string, { cell: { lat: number; lon: number }; days: string[] }>();
  for (const d of days.filter((d) => d <= today && stale(d))) {
    const cell = cellOfDay(d);
    if (!cell) continue;
    const k = `${cell.lat},${cell.lon}`;
    const g = groups.get(k);
    if (g) g.days.push(d);
    else groups.set(k, { cell, days: [d] });
  }
  let saved = 0;
  let failed = 0;
  for (const { cell, days: ds } of groups.values()) {
    const sorted = [...ds].sort();
    try {
      const res = await fetchFn(weatherUrl(cell, sorted[0], sorted[sorted.length - 1], today), { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
      if (!res.ok) throw new Error(`weather ${res.status}`);
      const body = (await res.json()) as { daily?: Record<string, unknown[]> };
      const daily = body.daily;
      const time = Array.isArray(daily?.time) ? (daily.time as unknown[]) : [];
      time.forEach((t, i) => {
        if (typeof t !== "string" || !ds.includes(t)) return;
        const code = numOrNull(daily?.weather_code?.[i]);
        if (code === null) return;
        const final = t <= addDays(today, -FINAL_AFTER_DAYS) ? 1 : 0;
        db.run(sql`INSERT INTO lifelog_weather (day, lat, lon, code, tmax, tmin, precip, final, fetched_at)
          VALUES (${t}, ${cell.lat}, ${cell.lon}, ${code}, ${numOrNull(daily?.temperature_2m_max?.[i])}, ${numOrNull(daily?.temperature_2m_min?.[i])}, ${numOrNull(daily?.precipitation_sum?.[i])}, ${final}, ${now.toISOString()})
          ON CONFLICT(day) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, code = excluded.code, tmax = excluded.tmax, tmin = excluded.tmin,
            precip = excluded.precip, final = excluded.final, fetched_at = excluded.fetched_at`);
        saved++;
      });
    } catch {
      failed++;
    }
  }
  return { saved, failed };
}

/**
 * 週の7日の天気を聞いて残す。設定で止めていれば何もしない。
 * 環境の変数 LIFELOG_WEATHER=off でも止める(E2E のサーバーと、天気のサービスが止まった時のため)
 */
export async function refreshWeekWeather(weekStart: string, enabled: boolean, now = new Date()): Promise<void> {
  if (!enabled || process.env.LIFELOG_WEATHER === "off") return;
  await refreshWeather(
    Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    now,
  );
}

