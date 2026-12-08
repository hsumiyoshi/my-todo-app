import { sql } from "drizzle-orm";
import { ValidationError } from "../tasks";
import { getLifelogDb } from "./db";
import {
  OUTSIDE,
  UNKNOWN_PLACE,
  addDays,
  weekStartOf,
  type AppData,
  type HealthData,
  type LifelogPlace,
  type LocationData,
  type MoodData,
  type SleepEstimate,
  type WeatherDay,
  type WebData,
  type WeekDay,
  type WeekSummary,
  type WeeklySettings,
} from "./model";
import { getMeta, jstDay, putMeta } from "./store";
import { distanceM, findStays } from "./trackMap";
import { placeIndex } from "./places";
import { readWeather } from "./weather";
import type { VoiceWeek } from "../voice/model";
import { voiceWeek } from "../voice/week";

/**
 * 記録庫の週の集計(#448)。人間は毎週、記録を見る前に数を予想し、記録と比べる。比べる表は事業AIが書く。
 * そのため、週の集計の数だけは AI も読める(MCP の lifelog_week。人間が #447 で B を選んだ)。
 * 返すのは数と、人間が付けた名札の名前・アプリ名だけ。緯度経度・URL・題名・場所名・名札の位置・決済は返さない
 */

const MIN = 60_000;
const DAY = 86_400_000;
/** 位置の点の空きがこれより長い時は、超えた分を「不明」にする(電源が切れていた時など) */
export const PLACE_MAX_GAP_MIN = 24 * 60;
/** 誤差がこれより大きい点は、場所の時間に使わない(m) */
export const PLACE_MAX_ACCURACY_M = 200;
/** 閲覧1件に数える時間の上限。次の閲覧が早ければ、そこまで */
export const WEB_MAX_MIN = 10;
/** アプリの「開いた」から「閉じた」までに数える時間の上限。「閉じた」が届かない時は WEB_MAX_MIN まで */
export const APP_MAX_MIN = 3 * 60;

/** 睡眠を探す窓。前の日の18時から、その日の14時まで(日本時間)。空きは3〜16時間だけを睡眠とみなす(#497) */
export const SLEEP_FROM_HOUR = -6;
export const SLEEP_TO_HOUR = 14;
export const SLEEP_MIN_GAP_MIN = 3 * 60;
export const SLEEP_MAX_GAP_MIN = 16 * 60;

export const WEEK_METHOD =
  "数え方: 場所は点から次の点までを前の点の名札で数え(24時間を超える空きは不明)、副業は閲覧を次の閲覧まで(10分まで)とアプリの開いた〜閉じたを足す(重なりは1回)。睡眠は、前の日の18時〜その日の14時のアプリと閲覧の記録の、一番長い空き(3〜16時間)";

// ---- 設定 ----

const SETTINGS_KEY = "weekly_settings";
const DEFAULT_SETTINGS: WeeklySettings = {
  places: [],
  sideJob: { hosts: [], apps: [] },
  aiRead: true,
  // 人間が #497 で「天気。…いれといて」と頼んだので、既定で聞く
  weather: true,
  // 人間が #1203 で案 C(数と、記録庫に渡す週の要点)を選んだので、既定で渡す
  voiceShare: true,
};
/** 名札の半径(m)の範囲 */
export const PLACE_RADIUS = { min: 30, max: 2000, default: 150 };
const MAX_PLACES = 20;
const MAX_MARKS = 50;

export function getWeeklySettings(): WeeklySettings {
  const s = getMeta<Partial<WeeklySettings>>(SETTINGS_KEY);
  return {
    places: s?.places ?? DEFAULT_SETTINGS.places,
    sideJob: { hosts: s?.sideJob?.hosts ?? [], apps: s?.sideJob?.apps ?? [] },
    aiRead: s?.aiRead ?? DEFAULT_SETTINGS.aiRead,
    weather: s?.weather ?? DEFAULT_SETTINGS.weather,
    voiceShare: s?.voiceShare ?? DEFAULT_SETTINGS.voiceShare,
  };
}

