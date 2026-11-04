import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import { safeEqual } from "../auth";
import { ValidationError } from "../tasks";
import { getLifelogDb } from "./db";
import {
  HEALTH_FIELDS,
  KINDS,
  MAX_EVENTS,
  PAYMENT_AMOUNT,
  type AppData,
  type HealthData,
  type HealthField,
  type IntakeOk,
  type IntakeRefused,
  type IntakeStatus,
  type LifelogData,
  type LifelogEvent,
  type LifelogKind,
  type LocationData,
  type MoodData,
  type PaymentData,
  type WebData,
} from "./model";

export * from "./model";

/**
 * 記録庫(#406): iPhone のショートカットと Edge の拡張が送る行動の記録を受け、日ごとに見返す。
 * 送り手は「受け口の URL」と「鍵」(X-Lifelog-Key)だけを持つ。読むのは人間の画面だけ(AIの道具は無い)
 */

interface Row {
  id: number;
  kind: LifelogKind;
  at: string;
  day: string;
  data: string;
}

const toEvent = (r: Row): LifelogEvent => ({ id: r.id, kind: r.kind, at: r.at, day: r.day, data: JSON.parse(r.data) as LifelogData });

// ---- 鍵 ----

/** 送り手(ショートカット・Edge の拡張)に書く鍵。無ければ作る。画面(人間だけ)に出す */
export function ingestKey(): string {
  const row = getLifelogDb().get<{ value: string }>(sql`SELECT value FROM lifelog_meta WHERE key = 'ingest_key'`);
  return row ? row.value : rotateIngestKey();
}

