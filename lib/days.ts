import { getDb } from "./db";

/**
 * 1日の流れ。セッション(サブスクの Claude Code)が問い・「なぜ」・返りを書き、人間が調子を選んで録音を送る。
 * アプリのサーバーは Claude を呼ばない(サブスクのログインや鍵を持たせない。#254 で決めた規約の線)
 *
 *   ready ──(答えを送る)──▶ waiting_why ──(セッションが「なぜ」)──▶ why_ready
 *     │                                                                 │
 *     └─(寝不足の日は言い直しだけ送る)──▶ waiting_feedback ◀──(「なぜ」に答える)
 *                                              │
 *                                (セッションが返り)──▶ done
 */

export class ValidationError extends Error {}

export const MATERIALS = { work: "仕事の専門", book: "名著", news: "ニュース", other: "そのほか" } as const;
export type Material = keyof typeof MATERIALS;

export const CONDITIONS = { good: "よい", normal: "ふつう", tired: "寝不足" } as const;
export type Condition = keyof typeof CONDITIONS;

export type Status = "ready" | "waiting_why" | "why_ready" | "waiting_feedback" | "done";
export type RecordingKind = "recall" | "answer" | "why";

/** 録音1本の上限。1分の答えはスマホの圧縮で数百KB。長めに話しても収まる大きさにする */
export const MAX_RECORDING_BYTES = 10_000_000;
/** 受け取る音声の種類(iPhone は audio/mp4、Chrome は audio/webm) */
export const AUDIO_TYPES = ["audio/mp4", "audio/webm", "audio/ogg", "audio/mpeg", "audio/wav", "audio/x-m4a", "audio/aac"];
/** 翌日の問いを頼み始める時刻(日本時間)。前の晩までに用意してもらう */
export const PREPARE_FROM_HOUR = 18;

export interface Metrics {
  /** 話した秒数 */
  seconds?: number;
  /** 1分あたりの文字数 */
  charsPerMin?: number;
  /** 1秒以上の間の数 */
  pauses?: number;
  /** 「えー」「あの」などの数 */
  fillers?: number;
}

export interface Feedback {
  /** 要点1行 */
  summary: string;
  /** 日本語の指摘(3点まで) */
  notes: string[];
  /** 使えた話し方の技法 */
  techniques: string[];
  metrics: Metrics;
  /** 書き起こし(本人が後で読み返すため) */
  transcripts?: Partial<Record<RecordingKind, string>>;
}

export interface RecordingMeta {
  id: number;
  kind: RecordingKind;
  mime: string;
  durationMs: number | null;
  bytes: number;
  createdAt: string;
}

export interface Day {
  date: string;
  question: string;
  material: Material;
  materialLabel: string;
  source: string | null;
  recallPointId: number | null;
  recallCue: string | null;
  condition: Condition | null;
  status: Status;
  why: string | null;
  feedback: Feedback | null;
  recordings: RecordingMeta[];
  preparedAt: string;
  answeredAt: string | null;
  whyAt: string | null;
  whyAnsweredAt: string | null;
  feedbackAt: string | null;
}

export interface Point {
  id: number;
  text: string;
  cue: string;
  sourceDate: string;
  due: string;
  reviews: number;
}

interface DayRow {
  date: string;
  question: string;
  material: Material;
  source: string | null;
  recall_point_id: number | null;
  recall_cue: string | null;
  condition: Condition | null;
  status: Status;
  why: string | null;
  feedback: string | null;
  prepared_at: string;
  answered_at: string | null;
  why_at: string | null;
  why_answered_at: string | null;
  feedback_at: string | null;
}

// ---------------------------------------------------------------- 日付

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function assertDate(date: string): void {
  if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new ValidationError(`日付は YYYY-MM-DD で書いてください: ${date}`);
}

/** 日本の日付と時 */
export function jstNow(now = new Date()): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- 読む

function recordingsOf(date: string): RecordingMeta[] {
  return getDb()
    .prepare("SELECT id, kind, mime, duration_ms AS durationMs, bytes, created_at AS createdAt FROM recordings WHERE date = ? ORDER BY id")
    .all(date) as RecordingMeta[];
}

