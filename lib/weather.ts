import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { JMA_CODES } from "./weatherCodes";

/**
 * カレンダーの天気(#330)。気象庁の天気予報を、3時間に1回だけ取りに行き、データベースに控える。
 * 家(文京区本郷)は東京都の「東京地方」に入る。気温は「東京」(大手町)の予報を使う。
 * 外に出るのは「どの地域の予報か」だけ。取れない時は絵を出さないだけにする(予定は見える)
 */
export const WEATHER_AREA = { office: "130000", area: "130010", point: "44132", name: "東京地方" } as const;

const sourceUrl = (office: string) => `https://www.jma.go.jp/bosai/forecast/data/forecast/${office}.json`;
/** 控えを新しくする間隔。気象庁は1日3回(5時・11時・17時)出す */
const REFRESH_MS = 3 * 3600_000;
/** 取れなかった時に、次に試すまでの間 */
const RETRY_MS = 15 * 60_000;
const META_KEY = `weather.jma.${WEATHER_AREA.office}`;

export type DayWeather = {
  date: string;
  code: string;
  /** 気象庁の天気の名前(例: 晴時々曇) */
  label: string;
  icon: string;
  /** 降水確率(%)。その日の残りの時間で一番高い値 */
  pop: number | null;
  max: number | null;
  min: number | null;
};

const BASE_LABEL = { 100: "晴", 200: "曇", 300: "雨", 400: "雪" } as const;

/** 天気の符号を、絵と名前にする。表に無い符号は、百の位(1=晴 2=曇 3=雨 4=雪)で決める。それ以外は曇とする */
export function weatherOf(code: string): { icon: string; label: string } {
  const known = JMA_CODES[code];
  const head = Number(code[0]);
  const base = known?.[0] ?? ((head >= 1 && head <= 4 ? head * 100 : 200) as 100 | 200 | 300 | 400);
  const label = known?.[1] ?? BASE_LABEL[base];
  let icon: string;
  // 雷は、雨・雪の日だけ絵にする(「晴山沿い雷雨」は、街では晴れ)
  if (base >= 300 && label.includes("雷")) icon = "⛈️";
  else if (base === 400) icon = label.startsWith("雪") ? "❄️" : "🌨️";
  else if (base === 300) icon = label.startsWith("晴") ? "🌦️" : "🌧️";
  else if (base === 200) icon = label.includes("晴") ? "⛅" : "☁️";
  else icon = label.includes("曇") ? "🌤️" : "☀️";
  return { icon, label };
}

type Area = { area?: { code?: string } } & Record<string, unknown>;
type Series = { timeDefines?: string[]; areas?: Area[] };