/** 鍵を作り直す(前の鍵は使えなくなる) */
export function rotateIngestKey(): string {
  const key = crypto.randomBytes(24).toString("base64url");
  getLifelogDb().run(sql`INSERT INTO lifelog_meta (key, value) VALUES ('ingest_key', ${key}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return key;
}

export function ingestKeyMatches(given: unknown): boolean {
  if (typeof given !== "string" || !given) return false;
  const row = getLifelogDb().get<{ value: string }>(sql`SELECT value FROM lifelog_meta WHERE key = 'ingest_key'`);
  return !!row && safeEqual(given, row.value);
}

// ---- 受け口の様子 ----

export const putMeta = (key: string, value: unknown) =>
  getLifelogDb().run(sql`INSERT INTO lifelog_meta (key, value) VALUES (${key}, ${JSON.stringify(value)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);

export function getMeta<T>(key: string): T | null {
  const row = getLifelogDb().get<{ value: string }>(sql`SELECT value FROM lifelog_meta WHERE key = ${key}`);
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

/** 送りを受けた。送り手の設定で「届いているか」を、記録を読まずに切り分けるため(#406) */
export function noteIntakeOk(r: Omit<IntakeOk, "at">, now = new Date()): void {
  putMeta("last_ok", {
    at: now.toISOString(),
    added: r.added,
    duplicates: r.duplicates,
    skipped: r.skipped,
    ...(r.skipped > 0 && r.skipReason ? { skipReason: r.skipReason.slice(0, 200) } : {}),
  } satisfies IntakeOk);
}

/** 送りを断った。鍵違い・http・形違いを、送り手の設定で見分けるため */
export function noteIntakeRefused(status: number, reason: string, now = new Date()): void {
  putMeta("last_refused", { at: now.toISOString(), status, reason: reason.slice(0, 200) } satisfies IntakeRefused);
}

export function intakeStatus(): IntakeStatus {
  return { lastOk: getMeta<IntakeOk>("last_ok"), lastRefused: getMeta<IntakeRefused>("last_refused") };
}

/** AIに見せる受け口の様子で、健康の日付をさかのぼる日数 */
export const INTAKE_HEALTH_DAYS = 14;

/**
 * AIにも見せる受け口の様子(#443)。記録が届いたかを、中身を読まずに確かめるため。人間が「どのAIでも読めてよい」と選んだ。
 * 返すのは、種類ごとの最後に受けた時刻と、その送りの件数・24時間に受けた件数、健康を受けた日付(14日分。読めた値と読めなかった値の名前つき。#445)、最後に断った時刻と理由だけ。
 * 歩数・位置・店・URL などの中身は返さない
 */
export function intakeSummary(now = new Date()): {
  kinds: { kind: LifelogKind; lastReceivedAt: string | null; lastBatch: number; last24h: number }[];
  healthDays: { day: string; receivedAt: string; read: HealthField[]; unread: HealthField[] }[];
  lastRefused: IntakeRefused | null;
} {
  const db = getLifelogDb();
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const kinds = KINDS.map((kind) => {
    const last = db.get<{ at: string | null }>(sql`SELECT MAX(received_at) AS at FROM lifelog_events WHERE kind = ${kind}`)?.at ?? null;
    // 1回の送りは同じ受けた時刻で書くので、その時刻の件数がその送りの件数になる
    const lastBatch = last ? db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM lifelog_events WHERE kind = ${kind} AND received_at = ${last}`)!.n : 0;
    const last24h = db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM lifelog_events WHERE kind = ${kind} AND received_at >= ${since}`)!.n;
    return { kind, lastReceivedAt: last, lastBatch, last24h };
  });
  const from = jstDay(new Date(now.getTime() - (INTAKE_HEALTH_DAYS - 1) * 86_400_000).toISOString());
  // 健康は、読めた値と読めなかった値の名前だけを返す(#445)。数と送られた文字は返さない
  const healthDays = db
    .all<{ day: string; receivedAt: string; data: string }>(
      sql`SELECT day, received_at AS receivedAt, data FROM lifelog_events WHERE kind = 'health' AND day >= ${from} ORDER BY day DESC`
    )
    .map(({ day, receivedAt, data }) => {
      const h = JSON.parse(data) as HealthData;
      const read = HEALTH_FIELDS.filter((f) => (f === "steps" ? h.steps : f === "distance_km" ? h.distanceKm : h.floors) !== undefined);
      return { day, receivedAt, read, unread: (h.unread ?? []).map((u) => u.field) };
    });
  return { kinds, healthDays, lastRefused: getMeta<IntakeRefused>("last_refused") };
}

// ---- 形を確かめる ----

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** ISO の時刻 → 日本時間の日付 */
export const jstDay = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

function isDay(v: unknown): v is string {
  return typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
}

/**
 * 時刻を ISO(UTC)にそろえる。時差の付いた ISO、時差の無い「YYYY-MM-DD HH:mm(:ss)」(日本時間とみなす)、
 * ミリ秒の数(Edge の拡張)を受ける。2000年より前と、今より1日以上先は断る
 */
export function parseAt(v: unknown, now = new Date()): string {
  let ms = NaN;
  if (typeof v === "number" && Number.isFinite(v)) ms = v;
  else if (typeof v === "string") {
    const s = v.trim().replace(/\//g, "-");
    const local = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (local) ms = Date.parse(`${local[1]}T${local[2].padStart(2, "0")}:${local[3]}:${local[4] ?? "00"}+09:00`);
    else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s)) ms = Date.parse(s);
  }
  if (!Number.isFinite(ms)) throw new ValidationError("at は時刻(ISO 8601)で送ってください");
  if (ms < Date.UTC(2000, 0, 1) || ms > now.getTime() + 86_400_000) throw new ValidationError("at の時刻が範囲の外です");
  return new Date(ms).toISOString();
}

const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/[,，¥円\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

/**
 * 健康の値に付いてくる単位と、送る名前の単位(歩・km・階)に直す倍率(#445)。
 * ショートカットの「統計を計算」の結果は、文字に入れると「8,123 歩」「5.62 km」のように単位が付く。単位なしは、送る名前の単位とみなす
 */
const HEALTH_UNITS: Record<HealthField, Record<string, number>> = {
  steps: { "": 1, 歩: 1, step: 1, steps: 1, count: 1 },
  distance_km: { "": 1, km: 1, キロ: 1, キロメートル: 1, m: 0.001, メートル: 0.001, mi: 1.609344, マイル: 1.609344 },
  floors: { "": 1, 階: 1, floor: 1, floors: 1, flight: 1, flights: 1 },
};

/** 健康の値を数に直す。0以上の数と、知っている単位だけを読む。読めなければ null */
function healthNum(v: unknown, units: Record<string, number>): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof v !== "string") return null;
  // 全角の数字・「ｋｍ」・「㎞」も読む
  const m = /^(\d+(?:\.\d+)?)([^\d.]*)$/.exec(v.normalize("NFKC").replace(/[,\s]/g, "").toLowerCase());
  const rate = m ? units[m[2]] : undefined;
  return m && rate !== undefined ? Number(m[1]) * rate : null;
}

function str(v: unknown, name: string, max: number, required: true): string;
function str(v: unknown, name: string, max: number, required?: false): string | undefined;
function str(v: unknown, name: string, max: number, required = false): string | undefined {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
    if (required) throw new ValidationError(`${name}を書いてください`);
    return undefined;
  }
  if (typeof v !== "string") throw new ValidationError(`${name}は文字で送ってください`);
  return v.trim().slice(0, max);
}