function toDay(r: DayRow): Day {
  return {
    date: r.date,
    question: r.question,
    material: r.material,
    materialLabel: MATERIALS[r.material] ?? r.material,
    source: r.source,
    recallPointId: r.recall_point_id,
    recallCue: r.recall_cue,
    condition: r.condition,
    status: r.status,
    why: r.why,
    feedback: r.feedback ? (JSON.parse(r.feedback) as Feedback) : null,
    recordings: recordingsOf(r.date),
    preparedAt: r.prepared_at,
    answeredAt: r.answered_at,
    whyAt: r.why_at,
    whyAnsweredAt: r.why_answered_at,
    feedbackAt: r.feedback_at,
  };
}

export function getDay(date: string): Day | null {
  const r = getDb().prepare("SELECT * FROM days WHERE date = ?").get(date) as DayRow | undefined;
  return r ? toDay(r) : null;
}

/** 新しい順 */
export function listDays(limit = 60): Day[] {
  return (getDb().prepare("SELECT * FROM days ORDER BY date DESC LIMIT ?").all(limit) as DayRow[]).map(toDay);
}

export function getPoint(id: number): Point | null {
  return (
    (getDb().prepare("SELECT id, text, cue, source_date AS sourceDate, due, reviews FROM points WHERE id = ?").get(id) as Point | undefined) ?? null
  );
}

/** 言い直す日が来た要点(古い順) */
export function duePoints(date: string, limit = 20): Point[] {
  return getDb()
    .prepare("SELECT id, text, cue, source_date AS sourceDate, due, reviews FROM points WHERE due <= ? ORDER BY due, id LIMIT ?")
    .all(date, limit) as Point[];
}

export function getRecording(id: number): (RecordingMeta & { date: string; data: Buffer }) | null {
  return (
    (getDb()
      .prepare("SELECT id, date, kind, mime, duration_ms AS durationMs, bytes, created_at AS createdAt, data FROM recordings WHERE id = ?")
      .get(id) as (RecordingMeta & { date: string; data: Buffer }) | undefined) ?? null
  );
}

// ---------------------------------------------------------------- 人間の操作

/** その日に送る録音。寝不足の日は1本(言い直し、無ければ答え)だけ */
export function requiredKinds(day: Pick<Day, "status" | "condition" | "recallCue">): RecordingKind[] {
  if (day.status === "why_ready") return ["why"];
  if (day.status !== "ready") return [];
  if (day.condition === "tired") return [day.recallCue ? "recall" : "answer"];
  return day.recallCue ? ["recall", "answer"] : ["answer"];
}

function mustDay(date: string): Day {
  assertDate(date);
  const day = getDay(date);
  if (!day) throw new ValidationError("この日の問いはまだ届いていません");
  return day;
}

export function setCondition(date: string, condition: string): Day {
  const day = mustDay(date);
  if (!(condition in CONDITIONS)) throw new ValidationError(`調子は ${Object.keys(CONDITIONS).join(" / ")} のどれかです`);
  if (day.status !== "ready") throw new ValidationError("答えを送った後は、調子を変えられません");
  getDb().prepare("UPDATE days SET condition = ? WHERE date = ?").run(condition, date);
  return getDay(date)!;
}

/** 種類の後ろの「;codecs=...」を外す */
export function baseMime(mime: string): string {
  return mime.split(";")[0].trim().toLowerCase();
}

export function saveRecording(date: string, kind: string, input: { data: Buffer; mime: string; durationMs?: number | null }, now = new Date()): RecordingMeta {
  const day = mustDay(date);
  if (!["recall", "answer", "why"].includes(kind)) throw new ValidationError(`録音の種類が違います: ${kind}`);
  const allowed: RecordingKind[] = day.status === "ready" ? (day.recallCue ? ["recall", "answer"] : ["answer"]) : day.status === "why_ready" ? ["why"] : [];
  if (!allowed.includes(kind as RecordingKind)) {
    throw new ValidationError(day.status === "ready" || day.status === "why_ready" ? "この録音は今は送れません" : "送った後は、録り直せません");
  }
  const mime = baseMime(input.mime);
  if (!AUDIO_TYPES.includes(mime)) throw new ValidationError(`音声の種類に対応していません: ${mime || "(不明)"}`);
  if (input.data.length === 0) throw new ValidationError("録音が空です。もう一度録ってください");
  if (input.data.length > MAX_RECORDING_BYTES) throw new ValidationError(`録音が大きすぎます(${MAX_RECORDING_BYTES / 1_000_000}MB まで)`);
  const durationMs = Number.isFinite(input.durationMs) && (input.durationMs as number) > 0 ? Math.round(input.durationMs as number) : null;
  const db = getDb();
  db.prepare(
    `INSERT INTO recordings (date, kind, mime, duration_ms, bytes, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(date, kind) DO UPDATE SET mime = excluded.mime, duration_ms = excluded.duration_ms, bytes = excluded.bytes, data = excluded.data, created_at = excluded.created_at`
  ).run(date, kind, mime, durationMs, input.data.length, input.data, now.toISOString());
  return recordingsOf(date).find((r) => r.kind === kind)!;
}