/** サイトの印を、比べる形(小文字のホスト名)に直す。「https://claude.ai/chat」も「claude.ai」にする */
export function normalizeHost(v: string): string | null {
  const t = v.trim().toLowerCase();
  if (!t) return null;
  let host = t;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(t) ? t : `https://${t}`).hostname;
  } catch {
    return null;
  }
  return /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(host) ? host : null;
}

/** 画面から送られた設定を確かめて残す。名札の名前は重ねない。「外」「不明」は名札にできない */
export function saveWeeklySettings(input: unknown): WeeklySettings {
  if (!input || typeof input !== "object") throw new ValidationError("設定は JSON のオブジェクトで送ってください");
  const o = input as Record<string, unknown>;
  const cur = getWeeklySettings();
  const next: WeeklySettings = { ...cur, sideJob: { ...cur.sideJob } };
  if (o.places !== undefined) {
    if (!Array.isArray(o.places) || o.places.length > MAX_PLACES) throw new ValidationError(`名札は${MAX_PLACES}個までです`);
    const names = new Set<string>();
    next.places = o.places.map((x) => {
      const p = (x ?? {}) as Record<string, unknown>;
      const name = typeof p.name === "string" ? p.name.trim().slice(0, 20) : "";
      if (!name) throw new ValidationError("名札の名前を書いてください");
      if (name === OUTSIDE || name === UNKNOWN_PLACE) throw new ValidationError(`「${name}」は名札にできません`);
      if (names.has(name)) throw new ValidationError(`名札「${name}」が重なっています`);
      names.add(name);
      const lat = Number(p.lat);
      const lon = Number(p.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
        throw new ValidationError("名札の位置が正しくありません");
      const r = p.radiusM === undefined ? PLACE_RADIUS.default : Number(p.radiusM);
      if (!Number.isFinite(r) || r < PLACE_RADIUS.min || r > PLACE_RADIUS.max)
        throw new ValidationError(`名札の半径は${PLACE_RADIUS.min}〜${PLACE_RADIUS.max}mです`);
      return { name, lat, lon, radiusM: Math.round(r) };
    });
  }
  if (o.sideJob !== undefined) {
    const sj = (o.sideJob ?? {}) as Record<string, unknown>;
    const list = (v: unknown, what: string) => {
      if (v === undefined) return null;
      if (!Array.isArray(v) || v.length > MAX_MARKS) throw new ValidationError(`副業の${what}は${MAX_MARKS}個までです`);
      return v.filter((x): x is string => typeof x === "string");
    };
    const hosts = list(sj.hosts, "サイト");
    if (hosts) {
      next.sideJob.hosts = [
        ...new Set(
          hosts.map((h) => {
            const n = normalizeHost(h);
            if (!n) throw new ValidationError(`サイト「${h.slice(0, 40)}」が読めません。claude.ai のように書いてください`);
            return n;
          }),
        ),
      ];
    }
    const apps = list(sj.apps, "アプリ");
    if (apps) next.sideJob.apps = [...new Set(apps.map((a) => a.trim().slice(0, 100)).filter(Boolean))];
  }
  if (o.aiRead !== undefined) {
    if (typeof o.aiRead !== "boolean") throw new ValidationError("aiRead は true か false で送ってください");
    next.aiRead = o.aiRead;
  }
  if (o.weather !== undefined) {
    if (typeof o.weather !== "boolean") throw new ValidationError("weather は true か false で送ってください");
    next.weather = o.weather;
  }
  if (o.voiceShare !== undefined) {
    if (typeof o.voiceShare !== "boolean") throw new ValidationError("voiceShare は true か false で送ってください");
    next.voiceShare = o.voiceShare;
  }
  putMeta(SETTINGS_KEY, next);
  return next;
}

// ---- 数え方(データベースに触らない) ----

type Span = [number, number, string];

/** 日本時間のその日の0時(ミリ秒) */
const dayStart = (day: string) => Date.parse(`${day}T00:00:00+09:00`);

/** 点がどの名札の範囲にあるか。重なる時は近い方。どれにも入らなければ「外」 */
export function placeOf(p: { lat: number; lon: number }, places: LifelogPlace[]): string {
  let best: { name: string; d: number } | null = null;
  for (const pl of places) {
    const d = distanceM(p, pl);
    if (d <= pl.radiusM && (!best || d < best.d)) best = { name: pl.name, d };
  }
  return best?.name ?? OUTSIDE;
}

/**
 * 場所の区間。点から次の点までを、前の点の名札にする。最後の点は to まで続く。
 * 空きが PLACE_MAX_GAP_MIN を超えた分は数えない(不明になる)。points は古い順
 */
export function placeSpans(points: { t: number; lat: number; lon: number }[], places: LifelogPlace[], from: number, to: number): Span[] {
  const spans: Span[] = [];
  points.forEach((p, i) => {
    const end = Math.min(points[i + 1]?.t ?? to, to, p.t + PLACE_MAX_GAP_MIN * MIN);
    const start = Math.max(p.t, from);
    if (end > start) spans.push([start, end, placeOf(p, places)]);
  });
  return spans;
}

const matchesHost = (host: string, marks: string[]) => marks.some((m) => host === m || host.endsWith(`.${m}`));
const sameApp = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * 副業の区間。閲覧は次の閲覧まで(WEB_MAX_MIN まで)、アプリは開いた〜閉じた(APP_MAX_MIN まで)。
 * 閲覧は端末ごとに見る(同期で届いた別の端末の閲覧と混ぜると、次の閲覧までの長さが狂う)。重なりは1つにまとめる
 */
export function sideJobSpans(
  web: { t: number; host: string; local?: boolean }[],
  apps: { t: number; app: string; action: "open" | "close" }[],
  marks: WeeklySettings["sideJob"],
  to: number,
): [number, number][] {
  const raw: [number, number][] = [];
  for (const local of [true, false]) {
    const stream = web.filter((w) => (w.local !== false) === local);
    stream.forEach((w, i) => {
      if (!matchesHost(w.host, marks.hosts)) return;
      const end = Math.min(stream[i + 1]?.t ?? Infinity, w.t + WEB_MAX_MIN * MIN, to);
      if (end > w.t) raw.push([w.t, end]);
    });
  }
  apps.forEach((a, i) => {
    if (a.action !== "open" || !marks.apps.some((m) => sameApp(m, a.app))) return;
    const next = apps.slice(i + 1).find((b) => sameApp(b.app, a.app));
    const end = next?.action === "close" ? Math.min(next.t, a.t + APP_MAX_MIN * MIN) : a.t + WEB_MAX_MIN * MIN;
    if (Math.min(end, to) > a.t) raw.push([a.t, Math.min(end, to)]);
  });
  raw.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [s, e] of raw) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

/** 区間を日本時間の日ごとに分けて、分を足す */
function addByDay(acc: Map<string, Record<string, number>>, s: number, e: number, label: string) {
  for (let t = s; t < e; ) {
    const day = jstDay(new Date(t).toISOString());
    const end = Math.min(e, dayStart(day) + DAY);
    const rec = acc.get(day);
    if (rec) rec[label] = (rec[label] ?? 0) + (end - t) / MIN;
    t = end;
  }
}

const round = (n: number, digits = 0) => Math.round(n * 10 ** digits) / 10 ** digits;
/** 0分の物を落とす(1分に満たない端) */
const positive = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v > 0));
const sumInto = (a: Record<string, number>, b: Record<string, number>) => {
  for (const [k, v] of Object.entries(b)) a[k] = (a[k] ?? 0) + v;
};
const mapValues = (o: Record<string, number>, f: (v: number) => number) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]));