/** カードの番号は残さない。8桁以上の数字は、下4桁だけ残して伏せる */
export const maskDigits = (s: string) => s.replace(/\d[\d\s-]{6,}\d/g, (m) => `****${m.replace(/\D/g, "").slice(-4)}`);

/** URL の中の鍵や合言葉らしい値は残さない(リセットの URL や、ログインの戻り先に入る) */
const SECRET_PARAM = /^(token|access_token|id_token|refresh_token|key|api_?key|code|password|passwd|pass|pwd|secret|auth|session|sid|sig|signature|state|otp|ticket)$/i;
export function cleanUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.username = "";
  u.password = "";
  u.hash = "";
  for (const name of [...u.searchParams.keys()]) if (SECRET_PARAM.test(name)) u.searchParams.delete(name);
  return u.toString().slice(0, 2000);
}

/** Overland の motion の値 */
const MOTIONS = ["driving", "walking", "running", "cycling", "stationary"];

/**
 * Overland(位置記録アプリ)の1点(GeoJSON の Feature)を、位置の記録の形に直す。
 * 旅の区切り(properties.type = trip)と、点でない物は捨てる。Wi-Fi の名前や端末の ID は残さない
 */
function fromOverland(f: unknown): Record<string, unknown> | null {
  if (!f || typeof f !== "object") return null;
  const { geometry, properties } = f as { geometry?: { type?: unknown; coordinates?: unknown }; properties?: Record<string, unknown> };
  const p = properties ?? {};
  if (p.type === "trip") return null;
  if (geometry?.type !== "Point" || !Array.isArray(geometry.coordinates)) return null;
  const [lon, lat] = geometry.coordinates as unknown[];
  return { type: "location", at: p.timestamp, lat, lon, accuracy: p.horizontal_accuracy, speed: p.speed, motion: p.motion };
}

/** 気分の数を確かめる。ショートカットのメニューは「4」のように文字で送る */
function moodScore(v: unknown): number {
  const n = typeof v === "string" ? Number(v.normalize("NFKC").trim()) : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new ValidationError("気分の score は 1〜5 で送ってください");
  return n;
}

interface Parsed {
  kind: LifelogKind;
  at: string;
  day: string;
  data: LifelogData;
  dedupe: string;
}