/** 録音を送る(次の段へ進める) */
export function submit(date: string, now = new Date()): Day {
  const day = mustDay(date);
  const need = requiredKinds(day);
  if (need.length === 0) throw new ValidationError(day.status === "done" ? "この日はもう終わりました" : "もう送ってあります。届くまで待ってください");
  const have = new Set(day.recordings.map((r) => r.kind));
  const missing = need.filter((k) => !have.has(k));
  if (missing.length) throw new ValidationError(`まだ録っていない物があります(${missing.map(kindLabel).join("・")})`);
  const at = now.toISOString();
  if (day.status === "ready") {
    const next: Status = day.condition === "tired" ? "waiting_feedback" : "waiting_why";
    getDb().prepare("UPDATE days SET status = ?, condition = COALESCE(condition, 'normal'), answered_at = ? WHERE date = ?").run(next, at, date);
  } else {
    getDb().prepare("UPDATE days SET status = 'waiting_feedback', why_answered_at = ? WHERE date = ?").run(at, date);
  }
  return getDay(date)!;
}

export function kindLabel(kind: RecordingKind): string {
  return kind === "recall" ? "言い直し" : kind === "answer" ? "今日の答え" : "「なぜ」への答え";
}

// ---------------------------------------------------------------- セッションの操作

const text = (v: unknown, name: string, max: number): string => {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) throw new ValidationError(`${name}が空です`);
  if (s.length > max) throw new ValidationError(`${name}は${max}文字までです`);
  return s;
};

/** 問いを用意する。答え始める前なら、書き直せる */
export function prepareQuestion(
  input: { date: string; question: string; material: string; source?: string | null; recallPointId?: number | null },
  now = new Date()
): Day {
  assertDate(input.date);
  const question = text(input.question, "問い", 1000);
  if (!(input.material in MATERIALS)) throw new ValidationError(`材料の種類は ${Object.keys(MATERIALS).join(" / ")} のどれかです`);
  const source = typeof input.source === "string" && input.source.trim() ? input.source.trim().slice(0, 500) : null;
  let cue: string | null = null;
  if (input.recallPointId != null) {
    const p = getPoint(input.recallPointId);
    if (!p) throw new ValidationError(`要点が見つかりません: ${input.recallPointId}`);
    cue = p.cue;
  }
  const existing = getDay(input.date);
  if (existing && (existing.status !== "ready" || existing.recordings.length > 0)) {
    throw new ValidationError("答え始めた日の問いは、変えられません");
  }
  getDb()
    .prepare(
      `INSERT INTO days (date, question, material, source, recall_point_id, recall_cue, prepared_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET question = excluded.question, material = excluded.material, source = excluded.source,
         recall_point_id = excluded.recall_point_id, recall_cue = excluded.recall_cue, prepared_at = excluded.prepared_at`
    )
    .run(input.date, question, input.material, source, input.recallPointId ?? null, cue, now.toISOString());
  return getDay(input.date)!;
}

/** 「なぜ」を1回問い返す */
export function askWhy(date: string, why: string, now = new Date()): Day {
  const day = mustDay(date);
  if (day.status !== "waiting_why") throw new ValidationError(`「なぜ」を返せるのは、答えが届いた日だけです(今は ${day.status})`);
  getDb().prepare("UPDATE days SET why = ?, status = 'why_ready', why_at = ? WHERE date = ?").run(text(why, "「なぜ」", 500), now.toISOString(), date);
  return getDay(date)!;
}