/** 時刻(ミリ秒) → 日本時間の HH:MM */
const hmJst = (t: number) => {
  const d = new Date(t + 9 * 60 * MIN);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};

/**
 * 睡眠の目安(#497)。その日の朝に起きた分を、触った記録(アプリの開け閉めと閲覧)の一番長い空きから出す。
 * 空きは、前の日の18時〜その日の14時の中で、3〜16時間の物だけ。両端とも触った記録が要る(窓の外へはみ出す空きは数えない)
 */
export function sleepOf(touches: number[], day: string): SleepEstimate | null {
  const from = dayStart(day) + SLEEP_FROM_HOUR * 60 * MIN;
  const to = dayStart(day) + SLEEP_TO_HOUR * 60 * MIN;
  const ts = touches.filter((t) => t >= from && t <= to).sort((a, b) => a - b);
  let best: [number, number] | null = null;
  for (let i = 0; i + 1 < ts.length; i++) {
    const gap = ts[i + 1] - ts[i];
    if (gap >= SLEEP_MIN_GAP_MIN * MIN && gap <= SLEEP_MAX_GAP_MIN * MIN && (!best || gap > best[1] - best[0])) best = [ts[i], ts[i + 1]];
  }
  if (!best) return null;
  return { bed: hmJst(best[0]), wake: hmJst(best[1]), min: Math.round((best[1] - best[0]) / MIN) };
}