const dayOf = (t: string) => t.slice(0, 10);
const num = (v: unknown): number | null => (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const list = (a: Area | undefined, key: string): unknown[] => (Array.isArray(a?.[key]) ? (a[key] as unknown[]) : []);
const findArea = (s: Series | undefined, code: string) => s?.areas?.find((a) => a.area?.code === code);

/**
 * 気象庁の予報(forecast/<office>.json)を、日ごとの天気にする。today より前の日は捨てる。
 * - 1つ目(3日分。今日から)の天気・降水確率・気温を優先し、2つ目(週間。明日から7日)で埋める
 * - 降水確率は6時間ごとに出るので、その日の一番高い値にする(今日は残りの時間の分だけ出る)
 * - 3日分の気温は、9時の値が日中の最高、0時の値が朝の最低。今日の0時の値は朝を過ぎると最高と同じになるので使わない
 */
export function parseJma(json: unknown, today: string, area = WEATHER_AREA): DayWeather[] {
  if (!Array.isArray(json)) return [];
  const [short, week] = json as { timeSeries?: Series[] }[];
  const days = new Map<string, { code?: string; pop?: number | null; max?: number | null; min?: number | null }>();
  const at = (d: string) => {
    if (!days.has(d)) days.set(d, {});
    return days.get(d)!;
  };

  const wk = week?.timeSeries ?? [];
  const wkWx = findArea(wk[0], area.area);
  wk[0]?.timeDefines?.forEach((t, i) => {
    const code = list(wkWx, "weatherCodes")[i];
    if (typeof code !== "string" || !code) return;
    const d = at(dayOf(t));
    d.code = code;
    d.pop = num(list(wkWx, "pops")[i]);
  });
  const wkT = findArea(wk[1], area.point);
  wk[1]?.timeDefines?.forEach((t, i) => {
    const d = at(dayOf(t));
    d.max = num(list(wkT, "tempsMax")[i]) ?? d.max;
    d.min = num(list(wkT, "tempsMin")[i]) ?? d.min;
  });

  const st = short?.timeSeries ?? [];
  const stWx = findArea(st[0], area.area);
  st[0]?.timeDefines?.forEach((t, i) => {
    const code = list(stWx, "weatherCodes")[i];
    if (typeof code === "string" && code) at(dayOf(t)).code = code;
  });
  const stPop = findArea(st[1], area.area);
  const pops = new Map<string, number>();
  st[1]?.timeDefines?.forEach((t, i) => {
    const p = num(list(stPop, "pops")[i]);
    if (p !== null) pops.set(dayOf(t), Math.max(pops.get(dayOf(t)) ?? 0, p));
  });
  for (const [d, p] of pops) at(d).pop = p;
  const stT = findArea(st[2], area.point);
  st[2]?.timeDefines?.forEach((t, i) => {
    const v = num(list(stT, "temps")[i]);
    if (v === null) return;
    if (t.slice(11, 13) === "09") at(dayOf(t)).max = v;
    else if (dayOf(t) !== today) at(dayOf(t)).min = v;
  });

  return [...days.entries()]
    .filter(([d, v]) => d >= today && v.code)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({ date, code: v.code!, ...weatherOf(v.code!), pop: v.pop ?? null, max: v.max ?? null, min: v.min ?? null }));
}

type Cache = { fetchedAt: string; days: DayWeather[] };

function readCache(): Cache | null {
  const v = getDb().get<{ value: string }>(sql`SELECT value FROM meta WHERE key = ${META_KEY}`)?.value;
  if (!v) return null;
  try {
    return JSON.parse(v) as Cache;
  } catch {
    return null;
  }
}

function writeCache(c: Cache) {
  getDb().run(sql`INSERT INTO meta (key, value) VALUES (${META_KEY}, ${JSON.stringify(c)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}

export type Fetcher = (url: string) => Promise<unknown>;

const fetchJson: Fetcher = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

/** 日本時間の日付 */
const jstDate = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

let inflight: Promise<void> | null = null;
let lastTry = 0;

/** テスト用: 取りに行った時刻を忘れる */
export function resetWeather() {
  lastTry = 0;
  inflight = null;
}

/**
 * 今日から先の天気。控えが3時間より古い時だけ取りに行く(同時に来ても1回だけ)。
 * 取れなければ古い控えを返し、15分は取りに行かない
 */
export async function getWeather(now = new Date(), fetcher: Fetcher = fetchJson): Promise<{ days: DayWeather[]; fetchedAt: string | null }> {
  const today = jstDate(now);
  const cached = readCache();
  const stale = !cached || now.getTime() - Date.parse(cached.fetchedAt) > REFRESH_MS;
  if (stale && (inflight || now.getTime() - lastTry > RETRY_MS)) {
    if (!inflight) {
      lastTry = now.getTime();
      inflight = (async () => {
        try {
          const days = parseJma(await fetcher(sourceUrl(WEATHER_AREA.office)), today);
          if (days.length) writeCache({ fetchedAt: now.toISOString(), days });
        } catch (err) {
          console.error("weather: fetch failed", err instanceof Error ? err.message : err);
        } finally {
          inflight = null;
        }
      })();
    }
    await inflight;
  }
  const c = readCache();
  return { days: (c?.days ?? []).filter((d) => d.date >= today), fetchedAt: c?.fetchedAt ?? null };
}