function parseOne(x: unknown, now: Date): Parsed | null {
  if (!x || typeof x !== "object") throw new ValidationError("記録は JSON のオブジェクトで送ってください");
  const o = x as Record<string, unknown>;
  const kind = o.type;
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) throw new ValidationError(`type は ${KINDS.join("・")} のどれかで送ってください`);
  if (kind === "health") {
    if (!isDay(o.date)) throw new ValidationError("健康の date は YYYY-MM-DD で送ってください");
    const at = new Date(`${o.date}T00:00:00+09:00`).toISOString();
    if (Date.parse(at) > now.getTime() + 86_400_000) throw new ValidationError("健康の date が先の日です");
    const data: HealthData = {};
    const unread: NonNullable<HealthData["unread"]> = [];
    const read = (field: HealthField): number | null => {
      const v = o[field];
      if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return null;
      const n = healthNum(v, HEALTH_UNITS[field]);
      if (n === null) unread.push({ field, raw: maskDigits((typeof v === "string" ? v.trim() : JSON.stringify(v) ?? String(v)).slice(0, 40)) });
      return n;
    };
    const steps = read("steps");
    const km = read("distance_km");
    const floors = read("floors");
    if (steps !== null) data.steps = Math.round(steps);
    if (km !== null) data.distanceKm = Math.round(km * 100) / 100;
    if (floors !== null) data.floors = Math.round(floors);
    if (unread.length) data.unread = unread;
    return { kind, at, day: o.date, data, dedupe: `health:${o.date}` };
  }
  if (kind === "mood") {
    // 気分(#497)は1日1件。同じ日に送り直すと書き換える。時刻が無ければ受けた時刻にする
    const at = o.at === undefined || o.at === null || o.at === "" ? now.toISOString() : parseAt(o.at, now);
    const day = jstDay(at);
    return { kind, at, day, data: { score: moodScore(o.score) }, dedupe: `mood:${day}` };
  }
  const at = parseAt(o.at, now);
  const day = jstDay(at);
  if (kind === "location") {
    const lat = num(o.lat);
    const lon = num(o.lon);
    if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new ValidationError("位置の lat・lon は数で送ってください");
    const ev = String(o.event ?? "").trim();
    const event = /^(arrive|到着)$/i.test(ev) ? "arrive" : /^(leave|出発)$/i.test(ev) ? "leave" : ev ? "hourly" : undefined;
    const accuracy = num(o.accuracy);
    const speed = num(o.speed);
    const motion = Array.isArray(o.motion) ? o.motion.filter((m): m is string => typeof m === "string" && MOTIONS.includes(m)) : [];
    const data: LocationData = {
      lat,
      lon,
      ...(str(o.place, "場所名", 100) ? { place: str(o.place, "場所名", 100) } : {}),
      ...(event ? { event } : {}),
      ...(accuracy !== null && accuracy >= 0 ? { accuracy: Math.round(accuracy) } : {}),
      ...(speed !== null && speed >= 0 ? { speed: Math.round(speed * 10) / 10 } : {}),
      ...(motion.length ? { motion } : {}),
    };
    return { kind, at, day, data, dedupe: `location:${at}:${lat.toFixed(5)}:${lon.toFixed(5)}` };
  }
  if (kind === "payment") {
    // 店名が空でも受けて、時刻と金額を残す(#439)。断ると、その決済は記録庫に何も残らない
    const name = str(o.merchant, "店名", 100);
    const merchant = name ? maskDigits(name) : undefined;
    const amount = num(o.amount);
    const card = str(o.card, "カード名", 40);
    const data: PaymentData = {
      ...(merchant ? { merchant } : {}),
      ...(PAYMENT_AMOUNT && amount !== null && amount >= 0 && amount <= 10_000_000 ? { amount: Math.round(amount) } : {}),
      ...(card ? { card: maskDigits(card) } : {}),
    };
    return { kind, at, day, data, dedupe: `payment:${at}:${merchant ?? ""}:${data.amount ?? ""}` };
  }
  if (kind === "app") {
    const app = str(o.app, "アプリ名", 100, true);
    const a = String(o.action ?? "").trim();
    const action = /^(open|opened|開く|開いた)$/i.test(a) ? "open" : /^(close|closed|閉じる|閉じた)$/i.test(a) ? "close" : null;
    if (!action) throw new ValidationError("アプリの action は open か close で送ってください");
    const data: AppData = { app, action };
    return { kind, at, day, data, dedupe: `app:${at}:${app}:${action}` };
  }
  // web: http(s) でない物(edge:// など)は黙って捨てる
  const url = typeof o.url === "string" ? cleanUrl(o.url) : null;
  if (!url) return null;
  const title = str(o.title, "題名", 300);
  const data: WebData = { url, ...(title ? { title } : {}), ...(typeof o.local === "boolean" ? { local: o.local } : {}) };
  return { kind: "web", at, day, data, dedupe: `web:${at}:${url}` };
}