export interface WeekInput {
  weekStart: string;
  now: number;
  settings: WeeklySettings;
  /** 古い順。週の始まりより前の最後の点を1つ含めてよい(週の始まりの場所を決める) */
  points: { t: number; lat: number; lon: number; accuracy?: number }[];
  web: { t: number; host: string; local?: boolean }[];
  apps: { t: number; day: string; app: string; action: "open" | "close" }[];
  health: Record<string, HealthData>;
  /** 触った記録の時刻(アプリの開け閉めと閲覧)。週の始まりの前の日の18時から(#497) */
  touches?: number[];
  /** 日ごとの気分(1〜5) */
  moods?: Record<string, number>;
  weather?: Record<string, WeatherDay>;
  /** 長くいた所の種類を当てる(#822)。無ければ、種類の分を出さない */
  stayKind?: { classify: (lat: number, lon: number) => string; source: string };
  /** その週の聞き取りの数と要点(#1203)。voice.db を読むので、weekSummary が入れる */
  voice?: VoiceWeek | null;
}

/** 名札の外で長くいた所の数え方(#822)。AI と人間の画面に、出典と一緒に出す */
export const STAY_KIND_METHOD =
  "外で長くいた所: 名札の外の、150mの中に15分以上いた所を、サーバーの中の地図で種類に分けた(1か所の真ん中が、公園・駅・学校などの中ならその種類、40m以内に店や飲食があればいちばん多い種類、200m以内に駅があれば駅、どれでもなければその他)。座標は外へ送っていない";

/**
 * 名札の外で長くいた所の区間と種類(#822)。滞在の真ん中が名札の中なら数えない(名札の時間に入っている)。
 * points は古い順で、誤差の大きい点を除いた物
 */
export function staySpans(
  points: { t: number; lat: number; lon: number; accuracy?: number }[],
  places: LifelogPlace[],
  classify: (lat: number, lon: number) => string,
): Span[] {
  const track = points.map((p) => ({ lat: p.lat, lon: p.lon, at: new Date(p.t).toISOString(), accuracy: p.accuracy }));
  const spans: Span[] = [];
  for (const s of findStays(track)) {
    const seg = points.slice(s.from, s.to + 1);
    const c = { lat: seg.reduce((a, p) => a + p.lat, 0) / seg.length, lon: seg.reduce((a, p) => a + p.lon, 0) / seg.length };
    if (placeOf(c, places) !== OUTSIDE) continue;
    spans.push([points[s.from].t, points[s.to].t, classify(c.lat, c.lon)]);
  }
  return spans;
}