const strings = (v: unknown, name: string, maxItems: number, maxLen: number): string[] => {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new ValidationError(`${name}は文字の並びで渡してください`);
  if (v.length > maxItems) throw new ValidationError(`${name}は${maxItems}つまでです`);
  return v.map((s, i) => text(s, `${name}の${i + 1}つ目`, maxLen));
};

const num = (v: unknown, name: string): number | undefined => {
  if (v == null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new ValidationError(`${name}は0以上の数で渡してください`);
  return Math.round(v * 10) / 10;
};

/** 返りを書く。要点を足し、言い直した要点の次の日を決める */
export function giveFeedback(
  date: string,
  input: {
    summary: string;
    notes?: string[];
    techniques?: string[];
    metrics?: Metrics;
    transcripts?: Partial<Record<RecordingKind, string>>;
    newPoint?: { text: string; cue: string; due: string } | null;
    reviewedPoint?: { id: number; due: string } | null;
  },
  now = new Date()
): Day {
  const day = mustDay(date);
  if (day.status !== "waiting_feedback") throw new ValidationError(`返りを書けるのは、答えがそろった日だけです(今は ${day.status})`);
  const m = input.metrics ?? {};
  const feedback: Feedback = {
    summary: text(input.summary, "要点", 200),
    notes: strings(input.notes, "日本語の指摘", 3, 300),
    techniques: strings(input.techniques, "使えた技法", 5, 200),
    metrics: {
      seconds: num(m.seconds, "話した秒数"),
      charsPerMin: num(m.charsPerMin, "1分あたりの文字数"),
      pauses: num(m.pauses, "間の数"),
      fillers: num(m.fillers, "「えー」の数"),
    },
  };
  if (input.transcripts) {
    feedback.transcripts = {};
    for (const k of ["recall", "answer", "why"] as const) {
      const t = input.transcripts[k];
      if (typeof t === "string" && t.trim()) feedback.transcripts[k] = t.trim().slice(0, 5000);
    }
  }
  const db = getDb();
  const at = now.toISOString();
  db.transaction(() => {
    if (input.newPoint) {
      assertDate(input.newPoint.due);
      db.prepare("INSERT INTO points (text, cue, source_date, due, created_at) VALUES (?, ?, ?, ?, ?)").run(
        text(input.newPoint.text, "要点", 300),
        text(input.newPoint.cue, "要点の手がかり", 100),
        date,
        input.newPoint.due,
        at
      );
    }
    if (input.reviewedPoint) {
      assertDate(input.reviewedPoint.due);
      const r = db.prepare("UPDATE points SET due = ?, reviews = reviews + 1 WHERE id = ?").run(input.reviewedPoint.due, input.reviewedPoint.id);
      if (r.changes === 0) throw new ValidationError(`要点が見つかりません: ${input.reviewedPoint.id}`);
    }
    db.prepare("UPDATE days SET feedback = ?, status = 'done', feedback_at = ? WHERE date = ?").run(JSON.stringify(feedback), at, date);
  })();
  return getDay(date)!;
}

// ---------------------------------------------------------------- セッションの仕事

export interface PendingItem {
  /** question 問いを用意する / why 「なぜ」を返す / feedback 返りを書く */
  kind: "question" | "why" | "feedback";
  date: string;
}

/**
 * セッションが今やる仕事。見張り(my-todo の scripts/queue-check.mjs)と MCP の両方がこれを読む。
 * 問いは、今日の分が無ければすぐ、明日の分は日本時間の18時から頼む(前の晩までに用意する)
 */
export function pendingWork(now = new Date()): PendingItem[] {
  const db = getDb();
  const out: PendingItem[] = [];
  for (const r of db.prepare("SELECT date, status FROM days WHERE status IN ('waiting_why','waiting_feedback') ORDER BY date").all() as { date: string; status: Status }[]) {
    out.push({ kind: r.status === "waiting_why" ? "why" : "feedback", date: r.date });
  }
  const { date: today, hour } = jstNow(now);
  const has = (d: string) => !!db.prepare("SELECT 1 FROM days WHERE date = ?").get(d);
  if (!has(today)) out.push({ kind: "question", date: today });
  if (hour >= PREPARE_FROM_HOUR && !has(addDays(today, 1))) out.push({ kind: "question", date: addDays(today, 1) });
  return out;
}