// ---- 受ける ----

/**
 * 記録を受ける。1件のオブジェクト({ type, ... })か、{ events: [...] } でまとめて送る。
 * 同じ記録の送り直しは1回だけ残す。健康と気分は同じ日を送り直すと書き換える。
 * 形の違う記録が1件でもあれば、どれも残さずに断る(何件目かを返す)
 */
export function receive(body: unknown, now = new Date()): { added: number; duplicates: number; skipped: number } {
  return receiveWithReason(body, now).result;
}

/** Overland の旅の区切り。点ではないので捨てるが、捨てた理由としては後回しにする(ほかの理由を隠さないため) */
const TRIP = "旅の区切り";

/**
 * 受けて、捨てた点の理由も返す。理由は受け口の決まった文だけで、送りの中身は入れない。
 * 受け口の様子に出し、「送れているのに出ない」を切り分ける(#406)
 */
export function receiveWithReason(body: unknown, now = new Date()): { result: { added: number; duplicates: number; skipped: number }; skipReason: string | null } {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const reasons: string[] = [];
  const skip = (why: string) => {
    reasons.push(why);
    return null;
  };
  const reason = () => reasons.find((r) => r !== TRIP) ?? reasons[0] ?? null;
  // Overland は { locations: [Feature...] } で送る。形の違う点で全部を断ると、Overland は同じ点を送り直し続けるので、その点だけ捨てる
  if (Array.isArray(b.locations) && !Array.isArray(b.events)) {
    if (b.locations.length > MAX_EVENTS) throw new ValidationError(`1回に送れるのは${MAX_EVENTS}件までです`);
    const parsed = b.locations.map((f) => {
      const x = fromOverland(f);
      if (!x) return skip((f as { properties?: { type?: unknown } } | null)?.properties?.type === "trip" ? TRIP : "点の形が違う");
      try {
        return parseOne(x, now);
      } catch (e) {
        if (e instanceof ValidationError) return skip(e.message);
        throw e;
      }
    });
    return { result: store(parsed, now), skipReason: reason() };
  }
  const list = Array.isArray(b.events) ? (b.events as unknown[]) : [body];
  if (list.length > MAX_EVENTS) throw new ValidationError(`1回に送れるのは${MAX_EVENTS}件までです`);
  const parsed: (Parsed | null)[] = list.map((x, i) => {
    try {
      // 黙って捨てるのは、http(s) でない閲覧(edge:// など)だけ
      return parseOne(x, now) ?? skip("http(s) でない URL");
    } catch (e) {
      if (e instanceof ValidationError && list.length > 1) throw new ValidationError(`${i + 1}件目: ${e.message}`);
      throw e;
    }
  });
  return { result: store(parsed, now), skipReason: reason() };
}

function store(parsed: (Parsed | null)[], now: Date): { added: number; duplicates: number; skipped: number } {
  const db = getLifelogDb();
  const received = now.toISOString();
  let added = 0;
  let duplicates = 0;
  db.transaction((tx) => {
    for (const p of parsed) {
      if (!p) continue;
      const data = JSON.stringify(p.data);
      const r =
        p.kind === "health" || p.kind === "mood"
          ? tx.run(sql`INSERT INTO lifelog_events (kind, at, day, data, dedupe_key, received_at) VALUES (${p.kind}, ${p.at}, ${p.day}, ${data}, ${p.dedupe}, ${received})
              ON CONFLICT(dedupe_key) DO UPDATE SET data = excluded.data, at = excluded.at, received_at = excluded.received_at`)
          : tx.run(sql`INSERT OR IGNORE INTO lifelog_events (kind, at, day, data, dedupe_key, received_at) VALUES (${p.kind}, ${p.at}, ${p.day}, ${data}, ${p.dedupe}, ${received})`);
      if (r.changes > 0) added++;
      else duplicates++;
    }
  });
  return { added, duplicates, skipped: parsed.filter((p) => !p).length };
}