/** 週の集計を組み立てる。データベースに触らないので、テストから直接呼べる */
export function buildWeek(input: WeekInput): WeekSummary {
  const { weekStart, now, settings } = input;
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const from = dayStart(weekStart);
  const to = Math.min(from + 7 * DAY, now);
  const placeNames = [...settings.places.map((p) => p.name), OUTSIDE, UNKNOWN_PLACE];
  const zero = () => Object.fromEntries(placeNames.map((n) => [n, 0])) as Record<string, number>;

  const placeAcc = new Map(days.map((d) => [d, zero()]));
  const points = input.points.filter((p) => p.accuracy === undefined || p.accuracy <= PLACE_MAX_ACCURACY_M);
  for (const [s, e, label] of placeSpans(points, settings.places, from, to)) addByDay(placeAcc, s, e, label);
  const sideAcc = new Map(days.map((d) => [d, {} as Record<string, number>]));
  for (const [s, e] of sideJobSpans(input.web, input.apps, settings.sideJob, to)) addByDay(sideAcc, Math.max(s, from), e, "min");
  const stayAcc = new Map(days.map((d) => [d, {} as Record<string, number>]));
  if (input.stayKind) {
    for (const [s, e, kind] of staySpans(points, settings.places, input.stayKind.classify)) addByDay(stayAcc, Math.max(s, from), e, kind);
  }

  const today = jstDay(new Date(now).toISOString());
  const out: WeekDay[] = days.map((day) => {
    const future = day > today;
    const placeMin = mapValues(placeAcc.get(day)!, (v) => round(v));
    // 点で埋まらなかった時間は「不明」。今日はいままで、先の日は0
    const span = future ? 0 : (Math.min(dayStart(day) + DAY, now) - dayStart(day)) / MIN;
    const known = placeNames.filter((n) => n !== UNKNOWN_PLACE).reduce((s, n) => s + placeMin[n], 0);
    placeMin[UNKNOWN_PLACE] = Math.max(0, round(span) - known);
    const appOpens: Record<string, number> = {};
    for (const a of input.apps) if (a.day === day && a.action === "open") appOpens[a.app] = (appOpens[a.app] ?? 0) + 1;
    const h = input.health[day];
    const mood = input.moods?.[day];
    return {
      day,
      future,
      placeMin,
      sideJobMin: round(sideAcc.get(day)!.min ?? 0),
      appOpens,
      steps: h?.steps ?? null,
      distanceKm: h?.distanceKm ?? null,
      floors: h?.floors ?? null,
      sleep: future ? null : sleepOf(input.touches ?? [], day),
      mood: future || mood === undefined ? null : mood,
      weather: future ? null : (input.weather?.[day] ?? null),
      stayKindMin: future ? {} : positive(mapValues(stayAcc.get(day)!, (v) => round(v))),
    };
  });

  const counted = out.filter((d) => !d.future);
  const total = {
    placeMin: zero(),
    sideJobMin: 0,
    appOpens: {} as Record<string, number>,
    steps: 0,
    distanceKm: 0,
    floors: 0,
    stayKindMin: {} as Record<string, number>,
  };
  for (const d of counted) {
    sumInto(total.stayKindMin, d.stayKindMin);
    sumInto(total.placeMin, d.placeMin);
    total.sideJobMin += d.sideJobMin;
    sumInto(total.appOpens, d.appOpens);
  }
  const has = (k: "steps" | "distanceKm" | "floors") => out.filter((d) => d[k] !== null);
  total.steps = has("steps").reduce((s, d) => s + d.steps!, 0);
  total.distanceKm = round(
    has("distanceKm").reduce((s, d) => s + d.distanceKm!, 0),
    2,
  );
  total.floors = has("floors").reduce((s, d) => s + d.floors!, 0);
  const n = Math.max(1, counted.length);
  const slept = out.filter((d) => d.sleep !== null);
  const moods = out.filter((d) => d.mood !== null);
  const avg = (k: "steps" | "distanceKm" | "floors", digits: number) => (has(k).length ? round(total[k] / has(k).length, digits) : null);
  // アプリは開いた回数の多い順に並べる
  total.appOpens = Object.fromEntries(Object.entries(total.appOpens).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  // 場所の種類は、長い順に並べる
  total.stayKindMin = Object.fromEntries(Object.entries(total.stayKindMin).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  return {
    weekStart,
    weekEnd: days[6],
    method: WEEK_METHOD,
    stayKindMethod: input.stayKind ? `${STAY_KIND_METHOD}。地図のデータ: ${input.stayKind.source}。© OpenStreetMap contributors(ODbL)` : null,
    voice: input.voice ?? null,
    placeNames,
    days: out,
    total,
    average: {
      placeMin: mapValues(total.placeMin, (v) => round(v / n)),
      sideJobMin: round(total.sideJobMin / n),
      appOpens: mapValues(total.appOpens, (v) => round(v / n, 1)),
      steps: avg("steps", 0),
      distanceKm: avg("distanceKm", 2),
      floors: avg("floors", 1),
      sleepMin: slept.length ? Math.round(slept.reduce((s, d) => s + d.sleep!.min, 0) / slept.length) : null,
      mood: moods.length ? round(moods.reduce((s, d) => s + d.mood!, 0) / moods.length, 1) : null,
    },
    averageOver: {
      time: counted.length,
      steps: has("steps").length,
      distanceKm: has("distanceKm").length,
      floors: has("floors").length,
      sleep: slept.length,
      mood: moods.length,
    },
  };
}

// ---- データベースから読む ----

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/** 週を選ぶ日付を確かめる。無ければ今週。月曜でなければ、その日を含む週の月曜にする */
export function resolveWeekStart(v: unknown, now = new Date()): string {
  if (v === undefined || v === null || v === "") return weekStartOf(jstDay(now.toISOString()));
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new ValidationError("週は始まりの日付(YYYY-MM-DD)で選んでください");
  }
  return weekStartOf(v);
}

/** 週の集計。人間の画面と、AIの読む口(MCP)の両方が使う */
export function weekSummary(week?: unknown, now = new Date()): WeekSummary {
  const weekStart = resolveWeekStart(week, now);
  const from = new Date(dayStart(weekStart)).toISOString();
  const to = new Date(dayStart(weekStart) + 7 * DAY).toISOString();
  const db = getLifelogDb();
  const rows = db.all<{ kind: string; at: string; day: string; data: string }>(
    sql`SELECT kind, at, day, data FROM lifelog_events WHERE kind IN ('location', 'app', 'web') AND at >= ${from} AND at < ${to} ORDER BY at, id`,
  );
  // 週の始まりの場所は、その前の最後の点で決める
  const before = db.all<{ at: string; data: string }>(
    sql`SELECT at, data FROM lifelog_events WHERE kind = 'location' AND at < ${from} ORDER BY at DESC, id DESC LIMIT 20`,
  );
  const toPoint = (r: { at: string; data: string }) => {
    const d = JSON.parse(r.data) as LocationData;
    return {
      t: Date.parse(r.at),
      lat: d.lat,
      lon: d.lon,
      accuracy: d.accuracy,
    };
  };
  const carry = before.map(toPoint).find((p) => p.accuracy === undefined || p.accuracy <= PLACE_MAX_ACCURACY_M);
  // 睡眠の目安は、週の始まりの前の日の18時からの触った記録で見る
  const earlier = db.all<{ at: string }>(
    sql`SELECT at FROM lifelog_events WHERE kind IN ('app', 'web') AND at >= ${new Date(dayStart(weekStart) + SLEEP_FROM_HOUR * 60 * MIN).toISOString()} AND at < ${from}`,
  );
  const moods = Object.fromEntries(
    db
      .all<{ day: string; data: string }>(sql`SELECT day, data FROM lifelog_events WHERE kind = 'mood' AND day >= ${weekStart} AND day <= ${addDays(weekStart, 6)}`)
      .map((r) => [r.day, (JSON.parse(r.data) as MoodData).score]),
  );
  const health = Object.fromEntries(
    db
      .all<{
        day: string;
        data: string;
      }>(sql`SELECT day, data FROM lifelog_events WHERE kind = 'health' AND day >= ${weekStart} AND day <= ${addDays(weekStart, 6)}`)
      .map((r) => [r.day, JSON.parse(r.data) as HealthData]),
  );
  return buildWeek({
    weekStart,
    now: now.getTime(),
    settings: getWeeklySettings(),
    points: [...(carry ? [carry] : []), ...rows.filter((r) => r.kind === "location").map(toPoint)],
    web: rows
      .filter((r) => r.kind === "web")
      .map((r) => {
        const d = JSON.parse(r.data) as WebData;
        return { t: Date.parse(r.at), host: hostOf(d.url), local: d.local };
      }),
    apps: rows
      .filter((r) => r.kind === "app")
      .map((r) => {
        const d = JSON.parse(r.data) as AppData;
        return {
          t: Date.parse(r.at),
          day: r.day,
          app: d.app,
          action: d.action,
        };
      }),
    health,
    touches: [...earlier, ...rows.filter((r) => r.kind === "app" || r.kind === "web")].map((r) => Date.parse(r.at)),
    moods,
    weather: readWeather(Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))),
    stayKind: stayKindOf(),
    voice: voiceWeek(weekStart),
  });
}

/** サーバーの中の地図で種類を当てる(#822)。地図の置き場が無ければ、種類を出さない */
function stayKindOf(): WeekInput["stayKind"] {
  const index = placeIndex();
  return index ? { classify: (lat, lon) => index.classify(lat, lon), source: index.file.source } : undefined;
}

/** 副業の印の候補。28日分の閲覧のサイトとアプリを、多い順に。人間の画面だけに出す */
export function sideJobCandidates(now = new Date()): {
  hosts: { host: string; n: number }[];
  apps: { app: string; n: number }[];
} {
  const since = new Date(now.getTime() - 28 * DAY).toISOString();
  const rows = getLifelogDb().all<{ kind: string; data: string }>(
    sql`SELECT kind, data FROM lifelog_events WHERE kind IN ('web', 'app') AND at >= ${since}`,
  );
  const hosts = new Map<string, number>();
  const apps = new Map<string, number>();
  for (const r of rows) {
    if (r.kind === "web") {
      const h = hostOf((JSON.parse(r.data) as WebData).url);
      if (h) hosts.set(h, (hosts.get(h) ?? 0) + 1);
    } else {
      const a = (JSON.parse(r.data) as AppData).app;
      apps.set(a, (apps.get(a) ?? 0) + 1);
    }
  }
  const top = <K extends string>(m: Map<string, number>, key: K) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 40)
      .map(([k, n]) => ({ [key]: k, n }) as Record<K, string> & { n: number });
  return { hosts: top(hosts, "host"), apps: top(apps, "app") };
}