// ---- 読む・消す(人間の画面だけ) ----

/**
 * 同じアプリの「閉じた」が、開かないまま続いたら、2つ目から出さない(#446)。最初の「閉じた」(使い終えた時)を残す。
 * iPhone のショートカットの「閉じた時」は、ほかのアプリへ移って裏に行った時と、アプリの一覧から払って消した時の両方で動く。
 * 開いた1回に「閉じた」が2回届き、閉じた数が多く見えた。記録は消さず、見せる時に除く。events は古い順
 */
export function dropRepeatedCloses(events: LifelogEvent[]): { events: LifelogEvent[]; hidden: number } {
  const last = new Map<string, AppData["action"]>();
  const kept = events.filter((e) => {
    if (e.kind !== "app") return true;
    const { app, action } = e.data as AppData;
    if (action === "close" && last.get(app) === "close") return false;
    last.set(app, action);
    return true;
  });
  return { events: kept, hidden: events.length - kept.length };
}

/** 1日分。健康と気分は上に分け、ほかは時刻順。続いた「閉じた」は除き、除いた数を hiddenCloses で返す(#446) */
export function listDay(day: unknown): { day: string; events: LifelogEvent[]; health: HealthData | null; mood: number | null; hiddenCloses: number } {
  if (!isDay(day)) throw new ValidationError("day は YYYY-MM-DD で送ってください");
  const rows = getLifelogDb().all<Row>(sql`SELECT id, kind, at, day, data FROM lifelog_events WHERE day = ${day} ORDER BY at, id`).map(toEvent);
  const health = rows.find((e) => e.kind === "health");
  const mood = rows.find((e) => e.kind === "mood");
  const { events, hidden } = dropRepeatedCloses(rows.filter((e) => e.kind !== "health" && e.kind !== "mood"));
  return { day, events, health: health ? (health.data as HealthData) : null, mood: mood ? (mood.data as MoodData).score : null, hiddenCloses: hidden };
}

/**
 * 画面から気分を押す(#497)。null で消す。今日より先の日には付けない。
 * 今日の分は押した時刻、前の日の分はその日の21時の記録にする
 */
export function setMood(day: unknown, score: unknown, now = new Date()): number | null {
  if (!isDay(day)) throw new ValidationError("day は YYYY-MM-DD で送ってください");
  const today = jstDay(now.toISOString());
  if (day > today) throw new ValidationError("先の日の気分は付けられません");
  if (score === null) {
    getLifelogDb().run(sql`DELETE FROM lifelog_events WHERE kind = 'mood' AND day = ${day}`);
    return null;
  }
  const at = day === today ? now.toISOString() : new Date(`${day}T21:00:00+09:00`).toISOString();
  const n = moodScore(score);
  store([{ kind: "mood", at, day, data: { score: n }, dedupe: `mood:${day}` }], now);
  return n;
}

/** 記録のある日(新しい順)と、種類ごとの件数 */
export function recentDays(limit = 31): { day: string; counts: Partial<Record<LifelogKind, number>> }[] {
  const days = getLifelogDb().all<{ day: string }>(
    sql`SELECT DISTINCT day FROM lifelog_events ORDER BY day DESC LIMIT ${Math.min(Math.max(limit, 1), 366)}`
  );
  if (days.length === 0) return [];
  const rows = getLifelogDb().all<{ day: string; kind: LifelogKind; n: number }>(
    sql`SELECT day, kind, COUNT(*) AS n FROM lifelog_events WHERE day >= ${days[days.length - 1].day} GROUP BY day, kind`
  );
  return days.map(({ day }) => ({
    day,
    counts: Object.fromEntries(rows.filter((r) => r.day === day).map((r) => [r.kind, r.n])) as Partial<Record<LifelogKind, number>>,
  }));
}

export function deleteEvent(id: number): boolean {
  return getLifelogDb().run(sql`DELETE FROM lifelog_events WHERE id = ${id}`).changes > 0;
}