/** 名札を地図で付ける時に、地図の真ん中にする最後の点。人間の画面だけに出す */
export function lastPoint(): { lat: number; lon: number } | null {
  const r = getLifelogDb().get<{ data: string }>(
    sql`SELECT data FROM lifelog_events WHERE kind = 'location' ORDER BY at DESC, id DESC LIMIT 1`,
  );
  if (!r) return null;
  const d = JSON.parse(r.data) as LocationData;
  return { lat: d.lat, lon: d.lon };
}

/** AIに渡す週の集計。気分は人間の画面だけに出す(#497。AIに見せるかは、人間にまだ聞いていない) */
export type AiWeekSummary = Omit<WeekSummary, "days" | "average" | "averageOver"> & {
  days: Omit<WeekDay, "mood">[];
  average: Omit<WeekSummary["average"], "mood">;
  averageOver: Omit<WeekSummary["averageOver"], "mood">;
};

/** 聞き取り(#1203)は、人間が「聞き取りを AI に渡す」を止めていれば null にする */
export function forAi(s: WeekSummary, voiceShare: boolean): AiWeekSummary {
  const { mood: _a, ...average } = s.average;
  const { mood: _b, ...averageOver } = s.averageOver;
  void _a;
  void _b;
  return { ...s, days: s.days.map(({ mood: _m, ...d }) => (void _m, d)), average, averageOver, voice: voiceShare ? s.voice : null };
}

/** AIの読む口(MCP の lifelog_week)。人間が画面で止めていれば断る。気分は渡さない */
export function aiWeekSummary(week?: unknown, now = new Date()): AiWeekSummary {
  const settings = getWeeklySettings();
  if (!settings.aiRead) throw new ValidationError("人間が、記録庫の画面で AI の読む口を止めています(集計の設定)");
  return forAi(weekSummary(week, now), settings.voiceShare);
}
